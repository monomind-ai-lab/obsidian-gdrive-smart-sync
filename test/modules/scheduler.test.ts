import ObsidianMock from '$/support/obsidian-mock';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';

void mock.module('obsidian', () => ObsidianMock);
const { default: Scheduler } = await import('@/modules/scheduler');
const { ref } = await import('@/shared/reactive');

// Timers are captured instead of run, so each test fires them when it wants.
type Timer = { callback: () => void; delay: number; repeat: boolean };
let timers: Array<Timer> = [];
const real = {
	clearInterval: globalThis.clearInterval,
	clearTimeout: globalThis.clearTimeout,
	setInterval: globalThis.setInterval,
	setTimeout: globalThis.setTimeout,
};
const realDocument = globalThis.document;
const listeners = new Map<string, () => void>();
const workspaceEvents = new Map<string, (...args: Array<never>) => void>();
let hidden = false;

beforeEach(() => {
	timers = [];
	listeners.clear();
	hidden = false;
	Object.assign(globalThis, {
		// Browsers hand out timer ids from 1; the scheduler treats 0 as no timer.
		clearInterval: (id: number) => void (timers[id - 1] = undefined as never),
		clearTimeout: (id: number) => void (timers[id - 1] = undefined as never),
		document: {
			addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
			get hidden() {
				return hidden;
			},
			removeEventListener: (name: string) => listeners.delete(name),
		},
		setInterval: (callback: () => void, delay: number) =>
			timers.push({ callback, delay, repeat: true }),
		setTimeout: (callback: () => void, delay: number) =>
			timers.push({ callback, delay, repeat: false }),
	});
	globalThis.addEventListener = ((name: string, fn: () => void) =>
		listeners.set(name, fn)) as never;
	globalThis.removeEventListener = ((name: string) => listeners.delete(name)) as never;
});

afterEach(() => {
	Object.assign(globalThis, real);
	// The preload installs a DOM that later test files need.
	globalThis.document = realDocument;
});

const flush = () =>
	new Promise((resolve) => {
		real.setTimeout(resolve, 0);
	});

function scheduler(
	settings: Record<string, unknown> = {},
	waitsForUser = () => false,
	isConnected = () => true,
) {
	const logs: Array<string> = [];
	const runs: Array<{ trigger: string; options?: unknown }> = [];
	const isIdle = ref(true);
	const syncStage = ref<string>('none');
	const instance = new Scheduler({
		app: {
			vault: { on: () => ({}) },
			workspace: {
				on: (name: string, fn: (...args: Array<never>) => void) => {
					workspaceEvents.set(name, fn);
					return {};
				},
				onLayoutReady: (fn: () => void) => fn(),
			},
		},
		dispatch: (event: string, payload: string) => {
			if (event === 'logGeneral') logs.push(payload);
		},
		executeSync: (trigger: string, options?: unknown) => {
			runs.push({ options, trigger });
			isIdle(true);
			return Promise.resolve({ result: 'completed' });
		},
		isConnected,
		isIdle,
		reduceTriggers: (triggers: Array<string>) => ({ trigger: triggers.join('+') }),
		registerEvent: () => {},
		saveSettings: () => Promise.resolve(),
		syncStage,
		waitsForUser,
	} as never);
	Object.assign(instance, {
		settings: {
			automaticSyncPaused: false,
			avoidAutoSyncWhenOffline: false,
			exclusionRules: [{ caseSensitive: false, expr: '.trash' }],
			inclusionRules: [],
			realtimeSync: { enabled: true, value: 5000 },
			scheduledSync: { enabled: true, value: 60_000 },
			startupSync: { enabled: true, value: 1000 },
			syncOnFileOpen: true,
			syncOnLeave: true,
			syncTiming: 'custom',
			...settings,
		},
	});
	const change = (path: string, old?: string) =>
		(
			instance as unknown as { onChange: (file: { path: string }, old?: string) => void }
		).onChange({ path }, old);
	return { change, instance, isIdle, logs, runs, syncStage };
}

test('a paused device skips automatic syncs but runs manual ones', async () => {
	const { instance, logs, runs } = scheduler({ automaticSyncPaused: true });
	expect(await instance.root.requestSync('interval')).toStrictEqual({ result: 'cancelled' });
	expect(logs[0]).toContain('paused');
	expect(await instance.root.requestSync('manual')).toStrictEqual({ result: 'completed' });
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['manual']);
});

test('an engine that syncs alone and waits for the user gets no automatic syncs', async () => {
	let waits = true;
	const { instance, runs } = scheduler({}, () => waits);
	expect(await instance.root.requestSync('interval')).toStrictEqual({ result: 'cancelled' });
	await instance.root.requestSync('manual');
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['manual']);
	waits = false;
	await instance.root.requestSync('interval');
	expect(runs).toHaveLength(2);
});

test('resuming lets automatic syncs run again', async () => {
	const { instance, runs } = scheduler({ automaticSyncPaused: true });
	instance.root.setAutomaticSyncPaused(false);
	await instance.root.requestSync('interval');
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['interval']);
});

