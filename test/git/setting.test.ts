// The settings of the sync modes and of the Git host, rendered on real DOM nodes.

import type { SettingDefinition, SettingDefinitionGroup } from 'obsidian';
import ObsidianMock from '$/support/obsidian-mock';
import translateWith from '$/support/translate';
import { beforeEach, expect, mock, test } from 'bun:test';
import type { LastGitSync } from '@/git/git-sync';
import type { Repository } from '@/git/repository';
import type { GitSettings } from '@/git/setting';

const notices: Array<string> = [];
void mock.module('obsidian', () => ({
	...ObsidianMock,
	Notice: function Notice(message: string) {
		notices.push(message);
	},
}));

const { default: gitSetting } = await import('@/git/setting');
const { default: en } = await import('@/git/i18n');
const { parseRepository, repositoryUrl } = await import('@/git/repository');

beforeEach(() => void (notices.length = 0));

/** The parts of Obsidian's Setting that the rows use. */
function fakeSetting() {
	const settingEl = document.createElement('div');
	const nameEl = settingEl.createDiv();
	const descEl = settingEl.createDiv();
	const inputEl = settingEl.createEl('input');
	const options: Array<string> = [];
	const handlers = {
		change: (_value: never) => {},
		click: (): unknown => undefined,
	};
	/** Obsidian's components return themselves, so calls can be chained. */
	const chained =
		<A extends Array<never>>(fn: (...args: A) => void) =>
		(...args: A): unknown => {
			fn(...args);
			return control;
		};
	const control = {
		addOption: chained((key: string) => void options.push(key)),
		disabled: false,
		getValue: () => inputEl.value,
		inputEl,
		onChange: chained((fn: typeof handlers.change) => void (handlers.change = fn)),
		onClick: chained((fn: typeof handlers.click) => void (handlers.click = fn)),
		setButtonText: chained(() => {}),
		setDisabled: chained((disabled: boolean) => void (control.disabled = disabled)),
		setPlaceholder: chained(() => {}),
		setValue: chained((value: string | boolean) => void (inputEl.value = String(value))),
	};
	const add = (build: (item: typeof control) => void) => {
		build(control);
		return setting;
	};
	const setting: Record<string, unknown> = {
		addButton: add,
		addDropdown: add,
		addText: add,
		addToggle: add,
		descEl,
		nameEl,
		settingEl,
	};
	return {
		change: (value: unknown) => handlers.change(value as never),
		click: () => handlers.click(),
		control,
		options,
		setting: setting as { settingEl: HTMLElement },
		type: (value: string) => {
			inputEl.value = value;
			inputEl.dispatchEvent(new MouseEvent('blur'));
		},
	};
}

function setup(overrides: Partial<GitSettings> = {}, last?: LastGitSync) {
	const settings: GitSettings = {
		allowPublic: false,
		automatic: false,
		branch: '',
		conflicts: 'auto',
		host: 'github',
		mode: 'git',
		pullDeletesOnDrive: true,
		repository: 'https://github.com/me/notes',
		...overrides,
	};
	const tokens = new Map<string, string>();
	const calls = { forgotten: 0, pulled: 0, pushed: 0, redrawn: 0, rerendered: 0, saved: 0 };
	let check = () => Promise.resolve({ isPrivate: true });
	const tree = gitSetting({
		app: { vault: { getName: () => 'Notes' } } as never,
		check: () => check(),
		forgetChecks: () => void calls.forgotten++,
		getLast: () => last,
		getRepository: () => parseRepository(settings.repository, settings.host),
		getToken: (repository: Repository) => tokens.get(repositoryUrl(repository)) ?? '',
		matchLabel: () => ({ text: 'Match', tooltip: 'Match' }),
		pull: () => void calls.pulled++,
		push: () => void calls.pushed++,
		refreshSettingTab: () => void calls.redrawn++,
		rerenderSettingTab: () => void calls.rerendered++,
		saveSettings: () => Promise.resolve(void calls.saved++),
		setToken: (repository: Repository, token: string) =>
			void tokens.set(repositoryUrl(repository), token),
		settings,
		translate: translateWith(en),
	}) as unknown as Record<number, (self: unknown) => SettingDefinitionGroup>;
	const groups = Object.values(tree).map((node) => node(node));
	const [modes, git] = groups as Array<
		SettingDefinitionGroup & { heading: string; items: Array<SettingDefinition> }
	>;
	const row = (name: string) => {
		const item = [...modes.items, ...git.items].find((definition) => definition.name === name);
		if (!item) throw new Error(`No setting named ${name}`);
		const harness = fakeSetting();
		item.render?.(harness.setting as never, undefined as never);
		return { ...harness, item };
	};
	const isShown = (item: { visible?: unknown }) =>
		typeof item.visible === 'function' ? (item.visible as () => boolean)() : true;
	return {
		calls,
		git,
		isShown,
		modes,
		row,
		setCheck: (next: typeof check) => void (check = next),
		settings,
		tokens,
	};
}

