// Drive's list of changes runs behind. These syncs follow each other faster than it catches up.

import testKit from '$/support/test-kit';
import { expect, test } from 'bun:test';
import type { DriveFile } from '@/gdrive/api';
import type { GdriveDB } from '@/gdrive/fs';
import type { OwnChange } from '@/gdrive/own-changes';
import type { RequestParam } from '@/modules/registrar';
import type { Binary, MaybePromise } from '@/types';
import { FOLDER_MIME } from '@/gdrive/api';
import GdriveFs from '@/gdrive/fs';
import { openMemoryDB } from '@/shared/key-value-store';

const { bytes, file, request } = testKit;

type Entry = DriveFile & { trashed?: boolean };

/** A Drive in memory whose changes, and listings if asked, only show up after `catchUp`. */
function laggingDrive(remoteScan: 'changes' | 'full' = 'changes', useTrash = true) {
	const now = new Map<string, Entry>();
	let listed = new Map<string, Entry>();
	const feed: Array<{ fileId: string; removed?: boolean; file?: Entry }> = [];
	const late: typeof feed = [];
	let count = 0;
	let listingLags = false;
	const answer = (value: unknown) => ({
		bytes: () => bytes(''),
		headers: {},
		// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
		json: <T extends object>() => value as T,
		status: 200,
		text: () => '',
	});
	const change = (id: string, patch: Partial<Entry>) => {
		const entry = { ...now.get(id), ...patch, id, version: String(++count) } as Entry;
		now.set(id, entry);
		late.push({ file: { ...entry }, fileId: id });
		return entry;
	};
	const catchUp = (changes = late.length) => {
		feed.push(...late.splice(0, changes));
		listed = new Map(now);
	};
	const body = ({ body: sent }: RequestParam) =>
		JSON.parse(
			/\{.*?\}/u.exec(new TextDecoder().decode(sent as Binary))?.[0] ?? '{}',
		) as Partial<Entry>;
	const handle = (url: string, params: RequestParam): MaybePromise<object> => {
		const { pathname, searchParams } = new URL(url);
		if (pathname.endsWith('/startPageToken'))
			return answer({ startPageToken: String(feed.length) });
		if (pathname.endsWith('/changes'))
			return answer({
				changes: feed.slice(Number(searchParams.get('pageToken'))),
				newStartPageToken: String(feed.length),
			});
		const id = /files\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
		if (params.method === 'GET') {
			const entries = [...(listingLags ? listed : now).values()];
			const query = searchParams.get('q') ?? '';
			return answer({
				files: entries.filter(
					({ parents, trashed }) => !trashed && query.includes(`'${parents?.[0]}'`),
				),
			});
		}
		if (params.method === 'DELETE' && id) {
			now.delete(id);
			late.push({ fileId: id, removed: true });
			return answer({});
		}
		const parents = searchParams.get('addParents');
		return answer(
			change(id ?? `id-${count}`, {
				...body(params),
				...(parents && { parents: [parents] }),
				...(url.includes('uploadType') && { md5Checksum: `sum-${count}` }),
			}),
		);
	};
	const saved = new Map<string, unknown>();
	const harness = request(handle);
	const db: GdriveDB = openMemoryDB<
		{ gdriveIds: string; gdriveOwnChanges: OwnChange },
		{ gdriveIdsMarker?: string }
	>(`own-changes-${crypto.randomUUID()}`);
	const fs = new GdriveFs(harness.request, { remoteScan, useTrash, userId: 'user-1' }, db, {
		persistentDB: {
			// oxlint-disable-next-line unicorn/no-useless-undefined : needs the SnapshotDB return type
			getMeta: () => Promise.resolve<string | undefined>(undefined),
			getStore: () =>
				({
					get: (key: string) => Promise.resolve(saved.get(key)),
					set: (key: string, value: unknown) =>
						Promise.resolve(void saved.set(key, structuredClone(value))),
				}) as never,
			setMeta: () => Promise.resolve(),
		},
	});
	return {
		catchUp,
		change,
		fs,
		idOf: (name: string) => [...now.values()].find((entry) => entry.name === name)?.id ?? '',
		lagListing: () => void (listingLags = true),
		/** Every path with its contents' checksum, as the next sync would see them. */
		seen: async () =>
			Object.fromEntries(
				(await fs.list('/', () => 'advance')).map((stat) => [
					stat.key,
					stat.isDir ? 'folder' : stat.uid,
				]),
			),
		write: (key: string) => fs.write(key, bytes('text'), file(key, { size: 4 })),
	};
}