test('offline, automatic syncs are skipped when asked to, manual ones are not', async () => {
	const onLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');
	Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	try {
		const { instance, runs } = scheduler({ avoidAutoSyncWhenOffline: true });
		expect(await instance.root.requestSync('interval')).toStrictEqual({
			error: 'Device is offline.',
			result: 'failed',
		});
		await instance.root.requestSync('manual');
		expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['manual']);
	} finally {
		if (onLine) Object.defineProperty(navigator, 'onLine', onLine);
		else delete (navigator as { onLine?: boolean }).onLine;
	}
});

test('startup sync runs after its delay, then the schedule starts', async () => {
	const { instance, runs } = scheduler();
	instance.start();
	const startup = timers.find((timer) => !timer.repeat);
	expect(startup?.delay).toBe(1000);
	expect(timers.some((timer) => timer?.repeat)).toBe(false);
	startup?.callback();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['startup']);
	await flush();
	const schedule = timers.find((timer) => timer?.repeat);
	expect(schedule?.delay).toBe(60_000);
	schedule?.callback();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['startup', 'interval']);
	instance.dispose();
});

test('without a startup sync the schedule starts at once', () => {
	const { instance } = scheduler({ startupSync: { enabled: false, value: 0 } });
	instance.start();
	expect(timers.filter((timer) => timer?.repeat).map((timer) => timer.delay)).toStrictEqual([
		60_000,
	]);
	instance.dispose();
});

test('a change schedules a realtime sync; excluded paths do not', async () => {
	const { change, runs } = scheduler();
	change('.trash/old.md');
	expect(timers).toHaveLength(0);
	change('notes/a.md');
	change('notes/b.md');
	// A second change restarts the delay instead of adding a sync.
	const pending = timers.filter(Boolean);
	expect(pending).toHaveLength(1);
	expect(pending[0]?.delay).toBe(5000);
	pending[0]?.callback();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['realtime']);
});

test('moving a file out of an excluded folder counts as a change', () => {
	const { change } = scheduler();
	change('notes/a.md', '.trash/a.md');
	expect(timers.filter(Boolean)).toHaveLength(1);
});

test('changes made by a running sync are ignored', () => {
	const { change, syncStage } = scheduler();
	syncStage('executing');
	change('notes/a.md');
	expect(timers).toHaveLength(0);
});

test('leaving Obsidian syncs once when there are local changes', async () => {
	const { change, instance, runs } = scheduler({ realtimeSync: { enabled: false, value: 0 } });
	instance.start();
	listeners.get('blur')?.();
	await flush();
	expect(runs).toHaveLength(0);
	change('notes/a.md');
	listeners.get('blur')?.();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['leave']);
	// Coming back and leaving again right away does not sync again.
	change('notes/b.md');
	hidden = true;
	listeners.get('visibilitychange')?.();
	await flush();
	expect(runs).toHaveLength(1);
	instance.dispose();
	expect(listeners.size).toBe(0);
});

test('requests made while a sync runs are merged into one', async () => {
	const { instance, isIdle, runs } = scheduler();
	isIdle(false);
	const first = instance.root.requestSync('interval');
	const second = instance.root.requestSync('realtime');
	isIdle(true);
	expect(await first).toStrictEqual({ result: 'completed' });
	expect(await second).toStrictEqual({ result: 'completed' });
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['interval+realtime']);
});

test('closing the plugin cancels waiting requests', async () => {
	const { instance, isIdle } = scheduler();
	isIdle(false);
	const waiting = instance.root.requestSync('interval');
	instance.dispose();
	expect(await waiting).toStrictEqual({ result: 'cancelled' });
});

test('opening a note syncs just that note, at most every 30 s and every 2 min per note', () => {
	const now = Date.now;
	let clock = 1_000_000;
	Date.now = () => clock;
	try {
		const { instance, runs } = scheduler();
		instance.start();
		const open = (path?: string) =>
			workspaceEvents.get('file-open')?.((path === undefined ? path : { path }) as never);
		open('notes/a.md');
		expect(runs).toStrictEqual([{ options: { only: 'notes/a.md' }, trigger: 'fileOpen' }]);
		clock += 10_000;
		open('notes/b.md');
		expect(runs).toHaveLength(1);
		clock += 30_000;
		open('notes/a.md');
		expect(runs).toHaveLength(1);
		open('notes/b.md');
		expect(runs).toHaveLength(2);
		clock += 120_000;
		open('notes/a.md');
		expect(runs).toHaveLength(3);
		// Closing the last note opens nothing.
		open();
		expect(runs).toHaveLength(3);
		instance.dispose();
	} finally {
		Date.now = now;
	}
});

