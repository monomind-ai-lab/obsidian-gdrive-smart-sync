// The Git module: its role in each mode, where it keeps tokens, and what an export carries.

import { fakeApp } from '$/support/plugin-harness';
import translateWith from '$/support/translate';
import { expect, test } from 'bun:test';
import type { SettingEntry } from '@/modules/setting';
import type { SyncEngineEntry } from '@/modules/sync-engine';
import Git from '@/git';
import en from '@/git/i18n';

function setup() {
	const { app, secrets } = fakeApp();
	const engines = new Map<string, SyncEngineEntry>();
	const settings: Array<SettingEntry> = [];
	const cleared: Array<string> = [];
	const git = new Git({
		app,
		dispatch: () => {},
		indexedDB: { getStore: (name: string) => ({ clear: () => void cleared.push(name) }) },
		matchLabel: () => ({ text: '', tooltip: '' }),
		registerSetting: (entry: SettingEntry) => {
			settings.push(entry);
			return () => void settings.pop();
		},
		registerSyncEngine: (id: string, entry: SyncEngineEntry) => {
			engines.set(id, entry);
			return () => void engines.delete(id);
		},
		registerTranslations: () => {},
		translate: translateWith(en),
	} as never);
	Object.assign(git, { settings: {} });
	git.start();
	const engine = engines.get('git');
	if (!engine) throw new Error('Not registered');
	return { app, cleared, engine, engines, git, secrets, settings };
}

test('Google Drive syncs alone until another mode is chosen', async () => {
	const { cleared, engine, engines, git, settings } = setup();
	expect(git.moduleSettings).toMatchObject({ allowPublic: false, mode: 'drive' });
	expect(engine.role()).toBe('off');
	git.moduleSettings.mode = 'git';
	expect(engine.role()).toBe('alone');
	git.moduleSettings.mode = 'both';
	expect(engine.role()).toBe('after');
	expect(engine.destination()).toBeUndefined();
	git.moduleSettings.repository = 'https://github.com/me/notes';
	expect(engine.destination()).toBe('GitHub · me/notes');
	await engine.clearRecords();
	expect(cleared.join(' ')).toMatch(/^git-[a-z0-9]{12}$/u);
	expect(settings).toHaveLength(1);
	git.dispose();
	expect(engines.size + settings.length).toBe(0);
});

test('a token stays with the server it was entered for', async () => {
	const { git, secrets } = setup();
	expect(git.secrets.export()).toEqual({});
	await git.secrets.import({ token: 'no repository yet' });
	expect(secrets.size).toBe(0);
	git.moduleSettings.repository = 'https://github.com/me/notes';
	await git.secrets.import({});
	await git.secrets.import({ token: 'for-github' });
	expect(git.secrets.export()).toEqual({ token: 'for-github' });
	expect([...secrets.keys()].join(' ')).toMatch(
		/^gdrive-smart-sync-git-token-[a-z0-9]+-[a-z0-9]{12}$/u,
	);
	// Another repository there can use it; another server never gets it.
	git.moduleSettings.repository = 'https://github.com/me/other';
	expect(git.secrets.export()).toEqual({ token: 'for-github' });
	git.moduleSettings.repository = 'https://evil.example/me/notes';
	expect(git.secrets.export()).toEqual({});
});

test('Reset to defaults keeps the mode and the repository', () => {
	const { git } = setup();
	Object.assign(git.moduleSettings, {
		conflicts: 'local',
		mode: 'both',
		repository: 'https://github.com/me/notes',
	});
	git.resetSettings();
	expect(git.moduleSettings).toMatchObject({
		conflicts: 'auto',
		mode: 'both',
		repository: 'https://github.com/me/notes',
	});
	expect(git.transferDefaults).toEqual({ conflicts: 'auto' });
});

test('its settings show how the last sync on this device went', () => {
	const { app, settings } = setup();
	app.saveLocalStorage('gdrive-smart-sync-git-last', { at: 1, error: 'Offline', skipped: 0 });
	const tree = settings[0].apply as unknown as Record<
		number,
		(self: unknown) => { items: Array<{ name: string; desc: string }> }
	>;
	const { items } = tree[560](tree[560]);
	expect(items.find(({ name }) => name === 'Connection')?.desc).toContain('Offline');
});
