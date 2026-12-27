import type { Fs } from '@/fs/interface';
import { uint8ArrayEquals } from '@/shared/binary';
import { readWithSize, writeWithValue } from '@/utils/pipe';
import type { ConflictResolverPayload } from '../tasks/interface';

export default async function renameAndKeepBothResolver({
	local,
	record,
	remote,
	localFs,
	remoteFs,
	key,
}: ConflictResolverPayload) {
	const [localValue, remoteValue] = await Promise.all([
		readWithSize(localFs, key, local),
		readWithSize(remoteFs, key, remote),
	]);
	if (!localValue || !remoteValue) return;

	if (
		localValue instanceof Uint8Array &&
		remoteValue instanceof Uint8Array &&
		uint8ArrayEquals(localValue, remoteValue)
	) {
		await record.set(key, { isDir: false, local: local.uid, remote: remote.uid });
		return;
	}

	const conflictKey = await freeName(key, [localFs, remoteFs]);
	if (local.mtime > remote.mtime) {
		await remoteFs.move(key, conflictKey);
		const [remoteCanonicalUid, localConflictUid] = await Promise.all([
			writeWithValue(remoteFs, key, localValue, local),
			writeWithValue(localFs, conflictKey, remoteValue, remote),
		]);
		await record.batch([
			{
				key,
				type: 'set',
				value: { isDir: false, local: local.uid, remote: remoteCanonicalUid },
			},
			{
				key: conflictKey,
				type: 'set',
				value: { isDir: false, local: localConflictUid, remote: remote.uid },
			},
		]);
	} else {
		await localFs.move(key, conflictKey);
		const [localCanonicalUid, remoteConflictUid] = await Promise.all([
			writeWithValue(localFs, key, remoteValue, remote),
			writeWithValue(remoteFs, conflictKey, localValue, local),
		]);
		await record.batch([
			{
				key,
				type: 'set',
				value: { isDir: false, local: localCanonicalUid, remote: remote.uid },
			},
			{
				key: conflictKey,
				type: 'set',
				value: { isDir: false, local: local.uid, remote: remoteConflictUid },
			},
		]);
	}
}

/** The first name next to the file that neither side uses, so no earlier copy is replaced. */
async function freeName(key: string, sides: Array<Fs>) {
	const dot = key.lastIndexOf('.');
	const end = dot > key.lastIndexOf('/') + 1 ? dot : key.length;
	const nameAt = (count: number) =>
		`${key.slice(0, end)}.conflict${count > 1 ? `-${count}` : ''}${key.slice(end)}`;
	let count = 1;
	const isTaken = async () => {
		const found = await Promise.all(sides.map(async (side) => side.exists(nameAt(count))));
		return found.includes(true);
	};
	// oxlint-disable-next-line no-await-in-loop : usually the first name is free.
	while (await isTaken()) count += 1;
	return nameAt(count);
}
