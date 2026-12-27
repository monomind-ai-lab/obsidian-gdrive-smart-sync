import type { Events } from '@';
import type { App } from 'obsidian';
import { Notice } from 'obsidian';
import type { Dispatch } from '@/modules/event-bus';
import type { Translate } from '@/modules/i18n';
import type { SyncTerminateReason } from '@/modules/sync';
import type { SyncEngineRequest } from '@/modules/sync-engine';
import type { DatabaseAsync } from '@/shared/key-value-store';
import type { TaskNames } from '@/sync';
import { syncCancelledError } from '@/sync';
import { massDeleteThreshold } from '@/sync/mass-delete';
import type { SyncReport } from './engine/sync.ts';
import type { SyncOptions, SyncState } from './engine/types.ts';
import type { FileRules } from './host';
import type { GitTranslations } from './i18n';
import type { Repository } from './repository';
import type { GitSettings } from './setting';
import { Codec } from './engine/codec.ts';
import { localizeError } from './engine/errors.ts';
import { LfsLayer, lfsPatternsFrom } from './engine/lfs.ts';
import { SyncCancelled, SyncEngine } from './engine/sync.ts';
import { emptyState } from './engine/types.ts';
import { createHost } from './host';
import {
	PlannedChange,
	reportedChanges,
	toFailedInfo,
	toInfo,
	toPlannedChanges,
} from './plan-tasks';
import { isIncoming } from './pull';
import createRemote from './remotes';
import { HOST_NAMES, parseRepository, repositoryUrl } from './repository';

export type GitDB = DatabaseAsync<Record<`git-${string}`, unknown>>;

/** How the last sync with the Git host went, for the settings. */
export type LastGitSync = {
	at: number;
	error?: string;
	skipped: number;
};

export type GitSyncContext = {
	app: App;
	dispatch: Dispatch<Events>;
	indexedDB: GitDB;
	translate: Translate<GitTranslations & Record<TaskNames, string>>;
	rules: () => FileRules & {
		/** Paths, by key, of files the user deleted here but keeps on Drive. */
		keptOnRemote: Record<string, unknown>;
	};
	settings: GitSettings;
	getToken: (repository: Repository) => string;
	/** Tells this vault's stores apart from those of other vaults on the device. */
	scope: string;
	isDisposed: () => boolean;
	saveLast: (last: LastGitSync) => void;
};

type Session = {
	engine: SyncEngine;
	state: SyncState;
	saveState: () => Promise<void>;
	/** Deletions the user has already agreed to in the review. */
	approved: Set<string>;
};

/**
 * What the last sync recorded, per server: the engine itself notices another repository or
 * branch, but not the same names on another server, whose missing files are no deletions.
 */
const stateKey = ({ origin }: Repository) => `state ${origin}`;

/** Versions the vault had since the last backup, by path: "noteFile" adds them. */
const HAD_KEY = 'had';
/** Paths whose deletion or move was pulled. One of them in the repository is a new file. */
const goneKey = ({ origin }: Repository) => `gone ${origin}`;

/** A problem already described for the user, which must not be taken for a network error. */
class DescribedError extends Error {
	override name = 'DescribedError';
}

const describe = (error: unknown, service: string) =>
	error instanceof DescribedError ? error.message : localizeError(error, service);

/** Not left out: deselected by the user, or waiting for the user's choice. */
const HELD_BACK = new Set(['changedThere', 'deferred', 'needsChoice']);

/** Files the engine left out, with the reason. */
const leftOut = ({ skipNotes = [], skipped }: SyncReport) =>
	skipped.filter((_, index) => !HELD_BACK.has(skipNotes[index]?.code));

/**
 * Deletions the user declined: without a record of them, the next pass sees files that
 * exist on one side only and copies them back to the other.
 */
async function bringBack({ state, saveState }: Session, paths: ReadonlyArray<string>) {
	for (const path of paths) {
		delete state.base[path];
		delete state.baseNorm[path];
	}
	state.dirty = true;
	await saveState();
}

/** Runs the Git engine as part of a sync: on its own, or as a backup after Google Drive. */
export default class GitSync {
	/** Repositories whose visibility was checked since Obsidian started, with their default branch. */
	private readonly checked = new Map<string, string>();
	private lfs = { head: '', patterns: [] as Array<string> };

	constructor(private readonly ctx: GitSyncContext) {}

