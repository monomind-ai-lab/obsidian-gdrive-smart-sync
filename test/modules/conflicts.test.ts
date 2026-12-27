// The reminder of files that wait for a choice, and the sync that asks about them.

import type { Command } from 'obsidian';
import { ModalSpy, SettingSpy, button, resetSpies } from '$/support/modal-spies';
import ObsidianMock from '$/support/obsidian-mock';
import translateWith from '$/support/translate';
import { beforeEach, expect, mock, test } from 'bun:test';
import type { SyncOptions, SyncTerminateReason } from '@/modules/sync';
import en from '@/en';
import { ref } from '@/shared/reactive';

class NoticeSpy {
	static shown: Array<NoticeSpy> = [];
	hidden = false;
	readonly el = document.createElement('div');
	constructor(
		message: string | DocumentFragment,
		readonly duration?: number,
	) {
		this.el.append(message);
		NoticeSpy.shown.push(this);
	}
	hide() {
		this.hidden = true;
	}
}
void mock.module('obsidian', () => ({
	...ObsidianMock,
	Modal: ModalSpy,
	Notice: NoticeSpy,
	Setting: SettingSpy,
}));
const { default: Conflicts } = await import('@/modules/conflicts');

beforeEach(() => {
	resetSpies();
	NoticeSpy.shown = [];
});

type Listener = (payload?: unknown) => void;
const file = (by: 'backend' | 'engine' = 'backend') => ({ by, strategy: 's', version: 'v' });

function setup({
	manual = false,
	role,
	settings = {},
	sync = () => {},
	waiting = {},
}: {
	manual?: boolean;
	role?: string;
	settings?: Record<string, unknown>;
	/** What happens while the sync for choosing runs. */
	sync?: (dispatch: (event: string, payload?: unknown) => void) => void;
	waiting?: Record<string, ReturnType<typeof file>>;
} = {}) {
	const listeners = new Map<string, Set<Listener>>();
	const dispatched: Array<[string, unknown]> = [];
	const dispatch = (event: string, payload?: unknown) => {
		dispatched.push([event, payload]);
		for (const listener of listeners.get(event) ?? []) listener(payload);
	};
	const commands: Array<Command> = [];
	const runs: Array<[string, SyncOptions | undefined]> = [];
	const result: { current: SyncTerminateReason } = { current: { result: 'completed' } };
	const isIdle = ref(true);
	const state = { decider: 'bidirectional', waitingConflicts: waiting, ...settings };
	const ready: Array<() => void> = [];
	const module = new Conflicts({
		addCommand: (command: Command) => commands.push(command),
		app: { workspace: { onLayoutReady: (callback: () => void) => ready.push(callback) } },
		dispatch,
		executeSync: (trigger: string, options?: SyncOptions) => {
			runs.push([trigger, options]);
			dispatch('syncStarted', { trigger });
			sync(dispatch);
			dispatch('syncTerminated', result.current);
			return Promise.resolve(result.current);
		},
		getSyncEngine: () => role && { isManual: () => manual, role: () => role },
		isIdle,
		on: (event: string, listener: Listener) => {
			const set = listeners.get(event) ?? new Set();
			listeners.set(event, set.add(listener));
			return () => void set.delete(listener);
		},
		translate: translateWith(en),
	} as never);
	Object.assign(module, { settings: state });
	module.start();
	const synced = (trigger: string) => {
		dispatch('syncStarted', { trigger });
		dispatch('syncTerminated', { result: 'completed' });
	};
	const answers = () =>
		dispatched.filter(([event]) => event === 'conflictChosen').map(([, answer]) => answer);
	const open = () => NoticeSpy.shown.filter(({ hidden }) => !hidden);
	const texts = () => NoticeSpy.shown.map(({ el }) => el.textContent);
	return {
		answers,
		command: commands[0],
		dispatch,
		isIdle,
		module,
		open,
		ready: () => ready.forEach((callback) => callback()),
		result,
		runs,
		synced,
		texts,
		waiting,
	};
}

const question = {
	here: { size: 1 },
	key: 'a.md',
	merged: false,
	more: false,
	there: { size: 2 },
};

