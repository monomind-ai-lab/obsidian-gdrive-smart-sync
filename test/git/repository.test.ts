// Repository addresses: what people paste, where the API is, and where a token is made.

import { expect, test } from 'bun:test';
import type { GitHost } from '@/git/repository';
import { apiBase, parseRepository, repositoryUrl, tokenPage } from '@/git/repository';

const parsed = (input: string, picked: GitHost = 'github') => {
	const repository = parseRepository(input, picked);
	return repository && `${repository.host} ${repositoryUrl(repository)}`;
};

test('reads web and clone addresses, and short names on the picked service', () => {
	const notes = 'github https://github.com/me/notes';
	expect(parsed('https://github.com/me/notes')).toBe(notes);
	expect(parsed('  https://github.com/me/notes.git ')).toBe(notes);
	expect(parsed('https://github.com/me/notes/tree/main/Folder?tab=readme#top')).toBe(notes);
	expect(parsed('git@github.com:me/notes.git', 'gitlab')).toBe(notes);
	expect(parsed('ssh://git@github.com/me/notes.git')).toBe(notes);
	expect(parsed('github.com/me/notes')).toBe(notes);
	expect(parsed('me/notes')).toBe(notes);
	expect(parsed('me/notes', 'gitlab')).toBe('gitlab https://gitlab.com/me/notes');
	expect(parsed('me/notes', 'gitea')).toBe('gitea https://codeberg.org/me/notes');
	expect(parsed('me/notes', 'bitbucket')).toBe('bitbucket https://bitbucket.org/me/notes');
});

test('knows public services by address, and uses the picked kind for the rest', () => {
	expect(parsed('https://codeberg.org/me/notes')).toStartWith('gitea ');
	expect(parsed('https://gitlab.com/me/notes')).toStartWith('gitlab ');
	expect(parsed('https://acme.ghe.com/me/notes', 'gitlab')).toStartWith('github ');
	expect(parsed('https://git.example:8443/me/notes', 'gitea')).toBe(
		'gitea https://git.example:8443/me/notes',
	);
});

test('keeps GitLab groups and drops the page after the project', () => {
	expect(parsed('https://gitlab.com/group/team/notes/-/tree/main')).toBe(
		'gitlab https://gitlab.com/group/team/notes',
	);
});

test('refuses anything that is not a repository over https', () => {
	for (const input of [
		'',
		'notes',
		'http://github.com/me/notes',
		'https://github.com/me',
		'https://github.com/me/no tes',
		'https://github.com/me/%zz',
		'https://github.com/m%2Fe/notes',
		'https://[bad/me/notes',
		'file:///me/notes',
	])
		expect(parseRepository(input, 'github')).toBeUndefined();
	expect(parseRepository('https://bitbucket.example/me/notes', 'bitbucket')).toBeUndefined();
});

test('finds the API of each service', () => {
	const base = (host: GitHost, origin: string) => apiBase({ host, origin });
	expect(base('github', 'https://github.com')).toBe('https://api.github.com');
	expect(base('github', 'https://acme.ghe.com')).toBe('https://api.acme.ghe.com');
	expect(base('github', 'https://git.example')).toBe('https://git.example/api/v3');
	expect(base('gitlab', 'https://gitlab.com')).toBe('https://gitlab.com/api/v4');
	expect(base('gitea', 'https://codeberg.org')).toBe('https://codeberg.org/api/v1');
	expect(base('bitbucket', 'https://bitbucket.org')).toBe('https://api.bitbucket.org/2.0');
});

test('opens the page where the service makes tokens', () => {
	const page = (host: GitHost, address?: string) =>
		tokenPage(host, address ? parseRepository(address, host) : undefined, 'Notes');
	expect(page('github')).toStartWith(
		'https://github.com/settings/personal-access-tokens/new?name=Smart+Sync+%28Notes%29',
	);
	expect(page('github')).toContain('contents=write');
	expect(page('github', 'https://acme.ghe.com/me/notes')).toStartWith('https://acme.ghe.com/');
	expect(page('github', 'https://git.example/me/notes')).toStartWith('https://git.example/');
	expect(page('gitlab')).toStartWith('https://gitlab.com/-/user_settings/');
	expect(page('gitea', 'https://git.example/me/notes')).toBe(
		'https://git.example/user/settings/applications',
	);
	expect(page('bitbucket')).toContain('support.atlassian.com');
	expect(page('bitbucket', 'me/notes')).toBe(
		'https://bitbucket.org/me/notes/admin/access-tokens',
	);
});