	readonly repository = () => {
		const { host, repository } = this.ctx.settings;
		return repository ? parseRepository(repository, host) : undefined;
	};

	private readonly store = () => this.ctx.indexedDB.getStore(`git-${this.ctx.scope}`);

	readonly clearRecords = () => this.store().clear();

	/** Remembers the version of a file that Drive just synced on its own. */
	readonly noteFile = async (path: string) => {
		const { app, getToken } = this.ctx;
		const repository = this.repository();
		// Without a finished setup there is no backup this could matter to.
		if (!repository || !getToken(repository)) return;
		if (!(await app.vault.adapter.exists(path))) return;
		const layers = [new LfsLayer(this.connect().remote, 0, undefined, this.lfs.patterns)];
		const sha = await new Codec(layers).storedSha(
			path,
			await app.vault.adapter.readBinary(path),
		);
		const store = this.store();
		const had = ((await store.get(HAD_KEY)) as Record<string, Array<string>> | undefined) ?? {};
		await store.set(HAD_KEY, { ...had, [path]: [...(had[path] ?? []), sha] });
	};

	readonly run = async (request: SyncEngineRequest): Promise<SyncTerminateReason> => {
		const { ctx } = this;
		const { mode } = ctx.settings;
		const pulls = mode === 'both' && Boolean(request.options.pull);
		const service = HOST_NAMES[this.repository()?.host ?? ctx.settings.host];
		try {
			const session = await this.open(request);
			if (pulls) return await this.pull(session, request);
			return mode === 'both'
				? await this.backUp(session, request)
				: await this.sync(session, request);
		} catch (error) {
			if (
				request.isCancelled() ||
				error === syncCancelledError ||
				error instanceof SyncCancelled
			)
				return { result: 'cancelled' };
			const reason = describe(error, service);
			ctx.saveLast({ at: Date.now(), error: reason, skipped: 0 });
			return {
				error:
					mode === 'both'
						? ctx.translate(pulls ? 'pullFailed' : 'backupFailed', { reason, service })
						: reason,
				result: 'failed',
			};
		}
	};

	/**
	 * Checks access and that the repository may hold the vault. Returns the branch to use:
	 * the chosen one, or the repository's own default.
	 */
	readonly check = async (fresh = false) => {
		const { settings, translate } = this.ctx;
		const { repository, remote } = this.connect();
		const url = repositoryUrl(repository);
		const known = fresh ? undefined : this.checked.get(url);
		if (known !== undefined) return { branch: settings.branch || known, isPrivate: undefined };
		const found = await remote.getRepo();
		if (!found) throw new DescribedError(translate('repositoryNotFound', url));
		if (!found.private && !settings.allowPublic)
			throw new DescribedError(translate('publicRefused', url));
		this.checked.set(url, found.default_branch);
		return { branch: settings.branch || found.default_branch, isPrivate: found.private };
	};

	/** `check` for the Test button, with the error in words. */
	readonly test = async () => {
		try {
			return await this.check(true);
		} catch (error) {
			throw new DescribedError(describe(error, HOST_NAMES[this.ctx.settings.host]));
		}
	};

	/** The public check runs again, after a setting it depends on changed. */
	readonly forgetChecks = () => this.checked.clear();

	private readonly connect = () => {
		const { getToken, indexedDB, scope, settings, translate } = this.ctx;
		const repository = this.repository();
		if (!repository)
			throw new DescribedError(
				translate(settings.repository ? 'repositoryInvalid' : 'repositoryMissing'),
			);
		const token = getToken(repository);
		if (!token)
			throw new DescribedError(translate('tokenMissing', HOST_NAMES[repository.host]));
		const cache = indexedDB.getStore(`git-${scope}`);
		const key = `files ${repositoryUrl(repository)}`;
		const remote = createRemote(repository, token, {
			load: () => cache.get(key),
			save: (value) => cache.set(key, value),
		});
		return { remote, repository };
	};

