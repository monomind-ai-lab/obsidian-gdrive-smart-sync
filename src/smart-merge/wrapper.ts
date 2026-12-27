import type { Fs } from '@/fs/interface';
import type { StoreAsync } from '@/shared/key-value-store';
import type { Binary, FileStat } from '@/types';
import { uint8ArrayToText } from '@/shared/binary';
import moveValue from '@/utils/move-value';
import { hasBaseText } from './utils/is-mergeable-path';

/**
 * Keeps the text of every synced note, to merge later edits against. Goes around both sides:
 * an upload writes to the remote only and a download to the vault only. There is a store while
 * a sync runs.
 */
export default function smartMergeBaseTextWrapper(
	original: Fs,
	getStore: () => StoreAsync<string> | undefined,
): Fs {
	const write = original.write.bind(original);
	const writeStream = original.writeStream.bind(original);
	const move = original.move.bind(original);
	const remove = original.delete.bind(original);
	const list = original.list.bind(original);

	original.write = async (key: string, value: Binary, stat: FileStat) => {
		const uid = await write(key, value, stat);
		if (hasBaseText(key)) await getStore()?.set(key, uint8ArrayToText(value));
		return uid;
	};

	// Too large to keep; the text of an older version would merge wrongly.
	original.writeStream = async (key, value, stat) => {
		const uid = await writeStream(key, value, stat);
		if (hasBaseText(key)) await getStore()?.delete(key);
		return uid;
	};

	original.move = async (oldKey: string, newKey: string) => {
		await move(oldKey, newKey);
		const store = getStore();
		if (!store || oldKey === newKey) return;
		// A folder takes the notes in it along.
		const keys = oldKey.endsWith('/')
			? (await store.keys()).filter((key) => key.startsWith(oldKey))
			: [oldKey];
		await Promise.all(
			keys.map((key) =>
				moveValue({ newKey: newKey + key.slice(oldKey.length), oldKey: key, store }),
			),
		);
	};

	original.delete = async (key: string) => {
		await remove(key);
		await getStore()?.delete(key);
	};

	// What was synced with a file that gives way to its twin is no version the two have in common.
	original.list = async (key, reporter) => {
		const stats = await list(key, reporter);
		for (const stat of stats)
			if (!stat.isDir && stat.twins)
				stat.twins = stat.twins.map(({ discard, uid }) => ({
					discard: (onClaimed) =>
						discard(
							onClaimed &&
								(async () => {
									await getStore()?.delete(stat.key);
									await onClaimed();
								}),
						),
					uid,
				}));
		return stats;
	};

	return original;
}
