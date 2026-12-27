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

/** Runs `fn` with a repository kept by another service. */
const onService = async (
	transport: (typeof services)[number][2],
	fn: (repo: FakeRepo) => Promise<void>,
) => {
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
		() => fn(repo),
	);
};

test.each(services)('syncs two devices through %s', (host, repository, transport) =>
	onService(transport, async () => {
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
	}),
);

test.each(services)('a new device looks in the history of %s', (host, repository, transport) =>
	onService(transport, async (repo) => {
		const settings = { host, mode: 'both', repository } as const;
		const [laptop, phone] = [device(settings), device(settings)];
		laptop.vault.put('Changed.md', 'one');
		laptop.vault.put('Gone.md', 'gone');
		laptop.vault.put('Same.md', 'same');
		await laptop.run();
		share(laptop, phone);
		const content = btoa('two');
		await repo.apply('main', 'On the website', [
			{ content, op: 'update', path: 'Changed.md' },
			{ op: 'delete', path: 'Gone.md' },
		]);
		phone.vault.put('New.md', 'new');
		await phone.run();
		const head = repo.commits.get(repo.head('main') ?? '');
		expect([...(head?.files.keys() ?? [])].toSorted()).toEqual([
			'Changed.md',
			'New.md',
			'Same.md',
		]);
		expect(phone.waiting()).toEqual([]);
		await phone.run({ pull: true });
		expect(phone.choices).toEqual([]);
		expect(phone.notes()).toEqual({ 'Changed.md': 'two', 'New.md': 'new', 'Same.md': 'same' });
	}),
);

// ---- backup after Google Drive ----

/** What Google Drive does before a backup: every device gets the vault of one. */
const share = (from: ReturnType<typeof device>, to: ReturnType<typeof device>) => {
	to.vault.files.clear();
	for (const [key, file] of from.vault.files) to.vault.files.set(key, { ...file });
};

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

test('a backup never replaces an edit in the repository that was not pulled', () =>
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
		expect(server.files()['Note.md']).toBe('edited there');
		expect(laptop.vault.text('Note.md')).toBe('edited here');
		expect(laptop.saved.at(-1)).toMatchObject({ skipped: 0 });
		expect(laptop.waiting()).toEqual(['Note.md']);
		// With both kept in the pull, the backup goes on.
		laptop.answers.conflict = () => 'both';
		await laptop.run({ pull: true });
		expect(Object.values(laptop.notes()).toSorted()).toEqual(['edited here', 'edited there']);
		await laptop.run();
		expect(server.files()).toMatchObject(laptop.notes());
		expect(laptop.waiting()).toEqual([]);
	}));

test('a backup leaves a deletion in the repository until it is pulled', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Gone.md', 'gone');
		laptop.vault.put('Edited.md', 'one');
		await laptop.run();
		await server.push({ 'Edited.md': undefined, 'Gone.md': undefined });
		laptop.vault.put('Edited.md', 'two');
		await laptop.run();
		await laptop.run();
		expect(server.files()['Gone.md']).toBeUndefined();
		// An edit is worth more than a deletion.
		expect(server.files()['Edited.md']).toBe('two');
		await laptop.run({ pull: true });
		expect(laptop.questions).toEqual([[['removeLocal', 'Gone.md']]]);
		expect(laptop.notes()).toEqual({ 'Edited.md': 'two' });
	}));

test('a note Drive brought in by itself is known, so an edit of it is backed up', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Note.md', 'one');
		await laptop.run();
		share(laptop, phone);
		await phone.run();
		laptop.vault.put('Note.md', 'two');
		await laptop.run();
		// Opening the note on the phone downloads only that note, and no backup follows.
		phone.vault.put('Note.md', 'two');
		phone.vault.put('Note.md', 'two, and more on the same line');
		await phone.run();
		expect(server.files()['Note.md']).toBe('two, and more on the same line');
		expect(phone.waiting()).toEqual([]);
	}));