	private readonly open = async (request: SyncEngineRequest): Promise<Session> => {
		const { ctx } = this;
		const { remote, repository } = this.connect();
		const { branch } = await this.check();
		const pulls = ctx.settings.mode === 'both' && Boolean(request.options.pull);
		const patterns = await this.lfsPatterns(remote, branch);
		const store = this.store();
		const state =
			((await store.get(stateKey(repository))) as SyncState | undefined) ?? emptyState();
		const saveState = () => store.set(stateKey(repository), state);
		const had = (await store.get(HAD_KEY)) as Record<string, Array<string>> | undefined;
		const approved = new Set<string>();
		const log = (line: string) => ctx.dispatch('logSync', line);
		const engine = new SyncEngine(
			createHost({
				app: ctx.app,
				backup: ctx.settings.mode === 'both' && !pulls,
				branch,
				codec: new Codec([new LfsLayer(remote, 0, undefined, patterns)]),
				confirmDeletes: async (local, removed) => {
					const isNew = (path: string) => !approved.has(path);
					// A pull deletes only what was reviewed, not a file that disappears while it runs.
					if (pulls) return local.some(isNew) ? 'skip' : 'proceed';
					if (![...local, ...removed].some(isNew)) return 'proceed';
					const count = local.length + removed.length;
					const many = count > massDeleteThreshold(Object.keys(state.base).length);
					const ask = many || (request.options.needConfirmDeletion && local.length > 0);
					if (!ask) return 'proceed';
					const agreed = await request.confirmMassDeletion({
						local: local.length,
						remote: removed.length,
						routine: !many,
						service: HOST_NAMES[repository.host],
					});
					return agreed ? 'proceed' : 'skip';
				},
				desk: request.desk,
				hadVersion: (path, sha) => had?.[path]?.includes(sha) ?? false,
				isStopped: () => request.isCancelled() || ctx.isDisposed(),
				log,
				// The count is shown next to the label, so it is left out of the text.
				progress: (text, completed = 0, total = 1) =>
					ctx.dispatch('remoteWalkProgress', {
						completed,
						label: text.replace(/ \d+\/\d+$/u, ''),
						total,
					}),
				remote,
				repository,
				rules: ctx.rules(),
				saveState,
				service: HOST_NAMES[repository.host],
				// The setting is hidden with a backup, so a pull merges and asks.
				settings: pulls ? { conflicts: 'auto' } : ctx.settings,
				shared: ctx.settings.mode === 'both',
				state,
			}),
		);
		return { approved, engine, saveState, state };
	};

	/** Patterns the repository keeps in Git LFS; read again only when its head has moved. */
	private readonly lfsPatterns = async (
		remote: ReturnType<typeof createRemote>,
		branch: string,
	) => {
		const head = await remote.getRef(branch);
		if (!head) return [];
		if (this.lfs.head !== head) {
			const file = await remote.getFileAt('.gitattributes', head);
			const patterns = file ? lfsPatternsFrom(new TextDecoder().decode(file)) : [];
			this.lfs = { head, patterns };
		}
		return this.lfs.patterns;
	};

	/** Makes the repository a copy of the vault. Nothing in the vault changes. */
	private readonly backUp = async (
		{ engine }: Session,
		{ desk }: SyncEngineRequest,
	): Promise<SyncTerminateReason> => {
		const { dispatch, rules, saveLast, translate } = this.ctx;
		// Files deleted here but kept on Drive are kept in the backup too.
		const defer = new Set(
			Object.keys(rules().keptOnRemote).filter((key) => !key.endsWith('/')),
		);
		const report = await engine.run('push', { defer });
		const { failures, tasks } = reportedChanges(report, translate);
		for (const { key, name } of tasks)
			dispatch('logSync', `Backup: \`${name}\` of \`${key}\`.`);
		const skipped = leftOut(report);
		for (const line of skipped) dispatch('logSync', `Backup left out ${line}.`);
		if (failures.length) {
			const [{ error, task }] = failures;
			throw new DescribedError(`${task.key}: ${error}`);
		}
		await this.store().set(HAD_KEY, {});
		// These changed in the repository too. Only a pull may settle that, with the user there.
		for (const { code, path } of report.skipNotes ?? [])
			if (code === 'changedThere') desk.hold(path, 'pull');
		saveLast({ at: Date.now(), skipped: skipped.length });
		return { result: report.upToDate ? 'noop' : 'completed' };
	};

