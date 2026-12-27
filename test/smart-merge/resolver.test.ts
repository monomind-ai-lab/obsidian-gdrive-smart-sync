// What Smart merge does with a file that changed on both sides: combine, ask, or leave it.

import testDesk from '$/support/desk';
import testKit from '$/support/test-kit';
import { beforeEach, expect, test } from 'bun:test';
import type { RecordStore } from '@/modules/storage';
import type { DatabaseAsync } from '@/shared/key-value-store';
import type { SmartMergeDatabase } from '@/smart-merge/index';
import type { ConflictAnswer, ConflictChoice } from '@/sync/conflict-desk';
import type { RecordStat } from '@/types';
import { uint8ArrayToText } from '@/shared/binary';
import { openMemoryDB } from '@/shared/key-value-store';
import smartMergeResolver from '@/smart-merge/resolver';

const { bytes, file, fs, stream } = testKit;
const memoryDB: DatabaseAsync<{ record: RecordStat }> = openMemoryDB(
	'smart-merge-resolver-test',
) as never;
const db: SmartMergeDatabase = memoryDB;

beforeEach(() => void memoryDB.clearStores());

type Setup = {
	key?: string;
	here?: string;
	there?: string;
	base?: string;
	choice?: ConflictChoice;
	/** What each side looks like when it is checked again after the choice. */
	now?: { here?: string; there?: string };
	size?: number;
	/** The side whose write fails. */
	failing?: 'here' | 'there';
};

async function resolve({
	base,
	choice,
	failing,
	here = '',
	key = 'note.md',
	now = {},
	size,
	there = '',
}: Setup) {
	const record: RecordStore = memoryDB.getStore('record');
	const stats = {
		here: file(key, { mtime: 10, size, uid: 'here-1' }),
		there: file(key, { mtime: 3, size, uid: 'there-1' }),
	};
	const side = (name: 'here' | 'there', text: string) =>
		fs({
			control: {
				read: () => bytes(text),
				readStream: () => stream([text]),
				stat: () => {
					if (now[name] === 'gone') throw new Error('Not found');
					return { ...stats[name], uid: now[name] ?? stats[name].uid };
				},
			},
		});
	const local = side('here', here);
	const remote = side('there', there);
	// As with the real sides, a write first notes its text as the common one.
	const fail = async () => {
		await db.getStore('base-text-ns').set(key, 'half done');
		throw new Error(`Drive got ${remote.calls.write.length} write(s)`);
	};
	if (failing === 'here') local.control.write = fail;
	if (failing === 'there') remote.control.write = fail;
	if (base !== undefined) await db.getStore('base-text-ns').set(key, base);
	const answer = choice && (() => ({ choice, forAll: false }) satisfies ConflictAnswer);
	const { asked, desk } = testDesk({ answer });
	await smartMergeResolver(
		db,
		() => 'ns',
	)({
		desk,
		key,
		local: stats.here,
		localFs: local.fs,
		record,
		remote: stats.there,
		remoteFs: remote.fs,
	});
	const written = ({ calls }: typeof local) =>
		calls.write.map(([path, data]) => [path, uint8ArrayToText(data)]);
	return {
		asked,
		held: desk.isHeld(key),
		local,
		record: await record.get(key),
		remote,
		written: { here: written(local), there: written(remote) },
	};
}

const clash = { base: 'one two three', here: 'one 2 three', there: 'one II three' };

test('edits of different parts are combined on both sides, and nobody is asked', async () => {
	const { asked, record, written } = await resolve({
		base: 'line1\nline2\nline3',
		choice: 'here',
		here: 'line1-local\nline2\nline3',
		there: 'line1\nline2\nline3-remote',
	});
	expect(asked).toStrictEqual([]);
	const both = [['note.md', 'line1-local\nline2\nline3-remote']];
	expect(written).toStrictEqual({ here: both, there: both });
	expect(record).toStrictEqual({ isDir: false, local: 'write-uid', remote: 'write-uid' });
});

test('a side that already has the combined text is not written again', async () => {
	const { record, written } = await resolve({ base: 'a', here: 'a', there: 'a b' });
	expect(written).toStrictEqual({ here: [['note.md', 'a b']], there: [] });
	expect(record).toStrictEqual({ isDir: false, local: 'write-uid', remote: 'there-1' });
});