test('offers the three modes, and shows the repository only when one is used', () => {
	const { calls, git, isShown, modes, row, settings } = setup({ mode: 'drive' });
	expect(modes.items.map(({ name }) => name)).toEqual([
		'Google Drive (recommended)',
		'GitHub',
		'Google Drive and GitHub',
	]);
	expect(git.heading).toBe('GitHub');
	expect(isShown(git)).toBe(false);
	const both = row('Google Drive and GitHub');
	both.setting.settingEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	expect(settings.mode).toBe('both');
	expect(isShown(git)).toBe(true);
	expect(calls).toMatchObject({ forgotten: 1, pulled: 0, pushed: 0, redrawn: 1, saved: 1 });
	const pull = row('Pull from GitHub');
	expect(isShown(pull.item)).toBe(true);
	pull.click();
	expect(calls.pulled).toBe(1);
	// A backup never changes the vault, so it has no conflicts to settle.
	expect(isShown(row('Conflicts').item)).toBe(false);
	row('Push to GitHub').click();
	expect(calls.pushed).toBe(1);
	settings.mode = 'git';
	expect(isShown(pull.item)).toBe(true);
	expect(isShown(row('Conflicts').item)).toBe(true);
});

test('syncing with GitHub automatically is a choice, off at first', () => {
	const { calls, row, settings } = setup();
	const { change, control } = row('Sync with GitHub automatically');
	expect(control.inputEl.value).toBe('false');
	change(true);
	expect(settings.automatic).toBe(true);
	expect(calls).toMatchObject({ rerendered: 1, saved: 1 });
});

test('a pasted address picks the service and is saved in its short form', () => {
	const { calls, row, settings } = setup({ repository: '' });
	const { control, type } = row('Repository');
	type('https://codeberg.org/me/notes.git');
	expect(settings).toMatchObject({
		host: 'gitea',
		repository: 'https://codeberg.org/me/notes',
	});
	expect(control.inputEl.value).toBe('https://codeberg.org/me/notes');
	expect(calls.saved).toBe(1);
	type('https://codeberg.org/me/notes');
	expect(calls.saved).toBe(1);
});

test('an address that is no repository is marked and explained', () => {
	const { row, settings } = setup();
	const { control, type } = row('Repository');
	const isMarked = () => control.inputEl.classList.contains('smart-sync-invalid-input');
	expect(isMarked()).toBe(false);
	type('http://github.com/me/notes');
	expect(isMarked()).toBe(true);
	expect(notices).toEqual([en.repositoryInvalid]);
	expect(settings.repository).toBe('http://github.com/me/notes');
	type('');
	expect(isMarked()).toBe(false);
	expect(notices).toHaveLength(1);
});

test('the token is hidden, trimmed, and needs a repository first', () => {
	const { calls, row, settings, tokens } = setup();
	const { control, type } = row('Access token');
	expect(control.inputEl.type).toBe('password');
	type(' secret ');
	type('secret');
	expect([...tokens]).toEqual([['https://github.com/me/notes', 'secret']]);
	expect(calls.forgotten).toBe(1);
	expect(calls.saved).toBe(0);
	settings.repository = '';
	const empty = row('Access token');
	expect(empty.control.disabled).toBe(true);
	empty.type('lost');
	expect(tokens.size).toBe(1);
});

test('the button opens the page where the service makes tokens', () => {
	const opened: Array<unknown> = [];
	const { open } = window;
	window.open = ((url: string) => void opened.push(url)) as never;
	try {
		setup({ host: 'gitlab', repository: '' }).row('Access token').click();
	} finally {
		window.open = open;
	}
	expect(opened).toEqual([expect.stringContaining('https://gitlab.com/-/user_settings/')]);
});

test('service, branch, conflicts and public repositories save what is chosen', () => {
	const { calls, row, settings } = setup();
	const service = row('Service');
	expect(service.options).toEqual(['github', 'gitlab', 'gitea', 'bitbucket']);
	service.change('gitlab');
	row('Branch').type(' vault ');
	row('Branch').type('vault');
	const conflicts = row('Conflicts');
	expect(conflicts.options).toEqual(['auto', 'keep-both', 'local', 'remote']);
	conflicts.change('keep-both');
	row('Allow a public repository').change(true);
	expect(settings).toMatchObject({
		allowPublic: true,
		branch: 'vault',
		conflicts: 'keep-both',
		host: 'gitlab',
	});
	expect(calls.saved).toBe(4);
	expect(calls.forgotten).toBe(3);
});

test('whether pulled deletions go from Drive too can be turned off', () => {
	const { calls, row, settings } = setup({ mode: 'both' });
	row('Pulled deletions also apply to Google Drive').change(false);
	expect(settings.pullDeletesOnDrive).toBe(false);
	expect(calls.saved).toBe(1);
});

test('the test button says whether the repository is private, or what is wrong', async () => {
	const { row, setCheck } = setup();
	const { click, control } = row('Connection');
	await click();
	expect(notices.at(-1)).toContain('a private repository');
	setCheck(() => Promise.resolve({ isPrivate: false }));
	await click();
	expect(notices.at(-1)).toContain('is public');
	setCheck(() => Promise.reject(new Error('Bad token')));
	await click();
	expect(notices.at(-1)).toBe('Bad token');
	expect(control.disabled).toBe(false);
});

test('the connection row tells how the last sync went', () => {
	const text = (last?: LastGitSync) => setup({}, last).row('Connection').item.desc;
	const at = Date.UTC(2026, 11, 26);
	expect(text()).toBe(en.gitConnectionNever);
	expect(text({ at, skipped: 0 })).toMatch(/^Last synced at .+\.$/u);
	expect(text({ at, skipped: 1 })).toContain('Left out 1 file, ');
	expect(text({ at, skipped: 2 })).toContain('Left out 2 files, ');
	expect(text({ at, error: 'Offline', skipped: 0 })).toContain(': Offline');
});