test('a reminder stays on the screen, and comes back only for new files or when asked', () => {
	const { open, synced, texts, waiting } = setup();
	synced('interval');
	expect(open()).toHaveLength(0);
	waiting['a.md'] = file();
	synced('interval');
	expect(open()).toHaveLength(1);
	expect(open()[0].duration).toBe(0);
	expect(open()[0].el.textContent).toBe('1 file needs your choiceChoose');
	synced('interval');
	expect(NoticeSpy.shown).toHaveLength(1);
	synced('manual');
	expect(NoticeSpy.shown).toHaveLength(2);
	expect(open()).toHaveLength(1);
	waiting['b.md'] = file();
	synced('preview');
	expect(NoticeSpy.shown).toHaveLength(2);
	synced('interval');
	expect(texts().at(-1)).toBe('2 files need your choiceChoose');
	// Settled on another device: the reminder goes by itself.
	for (const key of Object.keys(waiting)) delete waiting[key];
	synced('interval');
	expect(open()).toHaveLength(0);
});

test('Obsidian starting reminds of what still waits', () => {
	const { open, ready, module } = setup({ waiting: { 'a.md': file() } });
	expect(open()).toHaveLength(0);
	ready();
	expect(open()).toHaveLength(1);
	module.dispose();
	expect(open()).toHaveLength(0);
});

test('the reminder starts a sync that asks, and what is put off again does not nag', async () => {
	const { answers, open, ready, runs } = setup({
		sync: (dispatch) => {
			dispatch('requestConflictChoice', question);
			void button('Decide later').click();
		},
		waiting: { 'a.md': file() },
	});
	ready();
	open()[0].el.querySelector('button')?.click();
	await Bun.sleep(1);
	expect(runs).toStrictEqual([['choose', { choose: true }]]);
	expect(answers()).toStrictEqual([{ choice: 'later', forAll: false }]);
	expect(open().map(({ el }) => el.textContent)).toStrictEqual(['Getting both versions.']);
});

test('a stopped sync closes the open question', () => {
	const { answers, dispatch } = setup();
	dispatch('syncStarted', { trigger: 'choose' });
	dispatch('requestConflictChoice', question);
	dispatch('syncTerminated', { result: 'cancelled' });
	expect(answers()).toStrictEqual([{ choice: 'later', forAll: false }]);
});

test('the command shows only while files wait and no sync runs', async () => {
	const { command, isIdle, module, runs, texts, waiting } = setup();
	expect(command.checkCallback?.(true)).toBe(false);
	waiting['a.md'] = file();
	expect(command.checkCallback?.(true)).toBe(true);
	expect(runs).toHaveLength(0);
	command.checkCallback?.(false);
	expect(runs).toHaveLength(1);
	isIdle(false);
	expect(command.checkCallback?.(true)).toBe(false);
	await module.root.chooseVersions();
	expect(texts().at(-1)).toBe('A sync is running. Choose again when it is done.');
	expect(runs).toHaveLength(1);
});

test('says so when nothing is left to choose, unless the sync failed', async () => {
	const waiting: Record<string, ReturnType<typeof file>> = { 'a.md': file() };
	const { module, result, texts } = setup({ sync: () => delete waiting['a.md'], waiting });
	await module.root.chooseVersions();
	expect(texts().at(-1)).toBe('Nothing is left to choose.');
	result.current = { error: 'offline', result: 'failed' };
	await module.root.chooseVersions();
	expect(texts().at(-1)).toBe('Getting both versions.');
});

test('files a backup held back are pulled in to choose, never under a mirror strategy', async () => {
	const waiting = { 'a.md': file('engine') };
	const after = setup({ role: 'after', waiting });
	await after.module.root.chooseVersions();
	expect(after.runs).toStrictEqual([['choose', { choose: true, pull: true }]]);
	const alone = setup({ role: 'alone', waiting });
	await alone.module.root.chooseVersions();
	expect(alone.runs).toStrictEqual([['choose', { choose: true }]]);
	// Without Drive there is no strategy, and choosing must not push the rest of the vault.
	const manual = setup({
		manual: true,
		role: 'alone',
		settings: { decider: 'mirrorLocal' },
		waiting,
	});
	await manual.module.root.chooseVersions();
	expect(manual.runs).toStrictEqual([['choose', { choose: true, pull: true }]]);
	const drive = setup({ role: 'after', waiting: { 'a.md': file() } });
	await drive.module.root.chooseVersions();
	expect(drive.runs).toStrictEqual([['choose', { choose: true }]]);
	const mirror = setup({ role: 'after', settings: { decider: 'mirrorLocal' }, waiting });
	await mirror.module.root.chooseVersions();
	expect(mirror.runs).toStrictEqual([]);
	expect(mirror.texts().at(-1)).toContain('Bidirectional');
});
