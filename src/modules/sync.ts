import type { Events, Translations } from '@';
import type { App, Command, EventRef } from 'obsidian';
import { Notice } from 'obsidian';
import type { ListReporter } from '@/fs';
import type { Ref } from '@/shared/reactive';
import type { BaseTask, ConflictResolver, Decider, TaskNames } from '@/sync';
import type { ConflictQuestion, WaitingConflicts } from '@/sync/conflict-desk';
import type { KeptOnRemote, PassedOnDeletions } from '@/sync/keep-on-remote';
import type { SkipState } from '@/sync/skip-list';
import type { KnownRenames } from '@/sync/utils/known-renames';
import type { GlobMatchRule, MaybePromise, Progress, Stat, TogglableValue } from '@/types';
import type { GlobMatchResult } from '@/utils/glob-match';
import { getMessage } from '@/shared/error';
import { ref } from '@/shared/reactive';
import { RemoveLocal, AddRecord, RemoveRecord, syncCancelledError } from '@/sync';
import { leaveOutCaseCollisions } from '@/sync/case-collisions';
import createConflictDesk, { forgetOthers } from '@/sync/conflict-desk';
import { findPassedOn, keepOnRemote, passOnDeletions } from '@/sync/keep-on-remote';
import { findMassChange, findMassDeletion, keepDeletedFiles } from '@/sync/mass-delete';
import { narrowTo } from '@/sync/narrow';
import { prepareReporter, sortTasks } from '@/sync/plan-helpers';
import findSameSizeDifferences from '@/sync/same-size';
import { withoutSkipped } from '@/sync/skip-list';
import spareFolders from '@/sync/spare-folders';
import findVerifiedRenames from '@/sync/utils/verified-renames';
import { prepareGlobMatch } from '@/utils/glob-match';
import type { Dispatch, On } from './event-bus';
import type { Snippet, Translate } from './i18n';
import type { Infras } from './registrar';
import type { MassDeleteCounts, SyncEngineEntry } from './sync-engine';
import { registerPreviewSync } from './preview-sync';
import { engineFollows, followWithEngine } from './sync-engine';
import {
	claimTwins,
	convertDeleteToUpload,
	createTaskFactory,
	findMoves,
	listRemote,
	partition,
	runTasks,
	settleMarks,
	untilSettled,
	withinSize,
} from './sync-helpers';
import { registerSyncThisFile } from './sync-this-file';

export type SyncTerminateReason =
	| { result: 'cancelled' }
	| { result: 'completed' }
	| { result: 'failed'; error: string }
	| { result: 'noop' };

export type TaskInfo = { name: TaskNames; key: string; prettyName: string; isDir: boolean };
export type FailedTaskInfo = TaskInfo & { error: string };
export type RemoteLister = (info: Infras & { reporter: ListReporter }) => MaybePromise<Array<Stat>>;
export type SyncOptions = {
	decider?: Decider;
	remoteLister?: RemoteLister;
	conflictResolver?: ConflictResolver;
	detectMoves?: boolean;
	needConfirmTasks?: boolean;
	needConfirmDeletion?: boolean;
	exclusionRules?: Array<GlobMatchRule>;
	inclusionRules?: Array<GlobMatchRule>;
	/** Sync only this vault path (and the folders above it); other records stay as they are. */
	only?: string;
	/** Plan only: show what would run, change nothing, record nothing. */
	preview?: boolean;
	/** Also bring in what changed in the copy a following engine makes; see `followWithEngine`. */
	pull?: boolean;
	/** Also copy the vault to what a following engine syncs with, or only that without a backend. */
	push?: boolean;
	/** The user is there to choose between versions; without it, such files are put aside. */
	choose?: boolean;
};

export default class Sync {
	constructor(
		private readonly ctx: {
			dispatch: Dispatch<Events>;
			initializeSync: () => Infras;
			getDecider: () => Decider;
			on: On<Events>;
			translate: Translate<Translations>;
			getConflictResolver: () => ConflictResolver;
			saveSettings: () => Promise<void>;
			addCommand: (command: Command) => Command;
			app: App;
			registerEvent: (ref: EventRef) => void;
			isIdle: Ref<boolean>;
			getSyncEngine: () => SyncEngineEntry | undefined;
		},
	) {}

	// Commands need translated names, which are registered after every module is built.
	readonly start = () => {
		this.ctx.addCommand({
			callback: () => this.retrySkipped(),
			id: 'retry-skipped-files',
			name: this.ctx.translate('retrySkippedFiles'),
		});
		registerSyncThisFile({
			...this.ctx,
			executeSync: this.executeSync,
			showSyncNotices: () => this.settings.noticeStatusOnMobile,
		});
		registerPreviewSync({ ...this.ctx, executeSync: this.executeSync });
	};

