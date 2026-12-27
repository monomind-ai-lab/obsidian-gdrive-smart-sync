import type { Fs } from '@/fs';
import type { FileStat, RecordStatsMap, StatsMap } from '@/types';
import { uint8ArrayEquals } from '@/shared/binary';
import Md5 from '@/shared/md5';
import { readWithSize } from '@/utils/pipe';

/**
 * Files on both sides that no earlier sync recorded and that have the same size but not the
 * same content. Size alone would call them identical, and one of the two versions would
 * then be overwritten by the next edit of the other. The remote's checksum spares
 * downloading its copy.
 */
export default async function findSameSizeDifferences({
	localFs,
	remoteFs,
	localStats,
	remoteStats,
	records,
	isCancelled,
}: {
	localFs: Fs;
	remoteFs: Fs;
	localStats: StatsMap;
	remoteStats: StatsMap;
	records: RecordStatsMap;
	isCancelled: () => boolean;
}) {
	const different = new Set<string>();
	for (const [key, local] of localStats) {
		const remote = remoteStats.get(key);
		if (records.has(key) || !remote || remote.isDir || local.isDir) continue;
		if (local.size !== remote.size || local.size === 0) continue;
		if (isCancelled()) break;
		if (!(await sameContent({ fs: localFs, stat: local }, { fs: remoteFs, stat: remote })))
			different.add(key);
	}
	return different;
}

type Content = Awaited<ReturnType<typeof readWithSize>>;

type StoredFile = { fs: Fs; stat: FileStat };

/** Whether two files hold the same. The remote's checksum spares downloading its copy. */
export async function sameContent(local: StoredFile, remote: StoredFile) {
	const { md5 } = remote.stat;
	if (md5) return (await checksum(local.fs, local.stat.key, local.stat)) === md5;
	return sameBytes(
		await readWithSize(local.fs, local.stat.key, local.stat),
		await readWithSize(remote.fs, remote.stat.key, remote.stat),
	);
}

export async function checksum(fs: Fs, key: string, stat: FileStat) {
	const content = await readWithSize(fs, key, stat);
	return content && digest(content);
}

async function sameBytes(local: Content, remote: Content) {
	if (!local || !remote) return false;
	if (local instanceof Uint8Array && remote instanceof Uint8Array)
		return uint8ArrayEquals(local, remote);
	return (await digest(local)) === (await digest(remote));
}

async function digest(content: NonNullable<Content>) {
	const md5 = new Md5();
	if (content instanceof Uint8Array) return md5.update(content).digest();
	const reader = content.getReader();
	for (let read = await reader.read(); !read.done; read = await reader.read())
		md5.update(read.value);
	return md5.digest();
}
