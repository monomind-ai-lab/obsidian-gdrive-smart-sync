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
import type { SkipState } from '@/sync/skip-list';
import type { KnownRenames } from '@/sync/utils/known-renames';
import type { IsRename } from '@/sync/utils/verified-renames';
import type { RecordStatsMap, Stat, StatsMap, TogglableValue } from '@/types';
import { EditedMeanwhileError } from '@/fs/vault/edit-guard';
import { UnusableNameError } from '@/fs/vault/request';
import { getMessage } from '@/shared/error';
import { convertMoves, CreateRemoteDir, taskMap, Upload } from '@/sync';
import { countOutcome } from '@/sync/skip-list';
import followRenames from '@/sync/utils/follow-renames';
import followKnownRenames from '@/sync/utils/known-renames';
import type { Dispatch } from './event-bus';
import type { Infras } from './registrar';
import type { RemoteLister, TaskInfo } from './sync';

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
		onSkipListed,
		skipState,
	}: {
		desk: ConflictDesk;
		isCancelled: () => boolean;
		dispatch: Dispatch<Events>;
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
