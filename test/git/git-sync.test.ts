// Syncing a vault with a Git host: alone, with several devices, and as a backup after Google
// Drive. Runs the real engine and GitHub client against a GitHub kept in memory.

import { beforeEach, expect, test } from 'bun:test';
import type { GitSettings } from '@/git/setting';
import type { BaseTask } from '@/sync';
import { ref } from '@/shared/reactive';
import createDevice from './device';
import { bitbucketTransport, FakeRepo, giteaTransport, gitlabTransport } from './engine/fakehosts';
import { withFetch } from './engine/request-url';
import GitHubServer from './github-server';

let server: GitHubServer;
const online = (fn: () => Promise<void>) => withFetch(server.handle, fn);
const device = (settings: Partial<GitSettings> = {}) => createDevice(settings);

beforeEach(() => {
	server = new GitHubServer();
});

test('two devices sync through an empty private repository', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		laptop.vault.put('Notes/One.md', 'one');
		expect(await laptop.run()).toEqual({ result: 'completed' });
		expect(server.files()['Notes/One.md']).toBe('one');
		expect(laptop.saved.at(-1)).toMatchObject({ error: undefined, skipped: 0 });

		phone.vault.put('Two.md', 'two');
		expect(await phone.run()).toEqual({ result: 'completed' });
		expect(phone.notes()).toMatchObject({ 'Notes/One.md': 'one', 'Two.md': 'two' });
		expect(phone.payloads('taskCompleted')).toContainEqual(
			expect.objectContaining({ key: 'Notes/One.md', name: 'download' }),
		);

		expect(await laptop.run()).toEqual({ result: 'completed' });
		expect(laptop.notes()).toMatchObject({ 'Two.md': 'two' });
		expect(await laptop.run()).toEqual({ result: 'noop' });
		expect(server.requests[0].authorization).toBe('Bearer token-1');
	}));

test('edits to different lines merge, and a deletion and a move travel', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		laptop.vault.put('Note.md', 'a\nb\nc\nd\ne\n');
		laptop.vault.put('Gone.md', 'gone soon');
		laptop.vault.put('Old name.md', 'moved without a change');
		await laptop.run();
		await phone.run();
		laptop.vault.put('Note.md', 'A\nb\nc\nd\ne\n');
		laptop.vault.files.delete('Gone.md');
		laptop.vault.files.delete('Old name.md');
		laptop.vault.put('New name.md', 'moved without a change');
		await laptop.run();
		phone.vault.put('Note.md', 'a\nb\nc\nd\nE\n');
		await phone.run();
		await laptop.run();
		const expected = { 'New name.md': 'moved without a change', 'Note.md': 'A\nb\nc\nd\nE\n' };
		expect(phone.notes()).toEqual(expected);
		expect(laptop.notes()).toEqual(expected);
	}));

test('a public repository is refused until it is allowed', () =>
	online(async () => {
		server.isPrivate = false;
		const laptop = device();
		laptop.vault.put('Secret.md', 'secret');
		const refused = await laptop.run();
		expect(refused.result).toBe('failed');
		expect(refused.error).toContain('https://github.com/me/notes is public');
		expect(server.files()).toEqual({});
		expect(laptop.saved.at(-1)?.error).toBe(refused.error);

		laptop.settings.allowPublic = true;
		laptop.sync.forgetChecks();
		expect(await laptop.run()).toEqual({ result: 'completed' });
		expect(await laptop.sync.test()).toEqual({ branch: 'main', isPrivate: false });
	}));

test('says what is missing before it asks the server for anything', () =>
	online(async () => {
		const laptop = device({ repository: '' });
		expect((await laptop.run()).error).toContain('Enter the repository');
		laptop.settings.repository = 'http://plain.example/me/notes';
		expect((await laptop.run()).error).toContain('starting with https');
		laptop.settings.repository = 'https://github.com/me/notes';
		laptop.tokens.current = '';
		expect((await laptop.run()).error).toContain('access token for GitHub');
		expect(server.requests).toEqual([]);
	}));