test('devices that push now and then never ask about what Drive already settled', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Note.md', 'v1');
		laptop.vault.put('Old.md', 'old');
		await laptop.run({ push: true });
		share(laptop, phone);
		await phone.run({ push: true });
		laptop.vault.put('Note.md', 'v2 from the laptop');
		await laptop.run({ push: true });
		// The laptop goes on without a push; Drive brings the phone only the last version.
		laptop.vault.put('Note.md', 'v3 from the laptop');
		laptop.vault.files.delete('Old.md');
		share(laptop, phone);
		phone.vault.put('Note.md', 'v4 from the phone');
		await phone.run({ pull: true });
		expect(phone.questions).toEqual([]);
		expect(phone.notes()).toEqual({ 'Note.md': 'v4 from the phone' });
		await phone.run({ push: true });
		expect(server.files()).toMatchObject({ 'Note.md': 'v4 from the phone' });
		expect(server.files()['Old.md']).toBeUndefined();
		// The laptop did not push v3, and Drive has not brought it v4: its pull must not ask either.
		await laptop.run({ pull: true });
		expect(laptop.questions).toEqual([]);
		// Restored on the phone after the laptop pushed the deletion, the note is new again.
		share(phone, laptop);
		await laptop.run({ push: true });
		phone.vault.put('Old.md', 'old');
		await phone.run({ pull: true });
		expect(phone.notes()['Old.md']).toBe('old');
		await phone.run({ push: true });
		expect(server.files()['Old.md']).toBe('old');
		expect([...laptop.choices, ...phone.choices]).toEqual([]);
	}));

test('an edit made on the website waits for a pull, whatever devices pushed before it', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Note.md', 'title\n\none\n\ntwo\n');
		await laptop.run({ push: true });
		share(laptop, phone);
		await phone.run({ push: true });
		laptop.vault.put('Note.md', 'title\n\none, laptop\n\ntwo\n');
		await laptop.run({ push: true });
		await server.push({ 'Note.md': 'title\n\none, laptop\n\ntwo, website\n' });
		share(laptop, phone);
		phone.vault.put('Note.md', 'title, phone\n\none, laptop\n\ntwo\n');
		await phone.run({ push: true });
		expect(server.files()['Note.md']).toContain('two, website');
		expect(server.files()['Note.md']).not.toContain('title, phone');
		expect(phone.waiting()).toEqual(['Note.md']);
		await phone.run({ pull: true });
		// Without knowing what the laptop pushed, the two edits of "one" would clash here.
		expect(phone.choices).toEqual([]);
		const merged = 'title, phone\n\none, laptop\n\ntwo, website\n';
		expect(phone.notes()['Note.md']).toBe(merged);
		await phone.run({ push: true });
		expect(server.files()['Note.md']).toBe(merged);
		expect(phone.waiting()).toEqual([]);
	}));

test('what waits for a choice between the vault and Drive is not pushed', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Clash.md', 'one');
		await laptop.run({ push: true });
		laptop.vault.put('Clash.md', 'here');
		laptop.vault.put('New.md', 'new');
		laptop.waitFor('Clash.md');
		await laptop.run({ push: true });
		expect(server.files()).toMatchObject({ 'Clash.md': 'one', 'New.md': 'new' });
	}));

test('in GitHub mode, Push and Pull each go one way', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		laptop.vault.put('Both.md', 'one');
		laptop.vault.put('Mine.md', 'mine');
		await laptop.run({ push: true });
		await phone.run({ pull: true });
		expect(phone.notes()).toMatchObject({ 'Both.md': 'one', 'Mine.md': 'mine' });
		await server.push({ 'Both.md': 'there', 'There.md': 'new there' });
		laptop.vault.put('Both.md', 'here');
		laptop.vault.put('Here.md', 'new here');
		laptop.vault.files.delete('Mine.md');
		expect(await laptop.run({ push: true })).toEqual({ result: 'completed' });
		expect(server.files()).toMatchObject({
			'Both.md': 'there',
			'Here.md': 'new here',
			'There.md': 'new there',
		});
		expect(server.files()['Mine.md']).toBeUndefined();
		expect(laptop.notes()['There.md']).toBeUndefined();
		expect(laptop.waiting()).toEqual(['Both.md']);
		laptop.vault.put('Later.md', 'not pushed yet');
		laptop.answers.conflict = () => 'here';
		await laptop.run({ pull: true });
		expect(laptop.notes()).toMatchObject({ 'Both.md': 'here', 'There.md': 'new there' });
		expect(server.files()['Later.md']).toBeUndefined();
		expect(laptop.waiting()).toEqual([]);
		expect(laptop.passedOn).toEqual([]);
	}));

