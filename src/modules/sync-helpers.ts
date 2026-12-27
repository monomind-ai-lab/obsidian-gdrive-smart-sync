import type { Events } from '@';
import type { Fs } from '@/fs';
import type {
	BaseTask,
	ConflictResolver,
	RemoveLocal,
	TaskFactory,
	TaskNames,
	TaskOptionsMap,
} from '@/sync';
import type { ConflictDesk } from '@/sync/conflict-desk';
import type { KeptOnRemote, PassedOnDeletions } from '@/sync/keep-on-remote';
import type { SkipState } from '@/sync/skip-list';
import type { KnownRenames } from '@/sync/utils/known-renames';
import type { IsRename } from '@/sync/utils/verified-renames';
import type { RecordStatsMap, Stat, StatsMap, TogglableValue, Twin } from '@/types';
import RemoteChangedError from '@/fs/remote-changed';
import { EditedMeanwhileError } from '@/fs/vault/edit-guard';
import { UnusableNameError } from '@/fs/vault/request';
import { getMessage } from '@/shared/error';
import { convertMoves, CreateRemoteDir, taskMap, Upload } from '@/sync';
import { hideKeptOnRemote, settlePassedOn } from '@/sync/keep-on-remote';
import { countOutcome } from '@/sync/skip-list';
import followRenames from '@/sync/utils/follow-renames';
import followKnownRenames, { settleRenames } from '@/sync/utils/known-renames';
import type { Dispatch } from './event-bus';
import type { Infras } from './registrar';
import type { RemoteLister, SyncTerminateReason, TaskInfo } from './sync';

/** The files by key, without those over the size limit. */
export function withinSize(
	stats: Array<Stat>,
	{ maxFileSize }: { maxFileSize: TogglableValue },
): StatsMap {
	const largest = maxFileSize.enabled ? maxFileSize.value : Infinity;
	return new Map(
		stats.filter((stat) => stat.isDir || stat.size <= largest).map((stat) => [stat.key, stat]),
	);
}

export function createTaskFactory({
	baseOptions,
	translate,
	resolver,
	desk,
}: {
	baseOptions: Infras;
	translate: (name: TaskNames) => string;
	resolver: ConflictResolver;
	desk: ConflictDesk;
}): TaskFactory {
	return (<N extends TaskNames>(name: N, options: TaskOptionsMap[N]) => {
		const task =
			name === 'resolveConflict'
				? new taskMap[name]({ ...options, ...baseOptions, desk, resolver } as never)
				: new taskMap[name]({ ...options, ...baseOptions } as never);
		task.prettyName = translate(name);
		return task;
	}) as TaskFactory;
}

export function partition<T, U extends T>(
	items: ReadonlyArray<T>,
	predicate: (item: T, index: number) => item is U,
): [Array<U>, Array<Exclude<T, U>>] {
	const truthy: Array<T> = [];
	const falsy: Array<T> = [];
	for (let i = 0; i < items.length; i++) (predicate(items[i], i) ? truthy : falsy).push(items[i]);
	return [truthy as Array<U>, falsy as Array<Exclude<T, U>>];
}

export function toTaskInfo({ key, name, prettyName, local, remote }: BaseTask): TaskInfo {
	const isDir = local?.isDir ?? remote?.isDir ?? false;
	return { isDir, key, name, prettyName };
}

/** Runs every task at once and returns how many failed. Stops counting once cancelled. */
export async function runTasks(
	tasks: Array<BaseTask>,
	{
		desk,
		dispatch,
		isCancelled,
		onOvertaken,
		onSkipListed,
		skipState,
	}: {
		desk: ConflictDesk;
		isCancelled: () => boolean;
		dispatch: Dispatch<Events>;
		/** Another device was faster; the files involved are left as they are. */
		onOvertaken: () => void;
		onSkipListed: (key: string) => void;
		skipState: SkipState;
	},
) {
	let failedCount = 0;
	await Promise.all(
		tasks.map(async (task) => {
			try {
				await task.exec();
				countOutcome(skipState, task.key, true);
				if (desk.isHeld(task.key)) dispatch('conflictHeld', task.key);
				else dispatch('taskCompleted', toTaskInfo(task));
			} catch (error) {
				if (isCancelled()) return;
				// Nothing went wrong: the next sync starts from the newer version.
				if (error instanceof EditedMeanwhileError)
					return dispatch('logSync', error.message);
				if (error instanceof RemoteChangedError) {
					onOvertaken();
					return dispatch('logSync', error.message);
				}
				failedCount++;
				const unusable = error instanceof UnusableNameError;
				if (countOutcome(skipState, task.key, false, unusable)) {
					dispatch('logSync', `Moved \`${task.key}\` to the skip list.`);
					onSkipListed(task.key);
				}
				dispatch('taskFailed', { ...toTaskInfo(task), error: getMessage(error) });
			}
		}),
	);
	return failedCount;
}

const MAX_ROUNDS = 3;