test('explains a repository it cannot see and a token that is refused', () =>
	online(async () => {
		const laptop = device({ repository: 'https://github.com/me/network' });
		// The name must not make it look like a connection problem.
		expect((await laptop.run()).error).toContain('https://github.com/me/network was not found');
		laptop.settings.repository = 'https://github.com/me/notes';
		server.fault = () => Response.json({ message: 'Bad credentials' }, { status: 401 });
		const refused = await laptop.run();
		expect(refused.error).toContain('GitHub');
		const tested = await laptop.sync.test().catch((error: unknown) => error);
		expect(tested).toEqual(expect.objectContaining({ message: refused.error }));
	}));

test('uses the chosen branch', () =>
	online(async () => {
		await server.push({ 'README.md': 'readme' });
		const laptop = device({ branch: 'vault' });
		laptop.vault.put('Note.md', 'note');
		expect((await laptop.run()).result).toBe('completed');
		expect(server.files('vault')['Note.md']).toBe('note');
		expect(server.files('main')).toEqual({ 'README.md': 'readme' });
	}));

test('logs, exported settings, hidden files and large files stay out, and are not deleted', () =>
	online(async () => {
		const laptop = device();
		laptop.rules.maxFileSize = { enabled: true, value: 1024 };
		laptop.vault.put('Note.md', 'note');
		laptop.vault.put('Big.md', 'x'.repeat(2000));
		laptop.vault.put('Smart Sync Logs/today.md', 'log');
		laptop.vault.put('Smart Sync settings 2026-12-26.json', '{}');
		laptop.vault.put('.obsidian/plugins/gdrive-smart-sync/data.json', '{}');
		expect((await laptop.run()).result).toBe('completed');
		expect(Object.keys(server.files()).filter((path) => !path.startsWith('.'))).toEqual([
			'Note.md',
		]);
		expect(JSON.stringify(server.files())).not.toContain('data.json');
		expect(laptop.saved.at(-1)?.skipped).toBe(1);
		expect(laptop.payloads('logSync').join('\n')).toContain('Left out Big.md');
		expect(laptop.vault.files.size).toBe(5);
	}));

test('declined deletions come back on both sides', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		for (let i = 0; i < 60; i++) laptop.vault.put(`Note ${i}.md`, `text ${i}`);
		await laptop.run();
		await phone.run();
		laptop.vault.files.clear();
		laptop.vault.put('Kept.md', 'kept');
		laptop.answers.deletions = false;
		expect((await laptop.run()).result).toBe('completed');
		expect(laptop.questions).toEqual([
			{ local: 0, remote: 60, routine: false, service: 'GitHub' },
		]);
		expect(Object.keys(laptop.notes())).toHaveLength(61);

		// Agreed this time: they go, on the other device too, which asks before it deletes.
		laptop.vault.files.clear();
		laptop.vault.put('Kept.md', 'kept');
		laptop.answers.deletions = true;
		await laptop.run();
		expect(Object.keys(server.files()).filter((path) => path.startsWith('Note'))).toEqual([]);
		await phone.run();
		expect(phone.questions).toEqual([
			{ local: 60, remote: 0, routine: false, service: 'GitHub' },
		]);
		expect(phone.notes()).toEqual({ 'Kept.md': 'kept' });
	}));

test('a few deletions here are only asked about when the user wants that', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		for (let i = 0; i < 30; i++) laptop.vault.put(`Note ${i}.md`, `text ${i}`);
		await laptop.run();
		await phone.run();
		await server.push({ 'Note 1.md': undefined });
		await phone.run({ needConfirmDeletion: true });
		expect(phone.questions).toEqual([
			{ local: 1, remote: 0, routine: true, service: 'GitHub' },
		]);
		await laptop.run();
		expect(laptop.questions).toEqual([]);
		expect(laptop.vault.text('Note 1.md')).toBeUndefined();
	}));

test('a preview lists the changes and makes none', () =>
	online(async () => {
		await server.push({ 'There.md': 'there' });
		const laptop = device();
		laptop.vault.put('Here.md', 'here');
		expect(await laptop.run({ preview: true })).toEqual({ result: 'noop' });
		const [tasks] = laptop.payloads('requestPreview') as Array<Array<BaseTask>>;
		expect(tasks.map(({ key, name }) => `${name} ${key}`).toSorted()).toEqual([
			'download There.md',
			'upload Here.md',
		]);
		expect(laptop.notes()).toEqual({ 'Here.md': 'here' });
		expect(server.files()).toEqual({ 'There.md': 'there' });
	}));