test('a note renamed on one side and edited on the other becomes one note', () =>
	online(async () => {
		const text = (last: string) => `${'a line that stays the same\n'.repeat(20)}${last}\n`;
		const other = (last: string) => `${'another note entirely\n'.repeat(20)}${last}\n`;
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Renamed here.md', text('one'));
		laptop.vault.put('Renamed there.md', other('two'));
		await laptop.run();
		laptop.vault.files.delete('Renamed here.md');
		laptop.vault.put('New here.md', text('one'));
		laptop.vault.put('Renamed there.md', other('two, edited here'));
		await server.push({
			'New there.md': other('two'),
			'Renamed here.md': text('one, edited there'),
			'Renamed there.md': undefined,
		});
		await laptop.run();
		expect(server.files()['New here.md']).toBeUndefined();
		await laptop.run({ pull: true });
		const expected = {
			'New here.md': text('one, edited there'),
			'New there.md': other('two, edited here'),
		};
		expect(laptop.notes()).toEqual(expected);
		await laptop.run();
		const { '.gitattributes': _, ...files } = server.files();
		expect(files).toEqual(expected);
	}));

test('a new device knows what only the repository changed, and undoes none of it', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Welcome.md', 'one\ntwo\n');
		laptop.vault.put('Garden plan.md', 'beans');
		laptop.vault.put('Recipes/Pancakes.md', 'flour, eggs and milk');
		await laptop.run();
		// Google Drive gives the phone what the laptop had, before anyone pulled.
		share(laptop, phone);
		await server.push({
			'Garden plan.md': undefined,
			'Recipes/Crepes.md': 'flour, eggs and milk',
			'Recipes/Pancakes.md': undefined,
			'Welcome.md': 'one\ntwo\nthree\n',
		});
		phone.vault.put('New.md', 'new');
		phone.vault.put('Welcome.md', 'one\ntwo\n');
		await phone.run();
		const expected = {
			'New.md': 'new',
			'Recipes/Crepes.md': 'flour, eggs and milk',
			'Welcome.md': 'one\ntwo\nthree\n',
		};
		const { '.gitattributes': _, ...files } = server.files();
		expect(files).toEqual(expected);
		expect(phone.waiting()).toEqual([]);
		await phone.run({ pull: true });
		expect(phone.choices).toEqual([]);
		expect(phone.questions).toEqual([
			expect.arrayContaining([
				['removeLocal', 'Garden plan.md'],
				['moveLocal', 'Recipes/Crepes.md'],
			]),
		]);
		expect(phone.notes()).toEqual(expected);
		// Written again on purpose, it is a new note.
		phone.vault.put('Garden plan.md', 'beans');
		await phone.run();
		expect(server.files()['Garden plan.md']).toBe('beans');
	}));

test('a deletion the user declines on a new device stays declined only until the next pull', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Gone.md', 'gone');
		laptop.vault.put('Note.md', 'one');
		await laptop.run();
		share(laptop, phone);
		await server.push({ 'Gone.md': undefined, 'Note.md': 'two' });
		// The very first thing the phone does is a pull, and only the edit is taken.
		phone.answers.tasks = (tasks) => tasks.filter(({ key }) => key === 'Note.md');
		await phone.run({ pull: true });
		expect(phone.notes()).toEqual({ 'Gone.md': 'gone', 'Note.md': 'two' });
		await phone.run();
		expect(server.files()['Gone.md']).toBeUndefined();
		phone.answers.tasks = (tasks) => tasks;
		await phone.run({ pull: true });
		expect(phone.notes()).toEqual({ 'Note.md': 'two' });
	}));

test('a note Drive brought in is recognised when the repository changed it since', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Note.md', 'one');
		await laptop.run();
		share(laptop, phone);
		await phone.run();
		laptop.vault.put('Note.md', 'two');
		laptop.vault.put('Later.md', 'later');
		await laptop.run();
		await server.push({ 'Later.md': undefined, 'Note.md': 'three' });
		share(laptop, phone);
		await phone.run();
		expect(server.files()).toMatchObject({ 'Note.md': 'three' });
		expect(server.files()['Later.md']).toBeUndefined();
		expect(phone.waiting()).toEqual([]);
		// Going back to a version from before the last sync is an edit.
		await phone.run({ pull: true });
		phone.vault.put('Note.md', 'one');
		await phone.run();
		expect(server.files()['Note.md']).toBe('one');
	}));

