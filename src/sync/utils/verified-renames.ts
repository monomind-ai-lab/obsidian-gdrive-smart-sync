import type { Fs } from '@/fs';
import type { FileStat, RecordStatsMap, StatsMap } from '@/types';
import { checksum, sameContent } from '../same-size';

/** A file that is gone from the vault, with its remote version of the last sync. */
type Missing = { key: string; recorded: string; remote: FileStat };

/** Whether the file now at `newKey` in the vault is the one that was synced as `oldKey`. */
export type IsRename = (oldKey: string, newKey: string) => boolean;

/**
 * Finds the files renamed in the vault. Modification time and size only suggest a rename: files
 * unpacked or copied together can share both, and pairing the wrong ones would swap their texts
 * on the remote. So the contents have to match too.
 */
export default async function findVerifiedRenames({
	isCancelled,
	localFs,
	localStats,
	records,
	remoteFs,
	remoteStats,
}: {
	isCancelled: () => boolean;
	localFs: Fs;
	localStats: StatsMap;
	records: RecordStatsMap;
	remoteFs: Fs;
	remoteStats: StatsMap;
}): Promise<IsRename> {
	const renames = new Map<string, Set<string>>();
	const missing = new Map<string, Array<Missing>>();
	for (const [key, record] of records) {
		const remote = remoteStats.get(key);
		if (record.isDir || localStats.has(key) || !remote || remote.isDir) continue;
		const sharing = missing.get(record.local) ?? [];
		missing.set(record.local, [...sharing, { key, recorded: record.remote, remote }]);
	}
	const isSame = (local: FileStat, { key, recorded, remote }: Missing, isOnly: boolean) => {
		// Nothing to mix up.
		if (local.size === 0) return Promise.resolve(true);
		if (remote.uid === recorded)
			return sameContent(
				{ fs: localFs, stat: local },
				{ fs: remoteFs, stat: { ...remote, key } },
			);
		// Edited on the remote since: what it was before is only known by its checksum.
		if (remote.md5) return checksum(localFs, local.key, local).then((md5) => md5 === recorded);
		return Promise.resolve(isOnly);
	};
	for (const local of missing.size ? localStats.values() : []) {
		if (local.isDir) continue;
		const candidates = missing.get(local.uid) ?? [];
		for (const candidate of candidates) {
			if (isCancelled()) break;
			if (!(await isSame(local, candidate, candidates.length === 1))) continue;
			const found = renames.get(candidate.key) ?? new Set();
			renames.set(candidate.key, found.add(local.key));
		}
	}
	return (oldKey, newKey) => renames.get(oldKey)?.has(newKey) ?? false;
}
