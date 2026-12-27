// When both sides changed with no common base: identical content just records the tie,
// otherwise the newer side keeps the name and the older one is renamed alongside it.

import testDesk from '$/support/desk';
import { memoryFs } from '$/support/memory-fs';
import testKit from '$/support/test-kit';
import { expect, test } from 'bun:test';
import type { RecordStore } from '@/modules/storage';
import type { RecordStat } from '@/types';
import renameAndKeepBothResolver from '@/sync/conflict-resolve/rename-and-keep-both';

const { bytes, file, fs } = testKit;

function recordStore() {
	const values = new Map<string, RecordStat>();
	const store = {
		batch: (operations: Array<{ type: string; key: string; value?: RecordStat }>) => {
			for (const operation of operations)
				if (operation.value) values.set(operation.key, operation.value);
			return Promise.resolve([]);
		},
		set: (key: string, value: RecordStat) => Promise.resolve(void values.set(key, value)),
	};
	return { store: store as unknown as RecordStore, values };
}

test('identical content on both sides just records the tie, no rename', async () => {
	const local = fs({ control: { read: () => bytes('same content') } });
	const remote = fs({ control: { read: () => bytes('same content') } });
	const record = recordStore();

	await renameAndKeepBothResolver({
		desk: testDesk().desk,
		key: 'note.md',
		local: file('note.md', { mtime: 1, uid: 'local-1' }),
		localFs: local.fs,
		record: record.store,
		remote: file('note.md', { mtime: 2, uid: 'remote-1' }),
		remoteFs: remote.fs,
	});

	expect(local.calls.move).toHaveLength(0);
	expect(remote.calls.move).toHaveLength(0);
	expect(record.values.get('note.md')).toStrictEqual({
		isDir: false,
		local: 'local-1',
		remote: 'remote-1',
	});
});

test('a second copy never replaces the first, whichever side is newer', async () => {
	const keep = async (key: string, newer: 'local' | 'remote', taken: Array<string>) => {
		const local = memoryFs('local', { [key]: 'vault' });
		const remote = memoryFs('remote', { [key]: 'drive' });
		for (const name of taken) remote.put(name, 'an earlier copy');
		const record = recordStore();
		const stat = (side: typeof local, mtime: number) =>
			file(key, { mtime, uid: side.files.get(key)?.uid });
		await renameAndKeepBothResolver({
			desk: testDesk().desk,
			key,
			local: stat(local, newer === 'local' ? 2 : 1),
			localFs: local.fs,
			record: record.store,
			remote: stat(remote, newer === 'remote' ? 2 : 1),
			remoteFs: remote.fs,
		});
		for (const name of taken) expect(remote.text(name)).toBe('an earlier copy');
		const copy = [...local.files.keys()].find((name) => name !== key) ?? '';
		for (const side of [local, remote]) {
			expect(side.text(key)).toBe(newer === 'local' ? 'vault' : 'drive');
			expect(side.text(copy)).toBe(newer === 'local' ? 'drive' : 'vault');
		}
		expect([...record.values.keys()].toSorted()).toStrictEqual([copy, key].toSorted());
		return copy;
	};
	expect(await keep('note.md', 'remote', [])).toBe('note.conflict.md');
	expect(await keep('note.md', 'local', ['note.conflict.md', 'note.conflict-2.md'])).toBe(
		'note.conflict-3.md',
	);
	expect(await keep('a.b/note', 'remote', ['a.b/note.conflict'])).toBe('a.b/note.conflict-2');
});
