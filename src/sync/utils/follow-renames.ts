import type { RecordStatsMap, StatsMap } from '@/types';
import { readWithSize, writeWithValue } from '@/utils/pipe';
import type { BaseTask, TaskNames } from '../tasks/interface';
import type { IsRename } from './verified-renames';
import Download from '../tasks/download';
import MoveLocal from '../tasks/move-local';
import MoveRemote from '../tasks/move-remote';
import Upload from '../tasks/upload';

/** Renamed on the remote and edited here: the vault file takes the new name, then goes up. */
class MoveLocalAndUpload extends MoveLocal {
	constructor(
		private readonly edited: Upload,
		renamed: Download,
	) {
		super({ ...renamed.options, oldKey: edited.key });
	}

	async exec() {
		const { edited, key, localFs, record, remoteFs } = this;
		const stat = { ...edited.local, key };
		const value = await readWithSize(localFs, edited.key, edited.local);
		if (!value) return;
		await localFs.move(edited.key, key);
		const remote = await writeWithValue(remoteFs, key, value, stat);
		await record.delete(edited.key);
		await record.set(key, { isDir: false, local: stat.uid, remote });
	}
}

/** Renamed here and edited on the remote: the remote file takes the new name, then comes down. */
class MoveRemoteAndDownload extends MoveRemote {
	constructor(
		private readonly edited: Download,
		renamed: Upload,
	) {
		super({ ...renamed.options, oldKey: edited.key });
	}

	async exec() {
		const { edited, key, localFs, record, remoteFs } = this;
		const stat = { ...edited.remote, key };
		const value = await readWithSize(remoteFs, edited.key, edited.remote);
		if (!value) return;
		await remoteFs.move(edited.key, key);
		const local = await writeWithValue(localFs, key, value, stat);
		await record.delete(edited.key);
		await record.set(key, { isDir: false, local, remote: stat.uid });
	}
}

/**
 * A file renamed on one side and edited on the other looks like a new file next to an edited
 * one, which would leave two notes. The content the renamed one still has gives it away.
 */
export default function followRenames(
	tasks: Array<BaseTask>,
	translate: (name: TaskNames) => string,
	{
		isRename = () => true,
		localStats,
		records,
		remoteStats,
	}: {
		isRename?: IsRename;
		localStats: StatsMap;
		records: RecordStatsMap;
		remoteStats: StatsMap;
	},
): Array<BaseTask> {
	const uploads = tasks.filter((task) => task instanceof Upload);
	const downloads = tasks.filter((task) => task instanceof Download);
	const recordOf = (key: string) => {
		const record = records.get(key);
		return record?.isDir === false ? record : undefined;
	};
	/** The one new file with that content; with several there is no telling which it became. */
	const only = <T>(files: Array<T>) => (files.length === 1 ? files[0] : undefined);
	const replaced = new Set<BaseTask>();
	const moves: Array<BaseTask> = [];
	const pair = (edited: BaseTask, renamed: BaseTask, move: BaseTask) => {
		replaced.add(edited).add(renamed);
		move.prettyName = translate(move.name);
		moves.push(move);
	};

	for (const edited of uploads) {
		const record = recordOf(edited.key);
		// With the file still there under its old name, the new one is a copy.
		if (!record || remoteStats.has(edited.key)) continue;
		const renamed = only(
			downloads.filter(
				({ key, remote }) =>
					!records.has(key) && remote.size > 0 && remote.uid === record.remote,
			),
		);
		if (renamed && !replaced.has(renamed))
			pair(edited, renamed, new MoveLocalAndUpload(edited, renamed));
	}
	for (const edited of downloads) {
		const record = recordOf(edited.key);
		if (!record || localStats.has(edited.key)) continue;
		const renamed = only(
			uploads.filter(
				({ key, local }) =>
					!records.has(key) &&
					local.size > 0 &&
					local.uid === record.local &&
					isRename(edited.key, key),
			),
		);
		if (renamed && !replaced.has(renamed))
			pair(edited, renamed, new MoveRemoteAndDownload(edited, renamed));
	}
	return [...tasks.filter((task) => !replaced.has(task)), ...moves];
}
