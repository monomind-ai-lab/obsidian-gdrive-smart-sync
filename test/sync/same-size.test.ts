// The comparison before a first sync: files of equal size on both sides, with no record.

import testKit from '$/support/test-kit';
import { expect, test } from 'bun:test';
import type { Fs } from '@/fs';
import type { FileStat, RecordStatsMap, StatsMap } from '@/types';
import findSameSizeDifferences from '@/sync/same-size';

const { bytes, file, fileRecord, folder } = testKit;
const md5 = (text: string) => new Bun.CryptoHasher('md5').update(text).digest('hex');
const LARGE = 64 * 1024 ** 2;

function side(contents: Record<string, string>) {
	const reads: Array<string> = [];
	const read = (key: string) => {
		reads.push(key);
		if (contents[key] === undefined) throw new Error(`ENOENT: ${key}`);
		return bytes(contents[key]);
	};
	const fs = {
		read,
		readStream: (key: string) =>
			new ReadableStream({
				start(controller) {
					for (const byte of read(key)) controller.enqueue(Uint8Array.of(byte));
					controller.close();
				},
			}),
	} as unknown as Fs;
	const stats: StatsMap = new Map(
		Object.entries(contents).map(([key, text]) => [key, file(key, { size: text.length })]),
	);
	return { fs, reads, stats };
}

function compare(
	local: ReturnType<typeof side>,
	remote: ReturnType<typeof side>,
	{
		records = new Map(),
		cancelled = false,
	}: { records?: RecordStatsMap; cancelled?: boolean } = {},
) {
	return findSameSizeDifferences({
		isCancelled: () => cancelled,
		localFs: local.fs,
		localStats: local.stats,
		records,
		remoteFs: remote.fs,
		remoteStats: remote.stats,
	});
}

const setStat = (of: ReturnType<typeof side>, key: string, stat: Partial<FileStat>) =>
	void of.stats.set(key, { ...file(key), ...stat });

test('compares with the checksum of the remote, without downloading', async () => {
	const local = side({ 'a.md': 'one', 'b.md': 'two' });
	const remote = side({ 'a.md': 'one', 'b.md': 'TWO' });
	setStat(remote, 'a.md', { md5: md5('one'), size: 3 });
	setStat(remote, 'b.md', { md5: md5('TWO'), size: 3 });
	expect([...(await compare(local, remote))]).toStrictEqual(['b.md']);
	expect(remote.reads).toStrictEqual([]);
});

test('compares the content itself when the remote has no checksum', async () => {
	const local = side({ 'a.md': 'one', 'b.md': 'two' });
	const remote = side({ 'a.md': 'one', 'b.md': 'TWO' });
	expect([...(await compare(local, remote))]).toStrictEqual(['b.md']);
});

test('reads large files as a stream', async () => {
	const local = side({ 'a.bin': 'one', 'b.bin': 'two', 'c.bin': 'six' });
	const remote = side({ 'a.bin': 'one', 'b.bin': 'TWO', 'c.bin': 'six' });
	for (const key of ['a.bin', 'b.bin', 'c.bin']) {
		setStat(local, key, { size: LARGE });
		setStat(remote, key, { size: LARGE });
	}
	setStat(remote, 'c.bin', { md5: md5('six'), size: LARGE });
	expect([...(await compare(local, remote))]).toStrictEqual(['b.bin']);
});

test('reads nothing that size or a record already settles', async () => {
	const local = side({ 'empty.md': '', 'local.md': 'x', 'recorded.md': 'abc', 'size.md': 'abc' });
	const remote = side({ 'empty.md': '', 'recorded.md': 'xyz', 'size.md': 'abcd' });
	local.stats.set('folder/', folder('folder/'));
	remote.stats.set('folder/', folder('folder/'));
	const records = new Map([['recorded.md', fileRecord('l', 'r')]]);
	expect((await compare(local, remote, { records })).size).toBe(0);
	expect(local.reads).toStrictEqual([]);
});

test('a file that disappeared meanwhile counts as different, and cancelling stops', async () => {
	const local = side({ 'a.md': 'one' });
	const remote = side({});
	setStat(remote, 'a.md', { size: 3 });
	expect((await compare(local, remote)).size).toBe(1);
	expect((await compare(local, remote, { cancelled: true })).size).toBe(0);
});