test('changes left out in the review wait for a later sync', () =>
	online(async () => {
		await server.push({ 'There.md': 'there' });
		const laptop = device();
		laptop.vault.put('Here.md', 'here');
		laptop.answers.tasks = (tasks) => tasks.filter(({ key }) => key === 'There.md');
		expect((await laptop.run({ needConfirmTasks: true })).result).toBe('completed');
		expect(laptop.vault.text('There.md')).toBe('there');
		expect(server.files()['Here.md']).toBeUndefined();
		// Waiting is what the user chose, so it is not counted as a file that was left out.
		expect(laptop.saved.at(-1)?.skipped).toBe(0);
		await laptop.run();
		expect(server.files()['Here.md']).toBe('here');
	}));

test('syncing one file leaves the others alone', () =>
	online(async () => {
		const laptop = device();
		await laptop.run();
		laptop.vault.put('One.md', 'one');
		laptop.vault.put('Two.md', 'two');
		await laptop.run({ only: 'One.md' });
		expect(server.files()).toMatchObject({ 'One.md': 'one' });
		expect(server.files()['Two.md']).toBeUndefined();
	}));

test('stops when it is cancelled or the plugin is turned off', () =>
	online(async () => {
		const laptop = device();
		laptop.vault.put('Note.md', 'note');
		expect(await laptop.run(undefined, ref(true))).toEqual({ result: 'cancelled' });
		laptop.disposed(true);
		expect(await laptop.run()).toEqual({ result: 'cancelled' });
		expect(server.files()['Note.md']).toBeUndefined();
	}));

test('the same names on another server are not taken for deletions', async () => {
	const other = new GitHubServer('me/notes', 'https://git.example/api/v3');
	await withFetch(
		(url, init) => (url.startsWith(other.api) ? other : server).handle(url, init),
		async () => {
			await other.push({ 'Other.md': 'other' });
			const laptop = device();
			laptop.vault.put('Note.md', 'note');
			await laptop.run();
			laptop.settings.repository = 'https://git.example/me/notes';
			await laptop.run();
			expect(laptop.notes()).toEqual({ 'Note.md': 'note', 'Other.md': 'other' });
			expect(other.files()).toMatchObject({ 'Note.md': 'note' });
		},
	);
});

test('forgetting the records compares everything again and deletes nothing', () =>
	online(async () => {
		const laptop = device();
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		laptop.vault.files.delete('Note.md');
		await laptop.sync.clearRecords();
		await laptop.run();
		expect(laptop.vault.text('Note.md')).toBe('note');
	}));

test('files the repository keeps in LFS are recognised by its .gitattributes', () =>
	online(async () => {
		await server.push({ '.gitattributes': '*.png filter=lfs diff=lfs merge=lfs -text\n' });
		const laptop = device();
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		laptop.vault.put('Note.md', 'edited');
		await laptop.run();
		expect(server.files()['Note.md']).toBe('edited');
		expect(server.files()['.gitattributes']).toContain('filter=lfs');
	}));

const services = [
	['gitea', 'https://git.example/me/vault', giteaTransport],
	['gitlab', 'https://git.example/me/vault', gitlabTransport],
	[
		'bitbucket',
		'https://bitbucket.org/me/vault',
		(repo: FakeRepo) => bitbucketTransport(repo).transport,
	],
] as const;

test.each(services)('syncs two devices through %s', async (host, repository, transport) => {
	const repo = new FakeRepo();
	repo.branches.set('main', repo.commit(new Map(), [], 'start'));
	const respond = transport(repo);
	await withFetch(
		async (url, init) => {
			const { arrayBuffer, headers, status } = await respond({
				body: init.body as string,
				contentType: new Headers(init.headers).get('content-type') ?? undefined,
				headers: {},
				method: init.method ?? 'GET',
				url,
			});
			return new Response(arrayBuffer, { headers, status });
		},
		async () => {
			const settings = { host, repository };
			const [laptop, phone] = [device(settings), device(settings)];
			laptop.vault.put('Note.md', 'note');
			expect(await laptop.run()).toEqual({ result: 'completed' });
			expect(await phone.run()).toEqual({ result: 'completed' });
			expect(phone.vault.text('Note.md')).toBe('note');
			phone.vault.put('Note.md', 'edited');
			await phone.run();
			await laptop.run();
			expect(laptop.vault.text('Note.md')).toBe('edited');
			expect(await laptop.run()).toEqual({ result: 'noop' });
		},
	);
});

