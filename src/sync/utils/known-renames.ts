import type { FileStat, RecordStatsMap, StatsMap } from '@/types';
import type { TaskFactory } from '../decision/interface';
import type { BaseTask, TaskNames } from '../tasks/interface';
import Download from '../tasks/download';
import MoveRemote from '../tasks/move-remote';
import RemoveRemote from '../tasks/remove-remote';
import Upload from '../tasks/upload';

/** Files renamed in the vault since they were last synced: the new name to the synced one. Device-local. */
export type KnownRenames = Record<string, string>;

export function addRename(renames: KnownRenames, oldKey: string, newKey: string) {
	const synced = renames[oldKey] ?? oldKey;
	delete renames[oldKey];
	if (synced === newKey) delete renames[newKey];
	else renames[newKey] = synced;
}

/** Forgets the renames Drive has followed, and those of files that were never synced. */
export function settleRenames(renames: KnownRenames, records: RecordStatsMap) {
	const settled = Object.keys(renames).filter((key) => !records.has(renames[key]));
	for (const key of settled) delete renames[key];
	return settled.length > 0;
}

/** Renamed and edited here: the remote file takes the new name, then syncs like any edited one. */
class MoveRemoteAndSync extends MoveRemote {
	constructor(
		renamed: Upload,
		oldKey: string,
		private readonly next: BaseTask,
	) {
		super({ ...renamed.options, oldKey });
	}

	async exec() {
		await super.exec();
		await this.next.exec();
	}
}

/** Keeps a file that was renamed and also edited one file, by what Obsidian said about it. */
export default function followKnownRenames(
	tasks: Array<BaseTask>,
	renames: KnownRenames,
	{
		localStats,
		records,
		remoteStats,
		taskFactory,
		translate,
	}: {
		localStats: StatsMap;
		records: RecordStatsMap;
		remoteStats: StatsMap;
		taskFactory: TaskFactory;
		translate: (name: TaskNames) => string;
	},
): Array<BaseTask> {
	const replaced = new Set<BaseTask>();
	const moves: Array<BaseTask> = [];
	const byKey = new Map(tasks.map((task) => [task.key, task]));
	/** What is left to do once the file has its new name on the remote. */
	const nextFor = (renamed: Upload, old: BaseTask | undefined, remote: FileStat) => {
		if (old instanceof RemoveRemote) return renamed;
		// Edited there too, which is settled like any other note edited on both sides.
		if (old instanceof Download)
			return taskFactory('resolveConflict', {
				key: renamed.key,
				local: renamed.local,
				remote: { ...remote, key: renamed.key },
			});
	};
	for (const renamed of tasks) {
		const oldKey = renames[renamed.key];
		if (!oldKey || !(renamed instanceof Upload) || localStats.has(oldKey)) continue;
		const remote = remoteStats.get(oldKey);
		if (!remote || remote.isDir || records.get(oldKey)?.isDir !== false) continue;
		if (records.has(renamed.key) || remoteStats.has(renamed.key)) continue;
		const old = byKey.get(oldKey);
		const next = nextFor(renamed, old, remote);
		if (!old || !next) continue;
		const move = new MoveRemoteAndSync(renamed, oldKey, next);
		move.prettyName = translate('moveRemote');
		moves.push(move);
		replaced.add(renamed).add(old);
	}
	return [...tasks.filter((task) => !replaced.has(task)), ...moves];
}