test('in GitHub mode a device without records takes the newer version, and deletes nothing', () =>
	online(async () => {
		const [laptop, phone] = [device(), device()];
		laptop.vault.put('Gone.md', 'gone');
		laptop.vault.put('Note.md', 'one');
		await laptop.run();
		share(laptop, phone);
		await server.push({ 'Gone.md': undefined, 'Note.md': 'two' });
		await phone.run();
		expect(phone.choices).toEqual([]);
		expect(phone.notes()).toMatchObject({ 'Gone.md': 'gone', 'Note.md': 'two' });
	}));

test('a pulled deletion holds while Drive keeps the file, until it is new again', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		share(laptop, phone);
		await phone.run();
		await server.push({ 'Note.md': undefined });
		await laptop.run({ pull: true });
		// "Never delete on Drive" is on: Drive and the phone still have the note.
		laptop.rules.keptOnRemote = { 'Note.md': 1 };
		await laptop.run();
		await phone.run();
		await laptop.run();
		expect(server.files()['Note.md']).toBeUndefined();
		expect(laptop.notes()).toEqual({});
		expect(phone.notes()).toEqual({ 'Note.md': 'note' });
		await phone.run({ pull: true });
		expect(phone.notes()).toEqual({});
		await server.push({ 'Note.md': 'written again' });
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({ 'Note.md': 'written again' });
	}));

test('a pull asks Drive to follow the deletions and renames it brings in', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		const long = 'a line that stays the same\n'.repeat(20);
		const other = 'another note entirely\n'.repeat(20);
		laptop.vault.put('Deleted.md', 'note');
		laptop.vault.put('Declined.md', 'declined');
		laptop.vault.put('Old.md', long);
		laptop.vault.put('Old and edited.md', other);
		laptop.vault.put('Mine.md', 'mine');
		await laptop.run();
		laptop.vault.files.delete('Mine.md');
		laptop.vault.put('Old and edited.md', `${other}edited here\n`);
		await server.push({
			'Declined.md': undefined,
			'Deleted.md': undefined,
			'New and edited.md': other,
			'New.md': long,
			'Old and edited.md': undefined,
			'Old.md': undefined,
		});
		laptop.answers.tasks = (tasks) => tasks.filter(({ key }) => key !== 'Declined.md');
		await laptop.run({ pull: true });
		expect(Object.keys(laptop.notes())).toEqual(['Declined.md', 'New and edited.md', 'New.md']);
		expect(laptop.passedOn.toSorted()).toEqual(['Deleted.md', 'Old and edited.md', 'Old.md']);
	}));

test('pulled deletions stay on Drive when the user turned that off', () =>
	online(async () => {
		const laptop = device({ mode: 'both', pullDeletesOnDrive: false });
		laptop.vault.put('Note.md', 'note');
		await laptop.run();
		await server.push({ 'Note.md': undefined });
		await laptop.run({ pull: true });
		expect(laptop.notes()).toEqual({});
		expect(laptop.passedOn).toEqual([]);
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
		expect(error).toStartWith('Push to GitHub failed: ');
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
		const deletedThere = new Set<string>();
		for (let round = 0; round < 60; round++) {
			const here = devices[pick(2)];
			const path = `Note ${pick(8)}.md`;
			if (pick(3)) here.vault.put(path, `text ${pick(5)}\nround ${round}`);
			else here.vault.files.delete(path);
			if (!pick(4)) {
				const gone = `Note ${pick(8)}.md`;
				deletedThere.add(gone);
				// oxlint-disable-next-line no-await-in-loop : the rounds follow each other.
				await server.push({ [gone]: undefined, [`Web ${round}.md`]: 'added there' });
			}
			const before = here.notes();
			// Google Drive brings the devices together before each one makes its backup.
			for (const { run } of [here, ...devices.filter((other) => other !== here)]) {
				for (const other of devices) if (other !== here) share(here, other);
				// oxlint-disable-next-line no-await-in-loop : one backup after the other.
				expect((await run()).result).not.toBe('failed');
			}
			for (const { notes } of devices) expect(notes()).toEqual(before);
			// What was deleted there may be missing; everything else is backed up.
			const files = server.files();
			for (const [name, text] of Object.entries(before))
				if (name in files) expect(files[name]).toBe(text);
				else expect(deletedThere).toContain(name);
		}
	}));

// ---- pulling while the repository is a backup ----