// ---- backup after Google Drive ----

test('a backup copies the vault, with its deletions, and never asks', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		for (let i = 0; i < 60; i++) laptop.vault.put(`Note ${i}.md`, `text ${i}`);
		expect(await laptop.run()).toEqual({ result: 'completed' });
		laptop.vault.files.clear();
		laptop.vault.put('Left.md', 'left');
		expect(await laptop.run()).toEqual({ result: 'completed' });
		expect(laptop.questions).toEqual([]);
		expect(server.files()).toMatchObject({ 'Left.md': 'left' });
		expect(Object.keys(server.files()).filter((path) => path.startsWith('Note'))).toEqual([]);
		expect(laptop.payloads('logSync').join('\n')).toContain('Backup: `upload` of `Left.md`.');
		expect(await laptop.run()).toEqual({ result: 'noop' });
	}));

test('a backup keeps files that were deleted here but are kept on Drive', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Kept.md', 'kept');
		laptop.vault.put('Gone.md', 'gone');
		await laptop.run();
		laptop.vault.files.clear();
		laptop.rules.keptOnRemote = { 'Folder/': 1, 'Kept.md': 1 };
		await laptop.run();
		expect(server.files()['Kept.md']).toBe('kept');
		expect(server.files()['Gone.md']).toBeUndefined();
	}));

test('a backup leaves an edit in the repository until the note changes here', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		await server.push({ 'Note.md': 'edited there' });
		await laptop.run();
		expect(server.files()['Note.md']).toBe('edited there');
		expect(laptop.vault.text('Note.md')).toBe('note');
		laptop.vault.put('Note.md', 'edited here');
		await laptop.run();
		expect(server.files()['Note.md']).toBe('edited here');
		expect(laptop.vault.text('Note.md')).toBe('edited here');
	}));

test('a failed backup says so, and the next one catches up', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Note.md', 'note');
		server.fault = (method) =>
			method === 'GET'
				? undefined
				: Response.json({ message: 'Repository was archived' }, { status: 403 });
		const { error, result } = await laptop.run();
		expect(result).toBe('failed');
		expect(error).toStartWith('GitHub backup failed: ');
		expect(laptop.saved.at(-1)?.error).toBeDefined();
		server.fault = undefined;
		expect((await laptop.run()).result).toBe('completed');
		expect(server.files()['Note.md']).toBe('note');
	}));

test('whatever happens in the repository, a backup leaves the vault as it is', () =>
	online(async () => {
		// A small generator with a fixed seed, so a failure can be repeated.
		let seed = 7;
		const pick = (limit: number) => {
			seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
			return Math.floor((seed / 2 ** 31) * limit);
		};
		const devices = [device({ mode: 'both' }), device({ mode: 'both' })];
		for (let round = 0; round < 60; round++) {
			const here = devices[pick(2)];
			const path = `Note ${pick(8)}.md`;
			if (pick(3)) here.vault.put(path, `text ${pick(5)}\nround ${round}`);
			else here.vault.files.delete(path);
			// Google Drive brings the devices together before a backup runs.
			for (const { vault } of devices) {
				if (vault === here.vault) continue;
				vault.files.clear();
				for (const [key, file] of here.vault.files) vault.files.set(key, { ...file });
			}
			if (!pick(4))
				// oxlint-disable-next-line no-await-in-loop : the rounds follow each other.
				await server.push({
					[`Note ${pick(8)}.md`]: undefined,
					[`Web ${round}.md`]: 'added on the website',
				});
			const before = here.notes();
			// oxlint-disable-next-line no-await-in-loop : the rounds follow each other.
			const { result } = await here.run();
			expect(['completed', 'noop']).toContain(result);
			expect(here.notes()).toEqual(before);
			expect(server.files()).toMatchObject(before);
		}
	}));

// ---- pulling while the repository is a backup ----