	/** Two-way sync between the vault and the repository. */
	private readonly sync = async (
		session: Session,
		{ confirmTasks, options }: SyncEngineRequest,
	): Promise<SyncTerminateReason> => {
		const { dispatch, translate } = this.ctx;
		const { approved, engine } = session;
		const run: SyncOptions = {};
		if (options.only) run.only = new Set([options.only]);
		if (options.preview || options.needConfirmTasks) {
			const { decisions } = await engine.preview('sync');
			const planned = toPlannedChanges(decisions, translate);
			if (options.preview) {
				dispatch('requestPreview', planned);
				return { result: 'noop' };
			}
			if (planned.length) {
				const chosen = new Set(await confirmTasks(planned));
				const left = planned.filter((change) => !chosen.has(change));
				run.defer = new Set(left.flatMap((change) => change.paths()));
				for (const { key } of planned) if (!run.defer.has(key)) approved.add(key);
			}
		}
		let report = await engine.run('sync', run);
		const changes = [reportedChanges(report, translate)];
		if (report.guardKept?.length) {
			await bringBack(session, report.guardKept);
			report = await engine.run('sync', run);
			changes.push(reportedChanges(report, translate));
		}
		const skipped = leftOut(report);
		for (const line of skipped) dispatch('logSync', `Left out ${line}.`);
		return this.announce(changes, skipped.length);
	};

	/**
	 * Brings the changes made in the repository into the vault, each one reviewed. The rest
	 * of the plan is left to the backup that follows.
	 */
	private readonly pull = async (
		{ approved, engine, state }: Session,
		{ confirmTasks, desk, options, passOnDeletions }: SyncEngineRequest,
	): Promise<SyncTerminateReason> => {
		const { rules, settings, translate } = this.ctx;
		const service = HOST_NAMES[settings.host];
		const { decisions } = await engine.preview('sync');
		const store = this.store();
		const key = goneKey(this.connect().repository);
		const gone = new Set((await store.get(key)) as Array<string> | undefined);
		// Files deleted here but kept on Drive are still in the repository. Without a record of
		// them they look new, but only one whose deletion was pulled before really is.
		const { keptOnRemote } = rules();
		const isKept = (path: string) =>
			path in keptOnRemote && !(path in state.base) && !gone.has(path);
		const incoming = toPlannedChanges(decisions, translate).filter(
			(change) =>
				isIncoming(change) &&
				!isKept(change.key) &&
				// Choosing brings in only the files that wait for it, which needs no review.
				(!options.choose || change.paths().some(desk.isKnown)),
		);
		if (!incoming.length) {
			if (!options.choose) new Notice(translate('pullNothing', service));
			return { result: 'noop' };
		}
		const chosen = new Set(options.choose ? incoming : await confirmTasks(incoming));
		const taken = incoming.filter((change) => chosen.has(change));
		const only = new Set(taken.flatMap((change) => change.paths()));
		if (!only.size) return { result: 'noop' };
		for (const change of taken) {
			if (change.name !== 'removeLocal' && change.name !== 'moveLocal') continue;
			const path = change.options.oldKey ?? change.key;
			gone.add(path);
			approved.add(path);
		}
		await store.set(key, [...gone]);
		// Names that go from the vault: files deleted there, and the old name of moved ones.
		const left = taken.flatMap(({ key: path, name, options: { oldKey } }) =>
			name === 'removeLocal' ? [path] : oldKey === undefined ? [] : [oldKey],
		);
		if (left.length && settings.pullDeletesOnDrive) await passOnDeletions(left);
		const report = await engine.run('sync', { only });
		const changes = reportedChanges(report, translate);
		const reason = this.announce([changes], leftOut(report).length);
		if (reason.result === 'completed')
			new Notice(translate('pulled', { count: changes.tasks.length, service }));
		return reason;
	};

	private readonly announce = (
		changes: Array<ReturnType<typeof reportedChanges>>,
		skipped: number,
	): SyncTerminateReason => {
		const { dispatch, saveLast } = this.ctx;
		const tasks: Array<PlannedChange> = changes.flatMap((change) => change.tasks);
		const failures = changes.at(-1)?.failures ?? [];
		const count = tasks.length + failures.length;
		if (count) dispatch('executionStarted', [...tasks, ...failures.map(({ task }) => task)]);
		for (const task of tasks) dispatch('taskCompleted', toInfo(task));
		for (const { error, task } of failures) dispatch('taskFailed', toFailedInfo(task, error));
		const error = failures.length
			? `Execution of ${failures.length} sync task(s) failed.`
			: undefined;
		saveLast({ at: Date.now(), error, skipped });
		if (error) return { error, result: 'failed' };
		return { result: count ? 'completed' : 'noop' };
	};
}
