// Making a file again that was added to a folder while this device deleted it.

import { memoryFs } from '$/support/memory-fs';
import { expect, test } from 'bun:test';
import type { Looked } from '@/gdrive/known-files';
import { DELETED_BY_SYNC } from '@/gdrive/known-files';
import makeAgain from '@/gdrive/make-again';

const file = {
	id: 'file-1',
	md5Checksum: 'sum-1',
	mimeType: 'text/markdown',
	modifiedTime: '2026-01-01T00:00:00.000Z',
	name: 'b.md',
	size: '4',
	trashed: true,
};

async function run({ now = file, isThere = false }: { now?: Looked; isThere?: boolean } = {}) {
	const drive = memoryFs('drive');
	if (isThere) drive.put('Plan/deep/b.md', 'other');
	drive.fs.writeStream = async (key, value, stat) =>
		drive.fs.write(key, new Uint8Array(await new Response(value).arrayBuffer()), stat);
	const marked: Array<string> = [];
	const opened: Array<string> = [];
	const text = new TextEncoder().encode('text');
	await makeAgain(
		drive.fs,
		{ file, key: 'Plan/deep/b.md' },
		{
			known: { look: () => Promise.resolve(now) } as never,
			log: () => {},
			mark: ({ id }) => Promise.resolve(void marked.push(id)),
			open: () => ({
				read: () => {
					opened.push('whole');
					return Promise.resolve(text);
				},
				stream: () => {
					opened.push('in parts');
					return new ReadableStream({
						start: (controller) => {
							controller.enqueue(text);
							controller.close();
						},
					});
				},
			}),
		},
	);
	return { marked, opened, text: drive.text('Plan/deep/b.md') };
}

test('a file is made again with its folders, and dealt with after that', async () => {
	expect(await run()).toStrictEqual({ marked: ['file-1'], opened: ['whole'], text: 'text' });
});

test('a large file is copied in parts', async () => {
	expect(await run({ now: { ...file, size: String(20 * 1024 ** 2) } })).toStrictEqual({
		marked: ['file-1'],
		opened: ['in parts'],
		text: 'text',
	});
});

test('nothing is made when somebody dealt with it, or the name is taken', async () => {
	const nothing = { marked: [], opened: [] };
	const properties = { [DELETED_BY_SYNC]: 'sum-1' };
	expect(await run({ now: { ...file, properties } })).toMatchObject(nothing);
	expect(await run({ now: { ...file, explicitlyTrashed: true } })).toMatchObject(nothing);
	expect(await run({ isThere: true })).toStrictEqual({ ...nothing, text: 'other' });
	// The mark is about an earlier text.
	const stale = { [DELETED_BY_SYNC]: 'sum-0' };
	expect((await run({ now: { ...file, properties: stale } })).marked).toStrictEqual(['file-1']);
});