	private readonly retrySkipped = () => {
		this.settings.skipState = { failures: {}, skipped: [] };
		void this.ctx.saveSettings();
		new Notice(this.ctx.translate('skippedFilesCleared'));
	};

	declare readonly events: {
		syncStarted: { isCancelled: Ref<boolean>; trigger: string };
		syncInitialized: Infras & { match: (path: string) => GlobMatchResult };
		remoteWalkProgress: Progress;
		syncTerminated: SyncTerminateReason;
		requestConfirmDelete: Array<RemoveLocal>;
		requestConfirmMassDelete: MassDeleteCounts;
		requestConfirmMassChange: { changes: number; percent: number };
		requestConfirmTasks: Array<BaseTask>;
		/** The plan of a preview, to show read-only; empty when everything is in sync. */
		requestPreview: Array<BaseTask>;
		requestConflictChoice: ConflictQuestion & { more: boolean };
		/** A file that waits for the user's choice was left as it is on both sides. */
		conflictHeld: string;
		syncCanceled: undefined;
		/**
		 * The storage backend is done and the engine that follows it starts. It only reads the
		 * vault, so edits count as new again.
		 */
		engineFollowed: undefined;
		taskCompleted: TaskInfo;
		taskFailed: FailedTaskInfo;
		executionStarted: Array<BaseTask>;
	};
	declare readonly i18n: {
		retrySkippedFiles: string;
		skippedFilesCleared: string;
		fileSkipped: Snippet<string>;
		caseCollision: Snippet<string>;
		syncThisFile: string;
		fileSynced: string;
	};
	declare readonly settings: {
		maxFileSize: TogglableValue;
		/** Files deleted in the vault stay on Drive. */
		neverDeleteRemote: boolean;
		keptOnRemote: KeptOnRemote;
		passedOnDeletions: PassedOnDeletions;
		renames: KnownRenames;
		skipState: SkipState;
		exclusionRules: Array<GlobMatchRule>;
		inclusionRules: Array<GlobMatchRule>;
		noticeStatusOnMobile: boolean;
		conflictResolver: string;
		waitingConflicts: WaitingConflicts;
	};

	/** Dispatches a request and waits for its answer; a cancelled sync rejects. */
	private readonly ask = <R extends keyof Events, A extends keyof Events>(
		request: R,
		payload: Events[R],
		answer: A,
	) =>
		new Promise<Events[A]>((resolve, reject) => {
			const { on, dispatch } = this.ctx;
			const cleanup = () => {
				offAnswer();
				offCancel();
			};
			const offAnswer = on(answer, (result) => {
				cleanup();
				resolve(result);
			});
			const offCancel = on('syncCanceled', () => {
				cleanup();
				reject(syncCancelledError);
			});
			(dispatch as (event: R, payload: Events[R]) => void)(request, payload);
		});

	private readonly confirmTasks = (tasks: Array<BaseTask>) =>
		this.ask('requestConfirmTasks', tasks, 'tasksConfirmed');

	private readonly confirmMassDeletion = (counts: MassDeleteCounts) =>
		this.ask('requestConfirmMassDelete', counts, 'massDeleteConfirmed');

	private readonly confirmMassChange = (counts: { changes: number; percent: number }) =>
		this.ask('requestConfirmMassChange', counts, 'massChangeConfirmed');

	private readonly confirmDeletion = (tasks: Array<RemoveLocal>) =>
		this.ask('requestConfirmDelete', tasks, 'deleteConfirmed');

	private readonly openDesk = (by: 'backend' | 'engine', options: SyncOptions) =>
		createConflictDesk({
			ask: (question) => this.ask('requestConflictChoice', question, 'conflictChosen'),
			by,
			// Whoever pulls is there to answer.
			isAsking: Boolean(options.choose || (options.pull && by === 'engine')),
			strategy: this.settings.conflictResolver,
			waiting: this.settings.waitingConflicts,
		});

