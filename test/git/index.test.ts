// The Git module: its role in each mode, where it keeps tokens, and what an export carries.

import type { Command } from 'obsidian';
import { fakeApp } from '$/support/plugin-harness';
import translateWith from '$/support/translate';
import { expect, test } from 'bun:test';
import type { SettingEntry } from '@/modules/setting';
import type { SyncEngineEntry } from '@/modules/sync-engine';
import Git from '@/git';
import en from '@/git/i18n';
import { ref } from '@/shared/reactive';

function setup() {
	const { app, secrets } = fakeApp();
	const engines = new Map<string, SyncEngineEntry>();
	const settings: Array<SettingEntry> = [];
	const cleared: Array<string> = [];
	const commands: Array<Command> = [];
	const runs: Array<unknown> = [];
	const isIdle = ref(true);
	const git = new Git({
		addCommand: (command: Command) => commands.push(command),
		app,
		dispatch: () => {},
		executeSync: (...args: Array<unknown>) => runs.push(args),
		indexedDB: { getStore: (name: string) => ({ clear: () => void cleared.push(name) }) },
		isIdle,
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
	Object.assign(git, {
		settings: { confirmDeleteInAutoSync: true, decider: 'bidirectional' },
	});
	git.start();
	const engine = engines.get('git');
	if (!engine) throw new Error('Not registered');
	return { app, cleared, commands, engine, engines, git, isIdle, runs, secrets, settings };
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

test('the pull command is there only with both syncs, and never beside another sync', () => {
	const { commands, git, isIdle, runs } = setup();
	const [{ checkCallback }] = commands;
	expect(checkCallback?.(true)).toBe(false);
	git.moduleSettings.mode = 'git';
	expect(checkCallback?.(true)).toBe(false);
	git.moduleSettings.mode = 'both';
	expect(checkCallback?.(true)).toBe(true);
	expect(runs).toHaveLength(0);
	checkCallback?.(false);
	expect(runs).toEqual([['pull', { needConfirmDeletion: true, pull: true }]]);
	isIdle(false);
	checkCallback?.(false);
	isIdle(true);
	// A mirror strategy would undo what was pulled.
	Object.assign(git.settings, { decider: 'mirrorRemote' });
	checkCallback?.(false);
	expect(runs).toHaveLength(1);
});
