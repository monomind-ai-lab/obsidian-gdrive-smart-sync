import testKit from '$/support/test-kit';
import { beforeEach, expect, test } from 'bun:test';
import type { StoreAsync } from '@/shared/key-value-store';
import { openMemoryDB } from '@/shared/key-value-store';
import smartMergeBaseTextWrapper from '@/smart-merge/wrapper';

const { bytes, file, fs, stream } = testKit;
const db = openMemoryDB<{ baseText: string }>('smart-merge-wrapper-test');

function store(): StoreAsync<string> {
	return db.getStore('baseText') as never;
}

beforeEach(() => {
	db.clearStores();
});

test('write should persist mergeable base text', async () => {
	const remote = fs();
	const wrapper = smartMergeBaseTextWrapper(remote.fs, store);

	await wrapper.write(
		'folder/note.md',
		bytes('plain text'),
		file('folder/note.md', { size: 10 }),
	);
	await wrapper.write(
		'folder/long.markdown',
		bytes('markdown text'),
		file('folder/long.markdown', { size: 13 }),
	);

	expect(await store().get('folder/note.md')).toBe('plain text');
	expect(await store().get('folder/long.markdown')).toBe('markdown text');
});

test('move should move stored base text', async () => {
	const remote = fs();
	const wrapper = smartMergeBaseTextWrapper(remote.fs, store);
	await store().set('old.md', 'base text');

	await wrapper.move('old.md', 'new.md');

	expect(await store().get('old.md')).toBeUndefined();
	expect(await store().get('new.md')).toBe('base text');
});

test('delete should remove stored base text', async () => {
	const remote = fs();
	const wrapper = smartMergeBaseTextWrapper(remote.fs, store);
	await store().set('deleted.md', 'base text');

	await wrapper.delete('deleted.md');

	expect(await store().get('deleted.md')).toBeUndefined();
});

test('non mergeable write should not touch store', async () => {
	const remote = fs();
	const wrapper = smartMergeBaseTextWrapper(remote.fs, store);

	await wrapper.write('image.png', bytes('not markdown'), file('image.png', { size: 12 }));

	expect(await store().get('image.png')).toBeUndefined();
});

test('failed mutation should not update base text', async () => {
	const remote = fs({
		control: {
			write: () => {
				throw new Error('write failed');
			},
		},
	});
	const wrapper = smartMergeBaseTextWrapper(remote.fs, store);

	await expect(
		wrapper.write('failed.md', bytes('body'), file('failed.md', { size: 4 })),
	).rejects.toThrow('write failed');
	expect(await store().get('failed.md')).toBeUndefined();
});

test('a moved folder takes the texts of its notes along', async () => {
	const wrapper = smartMergeBaseTextWrapper(fs().fs, store);
	await store().set('old/a.md', 'a');
	await store().set('old/sub/b.md', 'b');
	await store().set('older.md', 'c');

	await wrapper.move('old/', 'new/');

	expect(await store().get('new/a.md')).toBe('a');
	expect(await store().get('new/sub/b.md')).toBe('b');
	expect(await store().get('old/a.md')).toBeUndefined();
	expect(await store().get('older.md')).toBe('c');
});

test('outside a sync there is no store, and files are written as usual', async () => {
	const remote = fs();
	const wrapper = smartMergeBaseTextWrapper(remote.fs, () => {});
	await wrapper.write('note.md', bytes('text'), file('note.md', { size: 4 }));
	await wrapper.move('note.md', 'new.md');
	await wrapper.delete('new.md');
	expect(remote.calls.write).toHaveLength(1);
	expect(remote.calls.move).toHaveLength(1);
});

test('a note too large to keep forgets the text of its older version', async () => {
	const wrapper = smartMergeBaseTextWrapper(fs().fs, store);
	await store().set('large.md', 'older');
	await store().set('other.md', 'other');
	const big = file('large.md', { size: 9_000_000 });
	expect(await wrapper.writeStream('large.md', stream(['new']), big)).toBe('stream-uid');
	expect(await store().get('large.md')).toBeUndefined();
	expect(await store().get('other.md')).toBe('other');
});