/** Syncs again at once when another device changed something meanwhile, to combine the edits. */
export async function untilSettled(
	sync: (onOvertaken: () => void) => Promise<SyncTerminateReason>,
): Promise<SyncTerminateReason> {
	let isDone = false;
	for (let round = 0; round < MAX_ROUNDS; round++) {
		let isOvertaken = false;
		// oxlint-disable-next-line no-await-in-loop : each round starts from what the last one left.
		const reason = await sync(() => (isOvertaken = true));
		isDone ||= reason.result === 'completed';
		if (!isOvertaken || reason.result !== 'completed')
			return isDone && reason.result === 'noop' ? { result: 'completed' } : reason;
	}
	return { error: 'Another device keeps changing the same files. Sync again.', result: 'failed' };
}

/** Drops the marks on files that are settled. Returns whether the settings have to be saved. */
export function settleMarks(
	{
		kept,
		passedOn,
		renames,
	}: { kept: KeptOnRemote; passedOn: PassedOnDeletions; renames: KnownRenames },
	{
		localStats,
		records,
		remoteStats,
	}: { localStats: StatsMap; records: RecordStatsMap; remoteStats: StatsMap },
	isPreview: boolean,
) {
	const isSettled =
		!isPreview &&
		[settlePassedOn(passedOn, localStats, remoteStats), settleRenames(renames, records)].some(
			Boolean,
		);
	return (hideKeptOnRemote(kept, localStats, remoteStats, records) && !isPreview) || isSettled;
}

/**
 * Two devices that create the same note at once leave two files on the remote, and every device
 * goes on with the older one. The device that made the other one still has its text. Without a
 * record both versions count as new, so they are merged or the user is asked. Of two equal files
 * one is simply dropped. The same goes for a file that was deleted by somebody who may not have
 * known this device's last edit: the remote has none then, so the edit is sent again.
 */
export async function claimTwins(
	remoteStats: StatsMap,
	records: RecordStatsMap,
	{ record, preview }: { record: Infras['record']; preview: boolean },
) {
	const discard = async (twin: Twin, onClaimed?: () => Promise<void>) => {
		if (preview) return;
		try {
			await twin.discard(onClaimed);
		} catch (error) {
			// Edited elsewhere in the meantime. That device has it, and claims it in its turn.
			if (!(error instanceof RemoteChangedError)) throw error;
		}
	};
	for (const [key, stat] of remoteStats) {
		if (stat.isDir || !stat.twins) continue;
		const known = records.get(key);
		/* oxlint-disable no-await-in-loop : hardly ever more than one. */
		for (const twin of stat.twins)
			if (twin.uid === stat.uid) await discard(twin);
			else if (known && !known.isDir && known.remote === twin.uid) {
				records.delete(key);
				await discard(twin, () => record.delete(key));
			} else if (stat.isGone) await discard(twin);
		/* oxlint-enable no-await-in-loop */
		if (stat.isGone) remoteStats.delete(key);
	}
}

/** Lists the remote folder, and makes it again when it was deleted. */
export const listRemote =
	(dispatch: Dispatch<Events>): RemoteLister =>
	async ({ record, remoteFs, reporter }) => {
		try {
			return await remoteFs.list('/', reporter);
		} catch (error) {
			if (await remoteFs.exists('/')) throw error;
			dispatch('logSync', 'Remote root deleted, recreating.');
			await Promise.all([remoteFs.mkdir('/', true), record.clear()]);
			return [];
		}
	};

/** Turns deletions with a matching new file into moves, also when the file was edited too. */
export function findMoves(
	tasks: Array<BaseTask>,
	translate: (name: TaskNames) => string,
	{
		isRename,
		localStats,
		log,
		records,
		remoteStats,
		renames,
		taskFactory,
	}: {
		isRename: IsRename;
		localStats: StatsMap;
		log: (line: string) => void;
		records: RecordStatsMap;
		remoteStats: StatsMap;
		renames: KnownRenames;
		taskFactory: TaskFactory;
	},
) {
	const stats = { isRename, localStats, records, remoteStats };
	const moved = followKnownRenames(
		convertMoves(followRenames(tasks, translate, stats), translate, records, isRename),
		renames,
		{ ...stats, taskFactory, translate },
	);
	const converted = tasks.length - moved.length;
	if (converted) log(`Discovered and converted ${converted} move task(s).`);
	return moved;
}

/** Vault deletions the user declined: the files go to the remote again instead. */
export async function convertDeleteToUpload(
	tasks: Array<RemoveLocal>,
	localFs: Fs,
	dispatch: Dispatch<Events>,
) {
	const final: Array<Upload | CreateRemoteDir> = [];
	await Promise.all(
		tasks.map(async ({ options }) => {
			const local = await localFs.stat(options.key);
			if (!local)
				dispatch('logSync', `Local file \`${options.key}\` not found during reupload.`);
			else if (local.isDir) final.push(new CreateRemoteDir({ ...options, local }));
			else final.push(new Upload({ ...options, local }));
		}),
	);
	return final;
}
