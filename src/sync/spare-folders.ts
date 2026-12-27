import type { StatsMap } from '@/types';
import { basename, isFolder, isSub } from '@/shared/path';
import type { BaseTask } from './index';
import MoveLocal from './tasks/move-local';
import MoveRemote from './tasks/move-remote';
import RemoveLocal from './tasks/remove-local';
import RemoveRemote from './tasks/remove-remote';

/** What an operating system leaves in folders by itself. */
const LITTER = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Leaves out the deletion of folders that have something in them which this sync does not delete
 * itself: a file the filters or the size limit leave out, which the other side never had, or
 * another version of a deleted note. A folder would take all of that along. The sets have every
 * item on a side, also what is left out. Without one, all folders on that side stay for now.
 */
export default function spareFolders(
	tasks: ReadonlyArray<BaseTask>,
	{
		onLocal,
		onRemote,
		remoteStats,
	}: { onLocal: ReadonlySet<string>; onRemote?: ReadonlySet<string>; remoteStats: StatsMap },
): Array<BaseTask> {
	const spared = new Set<BaseTask>();
	const hasOther = (key: string) => {
		const stat = remoteStats.get(key);
		return stat?.isDir === false && Boolean(stat.twins?.some(({ uid }) => uid !== stat.uid));
	};
	for (const { all, Move, Remove, isKept } of [
		{ Move: MoveLocal, Remove: RemoveLocal, all: onLocal, isKept: () => false },
		{ Move: MoveRemote, Remove: RemoveRemote, all: onRemote, isKept: hasOther },
	]) {
		const removals = tasks.filter((task) => task instanceof Remove);
		const folders = removals.filter(({ key }) => isFolder(key));
		if (!folders.length) continue;
		const moved = tasks.flatMap((task) => (task instanceof Move ? [task.options.oldKey] : []));
		const going = new Set(moved);
		for (const { key } of removals) if (!isFolder(key) && !isKept(key)) going.add(key);
		for (const { key } of folders) going.add(key);
		// A folder that is not looked into may have anything in it.
		const staying = [...(all ?? [])].filter(
			(key) =>
				!going.has(key) &&
				!LITTER.has(basename(key)) &&
				!moved.some((folder) => isFolder(folder) && isSub(folder, key)),
		);
		for (const folder of folders)
			if (!all || staying.some((key) => isSub(folder.key, key))) spared.add(folder);
	}
	return tasks.filter((task) => !spared.has(task));
}
