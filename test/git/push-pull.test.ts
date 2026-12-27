// What Push and Pull say, and that each goes one way only.

import ObsidianMock from '$/support/obsidian-mock';
import { beforeEach, expect, mock, test } from 'bun:test';
import { requestUrl, withFetch } from './engine/request-url';
import GitHubServer from './github-server';

const notices: Array<string> = [];
void mock.module('obsidian', () => ({
	...ObsidianMock,
	Notice: function Notice(message: string) {
		notices.push(message);
	},
	requestUrl,
}));
const { default: createDevice } = await import('./device');

let server: GitHubServer;
const online = (fn: () => Promise<void>) => withFetch(server.handle, fn);

beforeEach(() => {
	server = new GitHubServer();
	notices.length = 0;
});

test('a push says what is left to pull', () =>
	online(async () => {
		const laptop = createDevice({ mode: 'both' });
		for (const name of ['One.md', 'Two.md', 'Three.md']) laptop.vault.put(name, name);
		expect(await laptop.run({ push: true })).toEqual({ result: 'completed' });
		expect(notices.splice(0)).toEqual(['Pushed 3 changes to GitHub.']);
		await server.push({ 'New.md': 'there', 'One.md': 'edited there', 'Two.md': undefined });
		laptop.vault.put('Three.md', 'edited here');
		expect(await laptop.run({ push: true })).toEqual({ result: 'completed' });
		expect(notices.splice(0)).toEqual([
			'Pushed 1 change to GitHub. 3 changes on GitHub can be pulled.',
		]);
		// Said again until they are pulled, though there is nothing left to push.
		expect(await laptop.run({ push: true })).toEqual({ result: 'noop' });
		expect(notices.splice(0)).toEqual(['3 changes on GitHub can be pulled.']);
		await laptop.run({ pull: true });
		notices.length = 0;
		expect(await laptop.run({ push: true })).toEqual({ result: 'noop' });
		expect(notices).toEqual(['Nothing new to push to GitHub.']);
	}));

for (const mode of ['both', 'git'] as const)
	test(`a pull commits nothing, and the next push sends what it merged (${mode})`, () =>
		online(async () => {
			const laptop = createDevice({ automatic: false, mode });
			laptop.vault.put('Both.md', 'a\nb\nc\nd\ne\n');
			laptop.vault.put('Clash.md', 'start');
			laptop.vault.put('Mine.md', 'start');
			laptop.vault.put('Old.md', 'one\ntwo\nthree\nfour\nfive\nsix\n');
			await laptop.run({ push: true });
			await server.push({
				'Both.md': 'a\nb\nc\nd\nE\n',
				'Clash.md': 'there',
				'Mine.md': 'there',
				'New.md': 'one\ntwo\nthree\nfour\nfive\nsix\n',
				'Old.md': undefined,
			});
			laptop.vault.put('Both.md', 'A\nb\nc\nd\ne\n');
			laptop.vault.put('Clash.md', 'here');
			laptop.vault.put('Mine.md', 'here');
			laptop.vault.put('Old.md', 'ONE\ntwo\nthree\nfour\nfive\nsix\n');
			laptop.answers.conflict = ({ key }) => (key === 'Mine.md' ? 'here' : 'both');
			const commits = server.commits.size;
			const there = server.files();
			expect(await laptop.run({ pull: true })).toEqual({ result: 'completed' });
			expect(server.commits.size).toBe(commits);
			expect(server.files()).toEqual(there);
			const notes = laptop.notes();
			expect(notes['Both.md']).toBe('A\nb\nc\nd\nE\n');
			expect(notes['Mine.md']).toBe('here');
			expect(notes['New.md']).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\n');
			expect(Object.values(notes)).toContain('there');

			const asked = laptop.choices.length;
			expect(await laptop.run({ push: true })).toEqual({ result: 'completed' });
			expect(server.commits.size).toBe(commits + 1);
			expect(server.files()).toMatchObject(notes);
			expect(server.files()['Old.md']).toBeUndefined();
			expect(laptop.notes()).toEqual(notes);
			// Settled in the pull, so neither asks again.
			await laptop.run({ pull: true });
			expect(laptop.choices).toHaveLength(asked);
			expect(laptop.waiting()).toEqual([]);
		}));
