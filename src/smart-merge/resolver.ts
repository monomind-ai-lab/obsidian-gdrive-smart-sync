import type { Fs } from '@/fs/interface';
import type { StoreAsync } from '@/shared/key-value-store';
import type { ConflictResolver, ConflictResolverPayload } from '@/sync';
import type { Binary, FileStat } from '@/types';
import { textToUint8Array, uint8ArrayEquals, uint8ArrayToText } from '@/shared/binary';
import { conflictVersion } from '@/sync/conflict-desk';
import keepLocalResolver from '@/sync/conflict-resolve/keep-local';
import keepRemoteResolver from '@/sync/conflict-resolve/keep-remote';
import renameAndKeepBothResolver from '@/sync/conflict-resolve/rename-and-keep-both';
import { readWithSize } from '@/utils/pipe';
import type { SmartMergeDatabase } from './index';
import combine from './combine';
import { hasBaseText } from './utils/is-mergeable-path';

/** A file's bytes; undefined for one so large that it is only ever streamed. */
async function readWhole(fs: Fs, key: string, stat: FileStat): Promise<Binary | undefined> {
	const value = await readWithSize(fs, key, stat);
	if (!(value instanceof ReadableStream)) return value;
	await value.cancel();
}

async function writeText(
	{ key, local, localFs, record, remote, remoteFs }: ConflictResolverPayload,
	text: string,
	now: { here: string; there: string },
) {
	const data = textToUint8Array(text);
	const stat: FileStat = {
		isDir: false,
		key,
		mtime: 0,
		size: data.byteLength,
		uid: crypto.randomUUID(),
	};
	const [localUid, remoteUid] = await Promise.all([
		text === now.here ? local.uid : localFs.write(key, data, stat),
		text === now.there ? remote.uid : remoteFs.write(key, data, stat),
	]);
	await record.set(key, { isDir: false, local: localUid, remote: remoteUid });
}

/** The screen can stay open for long: whether both files are still the ones it showed. */
async function isCurrent({ key, local, localFs, remote, remoteFs }: ConflictResolverPayload) {
	try {
		const [here, there] = await Promise.all([localFs.stat(key), remoteFs.stat(key)]);
		return !here.isDir && !there.isDir && here.uid === local.uid && there.uid === remote.uid;
	} catch {
		return false;
	}
}

/**
 * Combines both edits when they do not clash. Where they do, the user chooses, and until then
 * the file stays as it is on both sides.
 */
export default function smartMergeResolver(
	db: SmartMergeDatabase,
	getNamespace: (localFs?: Fs, remoteFs?: Fs) => string,
): ConflictResolver {
	return async (payload) => {
		const { desk, key, local, localFs, record, remote, remoteFs } = payload;
		const version = conflictVersion(local.uid, remote.uid);
		const store: StoreAsync<string> = db.getStore(
			`base-text-${getNamespace(localFs, remoteFs)}`,
		);
		const [here, there] = await Promise.all([
			readWhole(localFs, key, local),
			readWhole(remoteFs, key, remote),
		]);
		if (here && there && uint8ArrayEquals(here, there)) {
			await record.set(key, { isDir: false, local: local.uid, remote: remote.uid });
			return;
		}

		const now =
			here && there && hasBaseText(key)
				? { here: uint8ArrayToText(here), there: uint8ArrayToText(there) }
				: undefined;
		const combined =
			now && combine(key, { a: now.here, b: now.there, o: await store.get(key) });
		if (now && combined && 'text' in combined) return writeText(payload, combined.text, now);

		const merged = combined?.merged ? combined : undefined;
		const choice = await desk.choose(
			{
				here: {
					data: merged ? textToUint8Array(merged.a) : here,
					mtime: local.mtime,
					size: local.size,
				},
				key,
				merged: Boolean(merged),
				there: {
					data: merged ? textToUint8Array(merged.b) : there,
					mtime: remote.mtime,
					size: remote.size,
				},
			},
			version,
		);
		if (choice === 'later') return;
		// Edited meanwhile: the choice was about another version, so the file waits again.
		if (!(await isCurrent(payload))) return desk.hold(key, version);
		if (choice === 'both') return renameAndKeepBothResolver(payload);
		if (merged && now) return writeText(payload, choice === 'here' ? merged.a : merged.b, now);
		return choice === 'here' ? keepLocalResolver(payload) : keepRemoteResolver(payload);
	};
}
