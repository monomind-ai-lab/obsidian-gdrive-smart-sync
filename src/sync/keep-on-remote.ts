import type { RecordStatsMap, StatsMap } from '@/types';
import { isSub } from '@/shared/path';
import type { BaseTask, TaskFactory } from './index';
import MoveRemote from './tasks/move-remote';
import RemoveRemote from './tasks/remove-remote';

/**
 * Files deleted in the vault but kept on Drive, by key, with the Drive version that was
 * kept (a file's uid, or '' for a folder). Device-local.
 */
export type KeptOnRemote = Record<string, string>;

/**
 * Files whose deletion or rename a sync engine brought into the vault, and which go from Drive
 * too, whatever the user keeps there. Remembered until Drive followed, so a sync that stops
 * halfway loses none. Device-local.
 */
export type PassedOnDeletions = Record<string, true>;

/** Adds deletions to pass on. A file the user keeps on Drive was deleted here before. */
export function passOnDeletions(
	passedOn: PassedOnDeletions,
	kept: KeptOnRemote,
	keys: ReadonlyArray<string>,
) {
	for (const key of keys) if (!(key in kept)) passedOn[key] = true;
}

/** Forgets the deletions Drive has followed, and those of files that are in the vault. */
export function settlePassedOn(
	passedOn: PassedOnDeletions,
	localStats: StatsMap,
	remoteStats: StatsMap,
) {
	const settled = Object.keys(passedOn).filter(
		(key) => localStats.has(key) || !remoteStats.has(key),
	);
	for (const key of settled) delete passedOn[key];
	return settled.length > 0;
}

/**
 * The planned Drive deletions that go ahead: those passed on, and the folders that they and
 * the planned moves leave empty. `onRemote` has every item on Drive, also what the filters leave out, so that a
 * folder never takes anything else with it; without a full list, folders stay.
 */
export function findPassedOn(
	tasks: ReadonlyArray<BaseTask>,
	passedOn: PassedOnDeletions,
	onRemote?: ReadonlySet<string>,
): Set<BaseTask> {
	const removals = tasks.filter((task) => task instanceof RemoveRemote);
	const files = removals.filter(({ key, remote }) => !remote.isDir && key in passedOn);
	const moved = tasks.flatMap((task) =>
		task instanceof MoveRemote ? [task.options.oldKey] : [],
	);
	const going = new Set([...files.map(({ key }) => key), ...moved]);
	const allowed = new Set<BaseTask>(files);
	if (!onRemote) return allowed;
	const folders = removals
		.filter(({ key, remote }) => remote.isDir && [...going].some((path) => isSub(key, path)))
		.toSorted((a, b) => b.key.length - a.key.length);
	for (const folder of folders) {
		if (![...onRemote].every((key) => !isSub(folder.key, key) || going.has(key))) continue;
		going.add(folder.key);
		allowed.add(folder);
	}
	return allowed;
}

const version = (stat: { isDir: boolean; uid?: string }) => (stat.isDir ? '' : (stat.uid ?? ''));

/**
 * Hides kept files from the remote listing, so they are neither deleted nor downloaded
 * again. A mark is dropped when the file is gone from Drive, back in the vault, or changed
 * on Drive since it was kept (a new version is worth syncing). A file back in the vault is
 * an edit of the kept one, not a second file with its name. Returns whether any mark was
 * dropped.
 */
export function hideKeptOnRemote(
	kept: KeptOnRemote,
	localStats: StatsMap,
	remoteStats: StatsMap,
	records: RecordStatsMap,
): boolean {
	let changed = false;
	for (const [key, keptVersion] of Object.entries(kept)) {
		const remote = remoteStats.get(key);
		if (remote && !localStats.has(key) && version(remote) === keptVersion) {
			remoteStats.delete(key);
			continue;
		}
		if (remote?.isDir === false && !records.has(key) && remote.uid === keptVersion)
			records.set(key, { isDir: false, local: '', remote: keptVersion });
		delete kept[key];
		changed = true;
	}
	return changed;
}

/**
 * Replaces Drive deletions with forgetting the record, and marks the files as kept, except
 * for the `allowed` ones.
 * Returns the new task list.
 */
export function keepOnRemote(
	tasks: Array<BaseTask>,
	kept: KeptOnRemote,
	taskFactory: TaskFactory,
	allowed: ReadonlySet<BaseTask> = new Set(),
): Array<BaseTask> {
	return tasks.map((task) => {
		if (!(task instanceof RemoveRemote) || allowed.has(task)) return task;
		kept[task.key] = version(task.options.remote);
		const { local: _local, remote: _remote, ...options } = task.options;
		return taskFactory('removeRecord', options);
	});
}
