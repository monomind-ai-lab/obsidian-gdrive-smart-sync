// The Git module: its role in each mode, where it keeps tokens, and what an export carries.

import type { Command, SettingDefinition } from 'obsidian';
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
	expect(git.transferDefaults).toEqual({
		automatic: false,
		conflicts: 'auto',
		pullDeletesOnDrive: true,
	});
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

test('Push and Pull are there while a repository is used, and never beside another sync', () => {
	const { commands, git, isIdle, runs } = setup();
	const [pull, push] = commands.map(({ checkCallback }) => checkCallback);
	expect(commands.map(({ id }) => id)).toEqual(['pull-from-repository', 'push-to-repository']);
	expect([pull?.(true), push?.(true)]).toEqual([false, false]);
	git.moduleSettings.mode = 'both';
	expect([pull?.(true), push?.(true)]).toEqual([true, true]);
	expect(runs).toHaveLength(0);
	pull?.(false);
	push?.(false);
	expect(runs.splice(0)).toEqual([
		['pull', { needConfirmDeletion: true, pull: true }],
		['push', { needConfirmDeletion: true, push: true }],
	]);
	isIdle(false);
	pull?.(false);
	push?.(false);
	isIdle(true);
	// A mirror strategy would undo what was pulled. Without Drive there is no strategy.
	Object.assign(git.settings, { decider: 'mirrorRemote' });
	pull?.(false);
	expect(runs).toHaveLength(0);
	git.moduleSettings.mode = 'git';
	pull?.(false);
	expect(runs).toHaveLength(1);
});

test('GitHub waits for the user unless that is turned off, and remembers the last push', () => {
	const { app, engine, git, settings } = setup();
	expect(engine.isManual?.()).toBe(true);
	git.moduleSettings.automatic = true;
	expect(engine.isManual?.()).toBe(false);
	const describe = () => {
		const { apply } = settings[0] as unknown as {
			apply: Record<number, (self: unknown) => { items: Array<SettingDefinition> }>;
		};
		const { items } = apply[560](apply[560]);
		return items.find(({ name }) => name === 'Push to GitHub')?.desc;
	};
	expect(describe()).toContain('Not pushed from this device yet.');
	app.saveLocalStorage('gdrive-smart-sync-git-last', { at: 2, pushedAt: 1, skipped: 0 });
	expect(describe()).toContain('Last push from this device');
});

test('the settings page works with this device: its token, last sync and pull', () => {
	const { app, git, runs, secrets, settings } = setup();
	Object.assign(git.moduleSettings, {
		mode: 'both',
		repository: 'https://github.com/me/notes',
	});
	app.saveLocalStorage('gdrive-smart-sync-git-last', { at: Date.now(), skipped: 2 });
	const [{ apply }] = settings;
	const nodes = Object.values(apply as unknown as Record<string, (node: unknown) => unknown>);
	const rows = nodes.flatMap((node) => (node(node) as { items: Array<SettingDefinition> }).items);
	const row = (name: string) => rows.find((item) => item.name === name);
	expect(row('Connection')?.desc).toContain('2');

	let click = () => {};
	const button = {
		onClick: (fn: () => void) => void (click = fn),
		setButtonText: () => button,
	};
	const pull = { addButton: (build: (item: typeof button) => void) => build(button) };
	row('Pull from GitHub')?.render?.(pull as never, undefined as never);
	click();
	expect(runs).toEqual([['pull', { needConfirmDeletion: true, pull: true }]]);

	const inputEl = document.createElement('input');
	const text = {
		getValue: () => inputEl.value,
		inputEl,
		setDisabled: () => text,
		setValue: (value: string) => {
			inputEl.value = value;
			return text;
		},
	};
	const settingEl = document.createElement('div');
	const token = {
		addButton: () => token,
		addText: (build: (item: typeof text) => void) => {
			build(text);
			return token;
		},
		settingEl,
	};
	row('Access token')?.render?.(token as never, undefined as never);
	inputEl.value = 'pasted';
	inputEl.dispatchEvent(new MouseEvent('blur'));
	expect([...secrets.values()]).toEqual(['pasted']);
});

test('Pull in its settings starts a pull, and a sync without a repository is noted', async () => {
	const { app, engine, git, runs, settings } = setup();
	git.moduleSettings.mode = 'both';
	const { apply } = settings[0] as unknown as {
		apply: Record<number, (self: unknown) => { items: Array<SettingDefinition> }>;
	};
	const item = apply[560](apply[560]).items.find(({ name }) => name === 'Pull from GitHub');
	let click = () => {};
	const button = {
		onClick: (callback: () => void) => {
			click = callback;
			return button;
		},
		setButtonText: () => button,
	};
	item?.render?.(
		{ addButton: (add: (shown: typeof button) => void) => add(button) } as never,
		{} as never,
	);
	click();
	expect(runs).toEqual([['pull', { needConfirmDeletion: true, pull: true }]]);
	expect(await engine.run({ isCancelled: () => false, options: {} } as never)).toMatchObject({
		result: 'failed',
	});
	expect(app.loadLocalStorage('gdrive-smart-sync-git-last')).toMatchObject({ skipped: 0 });
});

test('the Push and Pull buttons do what the commands do, and syncs wait for them', () => {
	const { engine, git, runs, settings } = setup();
	expect(engine.isManual?.()).toBe(true);
	git.moduleSettings.automatic = true;
	expect(engine.isManual?.()).toBe(false);

	git.moduleSettings.mode = 'both';
	type Item = { name: string; render: (setting: unknown) => void };
	const tree = settings[0].apply as unknown as Record<
		number,
		(self: unknown) => { items: Array<Item> }
	>;
	const { items } = tree[560](tree[560]);
	for (const name of ['Pull from GitHub', 'Push to GitHub']) {
		const button = {
			onClick: (click: () => void) => click(),
			setButtonText: () => button,
		};
		items
			.find((item) => item.name === name)
			?.render({ addButton: (build: (control: typeof button) => void) => build(button) });
	}
	expect(runs).toMatchObject([
		['pull', { pull: true }],
		['push', { push: true }],
	]);
});

test('how a sync went is kept on this device, with the time of the last push', async () => {
	const { app, engine } = setup();
	app.saveLocalStorage('gdrive-smart-sync-git-last', { at: 1, pushedAt: 1, skipped: 0 });
	expect(await engine.run({ isCancelled: () => false, options: {} } as never)).toEqual({
		error: en.repositoryMissing,
		result: 'failed',
	});
	expect(app.loadLocalStorage('gdrive-smart-sync-git-last')).toMatchObject({
		error: en.repositoryMissing,
		pushedAt: 1,
	});
});
