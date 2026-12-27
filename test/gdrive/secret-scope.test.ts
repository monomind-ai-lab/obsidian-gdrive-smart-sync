import { expect, test } from 'bun:test';
import { CLIENT_SECRET_ID, REFRESH_TOKEN_ID, secretIds } from '@/gdrive/secret-scope';
import secretScope from '@/shared/secret-scope';

function localStorage(entries: Array<[string, unknown]> = []) {
	const values = new Map(entries);
	return {
		loadLocalStorage: (key: string) => values.get(key),
		saveLocalStorage: (key: string, value: unknown) => void values.set(key, value),
		values,
	};
}

test('a vault makes its scope once and keeps it', () => {
	const app = localStorage();
	const scope = secretScope(app);
	expect(scope).toMatch(/^[a-z0-9]{12}$/u);
	expect(secretScope(app)).toBe(scope);
});

test('a missing or malformed saved scope is replaced', () => {
	const app = localStorage([['gdrive-smart-sync-secret-scope', 'Bad Scope!']]);
	const scope = secretScope(app);
	expect(scope).not.toBe('Bad Scope!');
	expect(app.values.get('gdrive-smart-sync-secret-scope')).toBe(scope);
});

test('secret ids end in the scope and stay valid Obsidian secret ids', () => {
	const ids = secretIds('abc123def456');
	expect(ids).toStrictEqual({
		clientSecret: `${CLIENT_SECRET_ID}-abc123def456`,
		refreshToken: `${REFRESH_TOKEN_ID}-abc123def456`,
	});
	for (const id of Object.values(ids)) expect(id).toMatch(/^[a-z0-9-]+$/u);
});