test('an upload is known to the next sync before Drive lists it as a change', async () => {
	const drive = laggingDrive();
	expect(await drive.seen()).toStrictEqual({});
	const first = await drive.write('a.md');
	expect(await drive.seen()).toStrictEqual({ 'a.md': first });
	const second = await drive.write('a.md');
	const third = await drive.write('a.md');
	expect(third).not.toBe(second);
	expect(await drive.seen()).toStrictEqual({ 'a.md': third });
	// The first two versions arrive late, and are older than what is known.
	drive.catchUp(2);
	expect(await drive.seen()).toStrictEqual({ 'a.md': third });
	drive.catchUp();
	expect(await drive.seen()).toStrictEqual({ 'a.md': third });
});

test('a change made elsewhere after an upload still comes in', async () => {
	const drive = laggingDrive();
	await drive.seen();
	await drive.write('a.md');
	drive.change(drive.idOf('a.md'), { md5Checksum: 'from-the-phone' });
	drive.catchUp();
	expect(await drive.seen()).toStrictEqual({ 'a.md': 'from-the-phone' });
	drive.change(drive.idOf('a.md'), { trashed: true });
	drive.catchUp();
	expect(await drive.seen()).toStrictEqual({});
});

test('new folders, moves and renames are known at once', async () => {
	const drive = laggingDrive();
	await drive.seen();
	const sum = await drive.write('a.md');
	await drive.fs.mkdir('notes/', false);
	await drive.fs.move('a.md', 'notes/b.md');
	const expected = { 'notes/': 'folder', 'notes/b.md': sum };
	expect(await drive.seen()).toStrictEqual(expected);
	drive.catchUp(1);
	expect(await drive.seen()).toStrictEqual(expected);
	drive.catchUp();
	expect(await drive.seen()).toStrictEqual(expected);
	expect(drive.idOf('notes')).not.toBe('');
	expect(FOLDER_MIME).toContain('folder');
});

for (const useTrash of [true, false])
	test(`a deleted file does not come back from a late change (trash ${useTrash})`, async () => {
		const drive = laggingDrive('changes', useTrash);
		await drive.seen();
		await drive.write('a.md');
		await drive.write('a.md');
		await drive.fs.delete('a.md');
		expect(await drive.seen()).toStrictEqual({});
		drive.catchUp(1);
		expect(await drive.seen()).toStrictEqual({});
		drive.catchUp();
		expect(await drive.seen()).toStrictEqual({});
	});

test('a file restored from the trash elsewhere comes back', async () => {
	const drive = laggingDrive();
	await drive.seen();
	const sum = await drive.write('a.md');
	const id = drive.idOf('a.md');
	await drive.fs.delete('a.md');
	expect(await drive.seen()).toStrictEqual({});
	drive.change(id, { trashed: false });
	drive.catchUp();
	expect(await drive.seen()).toStrictEqual({ 'a.md': sum });
});

test('a full scan that runs behind is corrected too, but nothing is added to it', async () => {
	const drive = laggingDrive('full');
	await drive.write('a.md');
	await drive.write('b.md');
	drive.catchUp();
	drive.lagListing();
	const sums = await drive.seen();
	const next = await drive.write('a.md');
	await drive.fs.delete('b.md');
	await drive.write('c.md');
	expect(next).not.toBe(sums['a.md']);
	expect(await drive.seen()).toStrictEqual({ 'a.md': next });
	expect(await drive.seen()).toStrictEqual({ 'a.md': next });
});