	private readonly executeSync = async (
		trigger: string,
		options: SyncOptions = {},
	): Promise<SyncTerminateReason> => {
		const { ctx, confirmMassDeletion, confirmTasks } = this;
		const isCancelled = ref(false);
		const cleanup = ctx.on('syncCanceled', () => isCancelled(true));
		let reason!: SyncTerminateReason;
		try {
			ctx.dispatch('syncStarted', { isCancelled, trigger });
			if (isCancelled()) throw syncCancelledError;
			const engine = ctx.getSyncEngine();
			const role = engine?.role();
			forgetOthers(this.settings.waitingConflicts, {
				backend: role !== 'alone',
				engine: role === 'alone' || role === 'after',
			});
			const runEngine = async (entry: SyncEngineEntry, next = options) => {
				const desk = this.openDesk('engine', next);
				const { keptOnRemote, passedOnDeletions } = this.settings;
				const ended = await entry.run({
					confirmMassDeletion,
					confirmTasks,
					desk,
					isCancelled,
					options: next,
					passOnDeletions: (keys) => {
						passOnDeletions(passedOnDeletions, keptOnRemote, keys);
						return ctx.saveSettings();
					},
				});
				const done = ended.result === 'completed' || ended.result === 'noop';
				if (done && !next.preview) desk.settle(next.only);
				return ended;
			};
			if (engine?.role() === 'alone') reason = await runEngine(engine);
			else {
				reason = await this.syncRemoteFs(options, isCancelled);
				if (engine && engineFollows(reason, options, engine))
					reason = await followWithEngine({
						follow: () => ctx.dispatch('engineFollowed'),
						isManual: engine.isManual?.() ?? false,
						options,
						reason,
						runEngine: (next) => runEngine(engine, next),
						syncRemoteFs: (next) => this.syncRemoteFs(next, isCancelled),
					});
			}
		} catch (error) {
			// Stop at a question is the user's choice too, not a failure.
			reason =
				isCancelled() || error === syncCancelledError
					? { result: 'cancelled' }
					: { error: getMessage(error), result: 'failed' };
		} finally {
			cleanup();
			ctx.dispatch('syncTerminated', reason);
		}
		return reason;
	};

	/** Syncs the vault with the storage backend. */
	private readonly syncRemoteFs = (options: SyncOptions, isCancelled: Ref<boolean>) =>
		untilSettled((onOvertaken) => this.syncOnce(options, isCancelled, onOvertaken));