/** What Google Drive does before and after a pull: every device gets the vault of one. */
const share = (from: ReturnType<typeof device>, to: ReturnType<typeof device>) => {
	to.vault.files.clear();
	for (const [key, file] of from.vault.files) to.vault.files.set(key, { ...file });
};

test('a pull brings in notes added, edited and moved there, and deletes nothing', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Edited.md', 'one\ntwo\nthree\n');
		laptop.vault.put('Deleted there.md', 'still needed');
		laptop.vault.put('Old.md', 'a note that gets another name');
		laptop.vault.put('Deleted here.md', 'not needed');
		await laptop.run();
		share(laptop, phone);
		await phone.run();
		await server.push({
			'Added.md': 'added',
			'Deleted there.md': undefined,
			'Edited.md': 'one\ntwo\nTHREE\n',
			'New.md': 'a note that gets another name',
			'Old.md': undefined,
		});
		laptop.vault.files.delete('Deleted here.md');
		laptop.vault.put('Unsent.md', 'only here');
		expect(await laptop.run({ pull: true })).toEqual({ result: 'completed' });
		const expected = {
			'Added.md': 'added',
			'Deleted there.md': 'still needed',
			'Edited.md': 'one\ntwo\nTHREE\n',
			'New.md': 'a note that gets another name',
			'Unsent.md': 'only here',
		};
		expect(laptop.notes()).toEqual(expected);
		// Only what comes in is asked about; the backup afterwards does the rest.
		expect(laptop.questions).toEqual([
			expect.arrayContaining([
				['download', 'Added.md'],
				['download', 'Edited.md'],
				['moveLocal', 'New.md'],
			]),
		]);
		expect(laptop.questions[0]).toHaveLength(3);
		await laptop.run();
		expect(server.files()).toMatchObject(expected);
		expect(server.files()['Deleted here.md']).toBeUndefined();
		share(laptop, phone);
		// The phone learns what the laptop did, and has nothing to add.
		const commits = server.commits.size;
		await phone.run();
		expect(server.commits.size).toBe(commits);
		expect(phone.notes()).toEqual(expected);
		expect(await phone.run({ pull: true })).toEqual({ result: 'noop' });
	}));

test('a pull merges an edit there with one here, or keeps both, whatever the hidden setting', () =>
	online(async () => {
		const laptop = device({ conflicts: 'remote', mode: 'both' });
		laptop.vault.put('Merge.md', 'a\nb\nc\nd\ne\n');
		laptop.vault.put('Clash.md', 'start');
		await laptop.run();
		await server.push({ 'Clash.md': 'there', 'Merge.md': 'a\nb\nc\nd\nE\n' });
		laptop.vault.put('Merge.md', 'A\nb\nc\nd\ne\n');
		laptop.vault.put('Clash.md', 'here');
		await laptop.run({ pull: true });
		const notes = laptop.notes();
		expect(notes['Merge.md']).toBe('A\nb\nc\nd\nE\n');
		expect(Object.values(notes).toSorted()).toEqual(['A\nb\nc\nd\nE\n', 'here', 'there']);
		await laptop.run();
		expect(server.files()).toMatchObject(notes);
	}));

test('a note deleted here but edited there comes back only when the review says so', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		await server.push({ 'Note.md': 'edited' });
		laptop.vault.files.clear();
		laptop.answers.tasks = () => [];
		await laptop.run({ pull: true });
		expect(laptop.questions).toEqual([[['download', 'Note.md']]]);
		expect(laptop.notes()).toEqual({});
		laptop.answers.tasks = (tasks) => tasks;
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({ 'Note.md': 'edited' });
	}));

test('changes declined in the review stay out, and can be pulled later', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		await laptop.run();
		await server.push({ 'A.md': 'a', 'B.md': 'b' });
		laptop.answers.tasks = () => [];
		expect(await laptop.run({ pull: true })).toEqual({ result: 'noop' });
		laptop.answers.tasks = (tasks) => tasks.filter(({ key }) => key === 'A.md');
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({ 'A.md': 'a' });
		await laptop.run();
		expect(laptop.notes()).toEqual({ 'A.md': 'a' });
		laptop.answers.tasks = (tasks) => tasks;
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({ 'A.md': 'a', 'B.md': 'b' });
	}));