test('two equal files are only recorded', async () => {
	const { record, written } = await resolve({ here: 'same', key: 'a.png', there: 'same' });
	expect(written).toStrictEqual({ here: [], there: [] });
	expect(record).toStrictEqual({ isDir: false, local: 'here-1', remote: 'there-1' });
});

test('edits that clash wait for the user, and nothing changes', async () => {
	const { held, local, record, remote, written } = await resolve(clash);
	expect(held).toBe(true);
	expect(written).toStrictEqual({ here: [], there: [] });
	expect([...local.calls.move, ...remote.calls.move]).toStrictEqual([]);
	expect(record).toBeUndefined();
});

test('a chosen version keeps the edits of the other that do not clash', async () => {
	const texts = {
		base: 'one two three\n\nend',
		here: 'one 2 three\n\nend',
		there: 'one II three\n\nthe end',
	};
	const mine = await resolve({ ...texts, choice: 'here' });
	expect(mine.asked[0]).toMatchObject({
		here: { mtime: 10 },
		key: 'note.md',
		merged: true,
		there: { mtime: 3 },
	});
	const result = [['note.md', 'one 2 three\n\nthe end']];
	expect(mine.written).toStrictEqual({ here: result, there: result });

	const theirs = await resolve({ ...texts, choice: 'there' });
	// What Drive has already is that version.
	expect(theirs.written).toStrictEqual({ here: [['note.md', texts.there]], there: [] });
});

test('without a common version, the chosen one replaces the other', async () => {
	const texts = { here: 'vault', there: 'drive' };
	const mine = await resolve({ ...texts, choice: 'here' });
	expect(mine.asked[0].merged).toBe(false);
	expect(mine.written).toStrictEqual({ here: [], there: [['note.md', 'vault']] });
	const theirs = await resolve({ ...texts, choice: 'there' });
	expect(theirs.written).toStrictEqual({ here: [['note.md', 'drive']], there: [] });
});

test('keep both saves the other version next to the note', async () => {
	const { remote, written } = await resolve({ choice: 'both', here: 'vault', there: 'drive' });
	expect(remote.calls.move).toStrictEqual([['note.md', 'note.conflict.md']]);
	expect(written).toStrictEqual({
		here: [['note.conflict.md', 'drive']],
		there: [['note.md', 'vault']],
	});
});

test('a choice does not apply to a file that changed or went meanwhile', async () => {
	for (const now of [{ here: 'here-2' }, { there: 'there-2' }, { here: 'gone' }]) {
		const { held, written } = await resolve({ ...clash, choice: 'here', now });
		expect(held).toBe(true);
		expect(written).toStrictEqual({ here: [], there: [] });
	}
});

test('a file too large to show is asked about without its contents, and streamed', async () => {
	const { asked, local, remote } = await resolve({
		choice: 'there',
		here: 'here',
		key: 'large.md',
		size: 6 * 1024 ** 2,
		there: 'there',
	});
	expect(asked[0].here.data).toBeUndefined();
	expect(asked[0].there.data).toBeUndefined();
	expect(local.calls.writeStream.map(([key]) => key)).toStrictEqual(['large.md']);
	expect(remote.calls.write).toStrictEqual([]);
});

test('a large file that is the same on both sides is no question', async () => {
	const { asked, local, remote } = await resolve({
		here: 'same',
		key: 'large.bin',
		size: 6 * 1024 ** 2,
		there: 'same',
	});
	expect(asked).toStrictEqual([]);
	expect(local.calls.writeStream).toStrictEqual([]);
	expect(remote.calls.writeStream).toStrictEqual([]);
	expect(await memoryDB.getStore('record').get('large.bin')).toBeDefined();
});

test('a merge that reaches only one side leaves the common version as it was', async () => {
	const base = 'line1\nline2\nline3';
	const texts = {
		base,
		here: 'line1-local\nline2\nline3',
		there: 'line1\nline2\nline3-remote',
	};
	const store = db.getStore('base-text-ns');
	const attempt = (failing: 'here' | 'there') =>
		resolve({ ...texts, failing }).then(
			() => 'done',
			(error: unknown) => (error as Error).message,
		);
	// The vault goes first, so when it refuses Drive keeps its version too.
	expect(await attempt('here')).toBe('Drive got 0 write(s)');
	expect(await attempt('there')).toBe('Drive got 1 write(s)');
	expect(await store.get('note.md')).toBe(base);
	expect(await memoryDB.getStore('record').get('note.md')).toBeUndefined();
});