	private readonly syncOnce = async (
		options: SyncOptions,
		isCancelled: Ref<boolean>,
		onOvertaken: () => void,
	): Promise<SyncTerminateReason> => {
		const {
			settings,
			ctx,
			confirmDeletion,
			confirmMassChange,
			confirmMassDeletion,
			confirmTasks,
		} = this;
		const { dispatch, initializeSync, getConflictResolver, translate, getDecider } = ctx;
		const {
			decider = getDecider(),
			remoteLister = listRemote(dispatch),
			conflictResolver = getConflictResolver(),
			detectMoves = true,
			needConfirmDeletion = false,
			needConfirmTasks = false,
			inclusionRules = settings.inclusionRules,
			exclusionRules = settings.exclusionRules,
			preview = false,
		} = options;
		// A preview works on a copy of the kept-on-Drive marks, so it changes nothing.
		const kept = preview ? { ...settings.keptOnRemote } : settings.keptOnRemote;

		let tasks: Array<BaseTask>;
		const infras = initializeSync();
		const { record, localFs } = infras;

		const match = prepareGlobMatch(inclusionRules, exclusionRules);
		const [onLocal, onRemote] = [prepareReporter(match), prepareReporter(match)];
		dispatch('syncInitialized', { ...infras, match });

		const [localList, remoteList] = await Promise.all([
			localFs.list('/', onLocal.reporter),
			remoteLister({
				...infras,
				reporter: (prog) => {
					dispatch('remoteWalkProgress', prog);
					return onRemote.reporter(prog);
				},
			}),
		]);
		if (isCancelled()) throw syncCancelledError;
		const records = new Map(await record.entries());
		const localStats = withinSize(onLocal.pruner(localList), settings);
		const remoteStats = withinSize(onRemote.pruner(remoteList), settings);
		await claimTwins(remoteStats, records, { preview, record });
		const { passedOnDeletions, renames } = settings;
		const stats = { localStats, records, remoteStats };
		if (settleMarks({ kept, passedOn: passedOnDeletions, renames }, stats, preview))
			void ctx.saveSettings();
		if (options.only)
			narrowTo(options.only, { localStats, records, remoteStats }, renames[options.only]);
		for (const names of leaveOutCaseCollisions({ localStats, records, remoteStats }))
			new Notice(translate('caseCollision', names.join(', ')), 15_000);
		dispatch(
			'logSync',
			`Local ${localStats.size} item(s), remote ${remoteStats.size} item(s), record ${records.size} item(s).`,
		);

		const compared = {
			isCancelled,
			localFs,
			localStats,
			records,
			remoteFs: infras.remoteFs,
			remoteStats,
		};
		const sameSizeDifferences = await findSameSizeDifferences(compared);
		if (isCancelled()) throw syncCancelledError;
		const desk = this.openDesk('backend', options);
		const taskFactory = createTaskFactory({
			baseOptions: infras,
			desk,
			resolver: conflictResolver,
			translate,
		});
		tasks = decider({
			localStats,
			logger: (log: string) => dispatch('logSync', log),
			records,
			remoteStats,
			sameSizeDifferences,
			taskFactory,
		});
		if (!preview) tasks = desk.leaveWaiting(tasks);
		if (tasks.length === 0) {
			if (preview) dispatch('requestPreview', []);
			else desk.settle(options.only);
			return { result: 'noop' };
		}

		// Before deletions are held back: a rename is a deletion and a new file, and loses nothing.
		if (detectMoves)
			tasks = findMoves(tasks, translate, {
				isRename: await findVerifiedRenames(compared),
				localStats,
				log: (line) => dispatch('logSync', line),
				records,
				remoteStats,
				renames,
				taskFactory,
			});

		// Another lister, such as the one of realtime sync, may work from memory.
		const everythingThere = options.remoteLister ? undefined : onRemote.seen;
		if (settings.neverDeleteRemote) {
			const before = Object.keys(kept).length;
			const allowed = findPassedOn(tasks, passedOnDeletions, everythingThere);
			tasks = keepOnRemote(tasks, kept, taskFactory, allowed);
			const added = Object.keys(kept).length - before;
			if (added && !preview) {
				dispatch('logSync', `Kept ${added} file(s) on Drive instead of deleting them.`);
				void ctx.saveSettings();
			}
		}

		const sides = { onLocal: onLocal.seen, onRemote: everythingThere, remoteStats };
		tasks = spareFolders(tasks, sides);
		dispatch('logSync', `Planning finished with ${tasks.length} task(s).`);

		const [nonDisplayableTasks, displayableTasks] = partition(
			tasks,
			(task) => task instanceof AddRecord || task instanceof RemoveRecord,
		);
		if (preview) {
			// Stops before any question or task: the plan is all a preview shows.
			dispatch('requestPreview', displayableTasks);
			return { result: 'noop' };
		}
		const reviewed = needConfirmTasks && displayableTasks.length !== 0;
		if (reviewed) {
			const confirmResult = await confirmTasks(displayableTasks);
			tasks = spareFolders([...nonDisplayableTasks, ...confirmResult], sides);
		}

		// A reviewed task list already showed every deletion.
		let deletionsApproved = reviewed;
		const massDeletion = findMassDeletion(
			tasks,
			Math.max(localStats.size, remoteStats.size, records.size),
		);
		if (!reviewed && massDeletion.exceeded) {
			const { local, remote, threshold } = massDeletion;
			dispatch(
				'logSync',
				`${local.length} local and ${remote.length} remote deletion(s) exceed the limit of ${threshold}; asking.`,
			);
			deletionsApproved = await confirmMassDeletion({
				local: local.length,
				remote: remote.length,
			});
			if (!deletionsApproved) tasks = keepDeletedFiles(tasks, massDeletion, taskFactory);
		}

		// Many synced files changing at once usually means a bug or a wrong setting, not edits.
		const massChange = findMassChange(
			tasks,
			new Set(records.keys()),
			Math.max(localStats.size, remoteStats.size, records.size),
		);
		if (!reviewed && massChange.exceeded) {
			const { changes, percent } = massChange;
			dispatch(
				'logSync',
				`${changes} change(s) to synced files (${percent}%) exceed the limit; asking.`,
			);
			if (!(await confirmMassChange({ changes, percent }))) throw syncCancelledError;
		}

		const [removeLocalTasks, otherTasks] = partition(
			tasks,
			(task) => task instanceof RemoveLocal,
		);
		if (needConfirmDeletion && !deletionsApproved && removeLocalTasks.length !== 0) {
			const { delete: deleted, reupload } = await confirmDeletion(removeLocalTasks);
			tasks = [
				...deleted,
				...(await convertDeleteToUpload(reupload, localFs, dispatch)),
				...otherTasks,
			];
		}

		sortTasks(tasks);

		const skipState = settings.skipState;
		const { run, skippedCount } = withoutSkipped(tasks, skipState.skipped);
		if (skippedCount) dispatch('logSync', `Skipping ${skippedCount} file(s) on the skip list.`);
		tasks = run;
		if (tasks.length === 0) {
			desk.settle(options.only);
			return { result: 'noop' };
		}

		if (isCancelled()) throw syncCancelledError;
		dispatch('executionStarted', tasks);
		const failedCount = await runTasks(tasks, {
			desk,
			dispatch,
			isCancelled,
			onOvertaken,
			onSkipListed: (key) => new Notice(translate('fileSkipped', key)),
			skipState,
		});
		if (!isCancelled()) desk.settle(options.only);
		void ctx.saveSettings();

		return isCancelled()
			? { result: 'cancelled' }
			: failedCount
				? {
						error: `Execution of ${failedCount} sync task(s) failed.`,
						result: 'failed',
					}
				: { result: 'completed' };
	};

	root = { executeSync: this.executeSync };
}
