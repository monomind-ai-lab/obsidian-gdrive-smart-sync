// Automatic-sync feature rows: the plain pause toggle, and the scheduled-sync field, which
// restarts the schedule on a value change and starts/stops it on enable/disable.

import { expect, test } from 'bun:test';
import featuresSettings from '@/settings/features';
import { HOW, PAGE } from '@/settings/layout';

type Group = Record<number, () => { render: (setting: unknown) => void }>;

function fakeText(initial = '') {
	let value = initial;
	let onChangeHandler: ((value: string) => void) | undefined;
	const blurHandlers: Array<() => void> = [];
	const text = {
		getValue: () => value,
		inputEl: {
			addClass: () => {},
			addEventListener: (event: string, fn: () => void) => {
				if (event === 'blur') blurHandlers.push(fn);
			},
			focus: () => {},
			removeClass: () => {},
		},
		onChange: (fn: (value: string) => void) => {
			onChangeHandler = fn;
			return text;
		},
		setPlaceholder: () => text,
		setValue: (next: string) => {
			value = next;
			return text;
		},
	};
	return {
		blur: () => blurHandlers.forEach((fn) => fn()),
		text,
		type: (next: string) => {
			value = next;
			onChangeHandler?.(next);
		},
	};
}

function fakeToggle(initial: boolean) {
	let onChangeHandler: ((value: boolean) => void) | undefined;
	let value = initial;
	const toggle = {
		change: (v: boolean) => onChangeHandler?.(v),
		onChange: (fn: (value: boolean) => void) => {
			onChangeHandler = fn;
			return toggle;
		},
		setValue: (v: boolean) => {
			value = v;
			return toggle;
		},
		value: () => value,
	};
	return toggle;
}

function fakeTogglableSetting() {
	const textHarness = fakeText();
	const toggleHarness = fakeToggle(false);
	const setting = {
		addText: (cb: (t: typeof textHarness.text) => void) => {
			cb(textHarness.text);
			return setting;
		},
		addToggle: (cb: (t: typeof toggleHarness) => void) => {
			cb(toggleHarness);
			return setting;
		},
		setClass: () => setting,
	};
	return { setting, textHarness, toggleHarness };
}

function baseCtx(overrides: Record<string, unknown> = {}) {
	const restarted: Array<true> = [];
	const rerendered: Array<true> = [];
	const paused: Array<boolean> = [];
	return {
		paused,
		rerenderSettingTab: () => void rerendered.push(true),
		rerendered,
		restartSchedule: () => void restarted.push(true),
		restarted,
		saveSettings: () => Promise.resolve(),
		setAutomaticSyncPaused: (value: boolean) => void paused.push(value),
		settings: {
			automaticSyncPaused: false,
			realtimeSync: { enabled: false, value: 0 },
			scheduledSync: { enabled: false, value: 3_600_000 },
			startupSync: { enabled: false, value: 0 },
			syncTiming: 'interval',
		},
		speedLabel: () => ({ text: 'speed', tooltip: 'speed' }),
		translate: ((key: string) => key) as never,
		...overrides,
	};
}

function group(ctx: ReturnType<typeof baseCtx>) {
	const tree = featuresSettings(ctx as never) as never as {
		[HOW]: { [PAGE.automaticSync]: Group };
	};
	return tree[HOW][PAGE.automaticSync];
}

test('the pause toggle reflects and updates automaticSyncPaused', () => {
	const ctx = baseCtx();
	const { setting, toggleHarness } = fakeTogglableSetting();
	group(ctx)[500]().render({
		addToggle: setting.addToggle,
	});

	expect(toggleHarness.value()).toBe(false);
	toggleHarness.change(true);
	expect(ctx.paused).toStrictEqual([true]);
});

test('changing the scheduled-sync interval restarts the schedule', () => {
	const ctx = baseCtx();
	const { setting, textHarness } = fakeTogglableSetting();
	group(ctx)[3000]().render(setting);

	textHarness.type('2h');
	textHarness.blur();
	expect(ctx.restarted).toStrictEqual([true]);
});

test('a zero scheduled-sync interval is rejected', () => {
	const ctx = baseCtx();
	const { setting, textHarness } = fakeTogglableSetting();
	group(ctx)[3000]().render(setting);

	textHarness.type('0');
	textHarness.blur();
	expect(ctx.settings.scheduledSync.value).toBe(3_600_000);
	expect(ctx.restarted).toStrictEqual([]);
});

test('toggling scheduled sync restarts the schedule, which reads whether it is on', () => {
	const ctx = baseCtx();
	const { setting, toggleHarness } = fakeTogglableSetting();
	group(ctx)[3000]().render(setting);

	toggleHarness.change(true);
	expect(ctx.restarted).toStrictEqual([true]);

	toggleHarness.change(false);
	expect(ctx.restarted).toStrictEqual([true, true]);
});

test('choosing when to sync saves it, and shows only what belongs to it', () => {
	const ctx = baseCtx({ usesRemoteFs: () => true });
	const rows = group(ctx) as unknown as Record<
		number,
		() => { name: string; visible?: () => boolean }
	>;
	const shown = () =>
		Object.values(rows)
			.map((row) => row())
			.filter(({ visible }) => visible?.() ?? true)
			.map(({ name }) => name);
	let choose = (_value: string) => {};
	const options: Array<string> = [];
	const dropdown = {
		addOption: (value: string) => {
			options.push(value);
			return dropdown;
		},
		onChange: (fn: (value: string) => void) => {
			choose = fn;
			return dropdown;
		},
		setValue: () => dropdown,
	};
	group(ctx)[100]().render({ addDropdown: (cb: (d: typeof dropdown) => void) => cb(dropdown) });
	expect(options).toStrictEqual(['manual', 'interval', 'custom']);
	expect(shown()).toStrictEqual(['syncTiming', 'syncInterval', 'pauseAutomaticSync']);

	choose('manual');
	expect(shown()).toStrictEqual(['syncTiming']);
	expect(ctx.restarted).toStrictEqual([true]);
	expect(ctx.rerendered).toStrictEqual([true]);

	choose('custom');
	expect(shown()).toContain('syncOnLeave');
	expect(shown()).not.toContain('syncInterval');
});

test('the interval takes plain numbers as minutes, and nothing under a minute', () => {
	const ctx = baseCtx();
	const { setting, textHarness } = fakeTogglableSetting();
	group(ctx)[200]().render(setting);
	const enter = (value: string) => {
		textHarness.type(value);
		textHarness.blur();
		return ctx.settings.scheduledSync.value;
	};
	expect(enter('30')).toBe(30 * 60_000);
	expect(enter('2h')).toBe(2 * 3_600_000);
	expect(enter('30s')).toBe(2 * 3_600_000);
	expect(enter('soon')).toBe(2 * 3_600_000);
	expect(ctx.restarted).toHaveLength(2);
});