test('no sync on open while paused, busy, offline, excluded, or turned off', () => {
	const cases: Array<[Record<string, unknown>, string, boolean?]> = [
		[{ automaticSyncPaused: true }, 'notes/a.md'],
		[{ syncOnFileOpen: false }, 'notes/a.md'],
		[{}, '.trash/a.md'],
		[{}, 'notes/a.md', true],
	];
	for (const [settings, path, busy] of cases) {
		const { instance, isIdle, runs } = scheduler(settings);
		instance.start();
		if (busy) isIdle(false);
		workspaceEvents.get('file-open')?.({ path } as never);
		expect(runs).toStrictEqual([]);
		instance.dispose();
	}
	const onLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');
	Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
	try {
		const { instance, runs } = scheduler();
		instance.start();
		workspaceEvents.get('file-open')?.({ path: 'notes/a.md' } as never);
		expect(runs).toStrictEqual([]);
		instance.dispose();
	} finally {
		if (onLine) Object.defineProperty(navigator, 'onLine', onLine);
		else delete (navigator as { onLine?: boolean }).onLine;
	}
});

const timing = (syncTiming: string, more: Record<string, unknown> = {}) =>
	scheduler({ syncTiming, ...more });

test('with manual syncs nothing starts by itself', async () => {
	const { change, instance, runs } = timing('manual');
	instance.start();
	expect(timers.filter(Boolean)).toStrictEqual([]);
	change('notes/a.md');
	expect(timers.filter(Boolean)).toStrictEqual([]);
	listeners.get('blur')?.();
	listeners.get('visibilitychange')?.();
	workspaceEvents.get('file-open')?.({ path: 'notes/a.md' } as never);
	expect(await instance.root.requestSync('interval')).toStrictEqual({ result: 'cancelled' });
	expect(runs).toStrictEqual([]);
	await instance.root.requestSync('manual');
	expect(runs).toHaveLength(1);
	instance.dispose();
});

test('with an interval only the interval starts a sync', async () => {
	const { change, instance, runs } = timing('interval', {
		lastSync: { at: Date.now(), result: 'completed' },
		scheduledSync: { enabled: false, value: 60_000 },
	});
	instance.start();
	expect(timers.filter((timer) => timer?.repeat).map(({ delay }) => delay)).toStrictEqual([
		60_000,
	]);
	// It synced just now, so opening Obsidian does not sync again.
	timers.find((timer) => timer && !timer.repeat)?.callback();
	change('notes/a.md');
	listeners.get('blur')?.();
	workspaceEvents.get('file-open')?.({ path: 'notes/a.md' } as never);
	await flush();
	expect(runs).toStrictEqual([]);
	timers.find((timer) => timer?.repeat)?.callback();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['interval']);
	instance.dispose();
});

test('an interval that passed while Obsidian was closed or asleep is caught up', async () => {
	const settings = { lastSync: { at: Date.now() - 61_000, result: 'completed' } };
	const { instance, isIdle, runs } = timing('interval', settings);
	instance.start();
	timers.find((timer) => timer && !timer.repeat)?.callback();
	await flush();
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['interval']);
	// Back from another app: the same, unless a sync is running.
	isIdle(false);
	listeners.get('visibilitychange')?.();
	isIdle(true);
	await flush();
	expect(runs).toHaveLength(1);
	listeners.get('visibilitychange')?.();
	await flush();
	expect(runs).toHaveLength(2);
	instance.dispose();
});

test('nothing starts by itself before an account is connected', async () => {
	let isConnected = false;
	const { instance, runs } = scheduler(
		{ syncTiming: 'interval' },
		() => false,
		() => isConnected,
	);
	expect(await instance.root.requestSync('interval')).toStrictEqual({ result: 'cancelled' });
	expect(runs).toHaveLength(0);
	// Pressing Sync still says what is missing.
	await instance.root.requestSync('manual');
	isConnected = true;
	await instance.root.requestSync('interval');
	expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['manual', 'interval']);
});

test('an automatic sync waits until typing stops, a manual one does not', async () => {
	const now = Date.now;
	let clock = 1_000_000;
	Date.now = () => clock;
	try {
		const { instance, runs } = timing('interval', { lastSync: { at: clock } });
		instance.start();
		timers = [];
		const type = () => workspaceEvents.get('editor-change')?.();
		type();
		const waiting = instance.root.requestSync('interval');
		clock += 10_000;
		type();
		await instance.root.requestSync('manual');
		expect(runs.map(({ trigger }) => trigger)).toStrictEqual(['manual']);
		clock += 5000;
		expect(timers[0]?.delay).toBe(15_000);
		timers[0]?.callback();
		await flush();
		// More was typed meanwhile, so it waits for the rest.
		expect(runs).toHaveLength(1);
		expect(timers[1]?.delay).toBe(10_000);
		clock += 10_000;
		timers[1]?.callback();
		expect(await waiting).toStrictEqual({ result: 'completed' });
		type();
		const last = instance.root.requestSync('interval');
		instance.dispose();
		expect(await last).toStrictEqual({ result: 'cancelled' });
	} finally {
		Date.now = now;
	}
});