test('a pull leaves out files that were deleted here but are kept on Drive', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Kept.md', 'kept');
		await laptop.run();
		laptop.vault.files.clear();
		laptop.rules.keptOnRemote = { 'Kept.md': 1 };
		await laptop.sync.clearRecords();
		expect(await laptop.run({ pull: true })).toEqual({ result: 'noop' });
		expect(laptop.questions).toEqual([]);
		expect(laptop.notes()).toEqual({});
	}));

test('a file deleted there while the pull runs is not deleted here', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		await server.push({ 'Note.md': 'edited' });
		const run = laptop.run({ pull: true });
		laptop.answers.tasks = (tasks) => {
			const branch = server.branches.get('main') ?? '';
			const { tree } = server.commits.get(branch) ?? { tree: '' };
			server.commits.set('gone', { message: '', parents: [branch], tree: 'gone' });
			const files = new Map(server.trees.get(tree));
			files.delete('Note.md');
			server.trees.set('gone', files);
			server.branches.set('main', 'gone');
			return tasks;
		};
		await run;
		expect(laptop.notes()).toEqual({ 'Note.md': 'note' });
	}));

test('a pull that fails says so', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		server.fault = () => Response.json({ message: 'Bad credentials' }, { status: 401 });
		expect((await laptop.run({ pull: true })).error).toStartWith('Pull from GitHub failed: ');
	}));

test('pulls and backups from two devices lose no edit and bring back no deletion', () =>
	online(async () => {
		let seed = 11;
		const pick = (limit: number) => {
			seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
			return Math.floor((seed / 2 ** 31) * limit);
		};
		const devices = [device({ mode: 'both' }), device({ mode: 'both' })];
		for (const { run } of devices)
			// oxlint-disable-next-line no-await-in-loop : one device after the other.
			await run();
		for (let round = 0; round < 80; round++) {
			const here = devices[pick(2)];
			const there = devices[1 - devices.indexOf(here)];
			const path = `Note ${pick(6)}.md`;
			const deleted = pick(4) === 0 && here.vault.files.has(path);
			if (deleted) here.vault.files.delete(path);
			else here.vault.put(path, `vault ${round}`);
			const web = `Note ${pick(6)}.md`;
			const editsWeb = pick(3) === 0 && web !== path;
			/* oxlint-disable no-await-in-loop : the rounds follow each other. */
			if (editsWeb) await server.push({ [web]: `web ${round}` });
			if (editsWeb || pick(3) === 0) {
				const before = Object.values(here.notes());
				expect((await here.run({ pull: true })).result).not.toBe('failed');
				const after = here.notes();
				if (editsWeb) expect(Object.values(after)).toContain(`web ${round}`);
				if (deleted) expect(after[path]).toBeUndefined();
				// A note is replaced by the edit made there only when it was already in the backup.
				if (!deleted) expect(Object.values(after)).toContain(`vault ${round}`);
				expect(Object.keys(after).length).toBeGreaterThanOrEqual(before.length);
			}
			expect((await here.run()).result).not.toBe('failed');
			share(here, there);
			expect((await there.run()).result).not.toBe('failed');
			/* oxlint-enable no-await-in-loop */
			expect(server.files()).toMatchObject(here.notes());
		}
	}));

test('a note the vault cannot write fails the pull, and the next pull gets it', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		await laptop.run();
		await server.push({ 'Bad.md': 'bad', 'Good.md': 'good' });
		laptop.vault.unwritable.add('Bad.md');
		const { error, result } = await laptop.run({ pull: true });
		expect({ error, result }).toEqual({
			error: 'Execution of 1 sync task(s) failed.',
			result: 'failed',
		});
		expect(laptop.notes()).toEqual({ 'Good.md': 'good' });
		laptop.vault.unwritable.clear();
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({ 'Bad.md': 'bad', 'Good.md': 'good' });
	}));

test('attachments reach the repository and come back unchanged', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		const image = Uint8Array.from({ length: 5000 }, (_, index) => (index * 7) % 256);
		laptop.vault.files.set('Photo.png', { data: image, mtime: 1 });
		await laptop.run();
		await phone.run();
		expect(phone.vault.files.get('Photo.png')?.data).toEqual(image);
	}));