test('a pull brings in every change made there, deletions included', () =>
	online(async () => {
		const [laptop, phone] = [device({ mode: 'both' }), device({ mode: 'both' })];
		laptop.vault.put('Edited.md', 'one\ntwo\nthree\n');
		laptop.vault.put('Deleted there.md', 'not needed either');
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
				['removeLocal', 'Deleted there.md'],
			]),
		]);
		expect(laptop.questions[0]).toHaveLength(4);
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

test('a pull merges an edit there with one here, or asks, whatever the hidden setting', () =>
	online(async () => {
		const laptop = device({ conflicts: 'remote', mode: 'both' });
		laptop.vault.put('Merge.md', 'a\nb\nc\nd\ne\n');
		laptop.vault.put('Clash.md', 'start');
		await laptop.run();
		await server.push({ 'Clash.md': 'there', 'Merge.md': 'a\nb\nc\nd\nE\n' });
		laptop.vault.put('Merge.md', 'A\nb\nc\nd\ne\n');
		laptop.vault.put('Clash.md', 'here');
		laptop.answers.conflict = () => 'both';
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
		for (const { answers } of devices) answers.conflict = () => 'both';
		/* oxlint-disable no-await-in-loop : the rounds follow each other. */
		for (const { run } of devices) await run();
		/** Edits and deletions made on the website that no device pulled yet. */
		const waiting = { deleted: new Set<string>(), edits: new Map<string, string>() };
		for (let round = 0; round < 150; round++) {
			const here = devices[pick(2)];
			const there = devices[1 - devices.indexOf(here)];
			const path = `Note ${pick(6)}.md`;
			const deletes = pick(4) === 0;
			if (deletes) here.vault.files.delete(path);
			else here.vault.put(path, `vault ${round}`);
			// The last edit wins over a deletion there.
			waiting.deleted.delete(path);
			const web = `Note ${pick(6)}.md`;
			if (web !== path && pick(2)) {
				const isThere = web in server.files();
				if (pick(2)) {
					await server.push({ [web]: `web ${round}` });
					waiting.edits.set(web, `web ${round}`);
					waiting.deleted.delete(web);
				} else if (isThere && !waiting.edits.has(web)) {
					const same = server.files()[web] === here.notes()[web];
					await server.push({ [web]: undefined });
					if (same) waiting.deleted.add(web);
				}
			}
			const texts = Object.values(here.notes());
			if (pick(3) === 0) {
				expect((await here.run({ pull: true })).result).not.toBe('failed');
				const after = here.notes();
				// Every edit made there arrives, and what was only edited here is still here.
				for (const text of waiting.edits.values())
					expect(Object.values(after)).toContain(text);
				if (!deletes) expect(Object.values(after)).toContain(`vault ${round}`);
				for (const gone of waiting.deleted) expect(after[gone]).toBeUndefined();
				waiting.edits.clear();
				waiting.deleted.clear();
			} else {
				await here.run();
				expect(Object.values(here.notes())).toEqual(texts);
			}
			expect((await here.run()).result).not.toBe('failed');
			share(here, there);
			expect((await there.run()).result).not.toBe('failed');
			// A backup never takes away an edit that is still waiting there.
			for (const text of waiting.edits.values())
				expect(Object.values(server.files())).toContain(text);
			for (const gone of waiting.deleted) expect(server.files()[gone]).toBeUndefined();
			if (!waiting.edits.size && !waiting.deleted.size)
				expect(server.files()).toMatchObject(here.notes());
		}
		/* oxlint-enable no-await-in-loop */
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

const edited = async (texts: { here: string; there: string; start?: string }) => {
	const laptop = device();
	laptop.vault.put('Note.md', texts.start ?? 'start');
	await laptop.run();
	await server.push({ 'Note.md': texts.there, 'Other.md': 'other' });
	laptop.vault.put('Note.md', texts.here);
	return laptop;
};

test('a clash waits on both sides while everything else syncs, and is read only once', () =>
	online(async () => {
		const laptop = await edited({ here: 'here', there: 'there' });
		await laptop.run();
		expect(laptop.waiting()).toEqual(['Note.md']);
		expect(laptop.notes()).toEqual({ 'Note.md': 'here', 'Other.md': 'other' });
		expect(server.files()['Note.md']).toBe('there');
		expect(laptop.saved.at(-1)).toMatchObject({ skipped: 0 });
		// The next sync finds the same two versions and leaves them be.
		expect(await laptop.run()).toEqual({ result: 'noop' });
		expect(laptop.waiting()).toEqual(['Note.md']);
		expect(laptop.choices).toEqual([]);
		// An edit that ends the clash ends the waiting too.
		laptop.vault.put('Note.md', 'there');
		await laptop.run();
		expect(laptop.waiting()).toEqual([]);
	}));

test.each([
	['here', 'one 2 three\n\nthe end'],
	['there', 'one II three\n\nthe end'],
] as const)(
	'the version chosen, %s, keeps the edits the other made elsewhere',
	(choice, expected) =>
		online(async () => {
			const laptop = await edited({
				here: 'one 2 three\n\nend',
				start: 'one two three\n\nend',
				there: 'one II three\n\nthe end',
			});
			laptop.answers.conflict = () => choice;
			await laptop.run();
			expect(laptop.choices).toHaveLength(1);
			expect(laptop.choices[0]).toMatchObject({
				key: 'Note.md',
				merged: true,
				service: 'GitHub',
			});
			expect(laptop.notes()['Note.md']).toBe(expected);
			expect(server.files()['Note.md']).toBe(expected);
			expect(laptop.waiting()).toEqual([]);
		}),
);

test.each([
	['here', 'h\0'],
	['there', 't\0'],
] as const)('a file that is not text is replaced whole by the version %s', (choice, expected) =>
	online(async () => {
		const laptop = await edited({ here: 'h\0', start: 's\0', there: 't\0' });
		laptop.answers.conflict = () => choice;
		await laptop.run();
		expect(laptop.choices[0].merged).toBe(false);
		expect(laptop.notes()['Note.md']).toBe(expected);
		expect(server.files()['Note.md']).toBe(expected);
	}),
);

test('a note renamed here and edited in both places clashes as one note', () =>
	online(async () => {
		const text = (last: string) =>
			`${Array.from({ length: 20 }, (_, line) => `line ${line} stays\n`).join('')}${last}\n`;
		const laptop = device();
		laptop.vault.put('Old.md', text('start'));
		await laptop.run();
		await server.push({ 'Old.md': text('there') });
		laptop.vault.files.delete('Old.md');
		laptop.vault.put('New.md', text('here'));
		await laptop.run();
		expect(laptop.waiting()).toEqual(['New.md']);
		expect(laptop.notes()).toEqual({ 'New.md': text('here') });
		await laptop.run();
		expect(laptop.waiting()).toEqual(['New.md']);
		laptop.answers.conflict = () => 'there';
		await laptop.run();
		expect(laptop.notes()).toEqual({ 'New.md': text('there') });
		expect(server.files()).toMatchObject({ 'New.md': text('there') });
		expect(server.files()['Old.md']).toBeUndefined();
		expect(laptop.waiting()).toEqual([]);
	}));

test('choosing pulls only the files that wait, without a review', () =>
	online(async () => {
		const laptop = device({ mode: 'both' });
		laptop.vault.put('Note.md', 'start');
		await laptop.run();
		await server.push({ 'Note.md': 'there', 'Other.md': 'other' });
		laptop.vault.put('Note.md', 'here');
		await laptop.run();
		laptop.answers.conflict = () => 'here';
		await laptop.run({ choose: true, pull: true });
		expect(laptop.questions).toEqual([]);
		expect(laptop.notes()).toEqual({ 'Note.md': 'here' });
		await laptop.run();
		expect(laptop.waiting()).toEqual([]);
		expect(server.files()).toMatchObject({ 'Note.md': 'here', 'Other.md': 'other' });
		// Nothing waits any more, so there is nothing to bring in.
		expect(await laptop.run({ choose: true, pull: true })).toEqual({ result: 'noop' });
		expect(laptop.notes()).toEqual({ 'Note.md': 'here' });
	}));

test('an answer holds when the repository changes while the question is open', () =>
	online(async () => {
		const laptop = await edited({ here: 'h\0', start: 's\0', there: 't\0' });
		let moved: Promise<unknown> | undefined;
		laptop.answers.conflict = () => {
			moved ??= server.push({ 'Late.md': 'late' });
			return 'here';
		};
		await laptop.run();
		await moved;
		await laptop.run();
		expect(laptop.choices).toHaveLength(1);
		expect(server.files()).toMatchObject({ 'Late.md': 'late', 'Note.md': 'h\0' });
		expect(laptop.notes()).toMatchObject({ 'Late.md': 'late', 'Note.md': 'h\0' });
	}));
