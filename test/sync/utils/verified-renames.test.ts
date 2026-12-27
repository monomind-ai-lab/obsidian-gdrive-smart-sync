// Which files were renamed in the vault, when time and size alone cannot tell.

import testKit from '$/support/test-kit';
import { expect, test } from 'bun:test';
import type { Fs } from '@/fs';
import type { FileStat, StatsMap } from '@/types';
import findVerifiedRenames from '@/sync/utils/verified-renames';

const { bytes, file, fileRecord } = testKit;
const md5 = (text: string) => new Bun.CryptoHasher('md5').update(text).digest('hex');

type Files = Record<string, { text: string; md5?: string; uid: string }>;

function side(files: Files) {
	const reads: Array<string> = [];
	const fs = {
		read: (key: string) => {
			reads.push(key);
			return bytes(files[key].text);
		},
	} as unknown as Fs;
	const stats: StatsMap = new Map(
		Object.entries(files).map(([key, { md5: sum, text, uid }]) => {
			const stat: FileStat = { ...file(key), size: text.length, uid };
			return [key, sum ? { ...stat, md5: sum } : stat];
		}),
	);
	return { fs, reads, stats };
}

const onDrive = (text: string) => ({ md5: md5(text), text, uid: md5(text) });

const find = async (
	local: Files,
	remote: Files,
	before: Record<string, string>,
	cancel = false,
) => {
	const [here, there] = [side(local), side(remote)];
	const isRename = await findVerifiedRenames({
		isCancelled: () => cancel,
		localFs: here.fs,
		localStats: here.stats,
		records: new Map(
			Object.entries(before).map(([key, uid]) => [key, fileRecord('look-alike', uid)]),
		),
		remoteFs: there.fs,
		remoteStats: there.stats,
	});
	const pairs = Object.keys(before).flatMap((old) =>
		Object.keys(local)
			.filter((key) => isRename(old, key))
			.map((key) => `${old} ${key}`),
	);
	return { pairs, reads: [...here.reads, ...there.reads] };
};
const alike = (text: string) => ({ text, uid: 'look-alike' });

test('the checksum tells look-alike files apart, without downloading', async () => {
	const { pairs, reads } = await find(
		{ 'a.md': alike('two'), 'b.md': alike('one'), 'other.md': { text: 'six', uid: 'other' } },
		{ 'one.md': onDrive('one'), 'two.md': onDrive('two') },
		{ 'one.md': md5('one'), 'two.md': md5('two') },
	);
	expect(pairs).toStrictEqual(['one.md b.md', 'two.md a.md']);
	expect(new Set(reads)).toStrictEqual(new Set(['a.md', 'b.md']));
});

test('a file edited on the remote is known by its checksum of the last sync', async () => {
	const { pairs } = await find(
		{ 'a.md': alike('two'), 'b.md': alike('one') },
		{ 'one.md': onDrive('one, edited') },
		{ 'one.md': md5('one') },
	);
	expect(pairs).toStrictEqual(['one.md b.md']);
});

test('without checksums the contents are read, and an edited file needs a single match', async () => {
	const remote = { 'one.md': { text: 'one', uid: '1' }, 'two.md': { text: 'two', uid: '2' } };
	const local = { 'a.md': alike('two'), 'b.md': alike('one') };
	const same = await find(local, remote, { 'one.md': '1', 'two.md': '2' });
	expect(same.pairs).toStrictEqual(['one.md b.md', 'two.md a.md']);
	const edited = await find(local, remote, { 'one.md': 'before', 'two.md': 'before' });
	expect(edited.pairs).toStrictEqual([]);
	const single = await find({ 'b.md': alike('one') }, remote, { 'one.md': 'before' });
	expect(single.pairs).toStrictEqual(['one.md b.md']);
});

test('empty files need no comparison, and a cancelled sync reads nothing', async () => {
	const remote = { 'one.md': onDrive('') };
	const empty = await find({ 'a.md': alike('') }, remote, { 'one.md': md5('') });
	expect(empty).toStrictEqual({ pairs: ['one.md a.md'], reads: [] });
	const cancelled = await find({ 'a.md': alike('') }, remote, { 'one.md': md5('') }, true);
	expect(cancelled.pairs).toStrictEqual([]);
});
