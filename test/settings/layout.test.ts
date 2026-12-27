import type { SettingDefinitionItem } from 'obsidian';
import ObsidianMock from '$/support/obsidian-mock';
import { expect, mock, test } from 'bun:test';

class FakeTab {
	containerEl = { addClass: () => {} };
}

void mock.module('obsidian', () => ({ ...ObsidianMock, PluginSettingTab: FakeTab }));

const { default: Setting } = await import('@/modules/setting');
const { countAutomaticSyncs } = await import('@/settings/layout');
const { ref } = await import('@/shared/reactive');

const settings = {
	automaticSyncPaused: false,
	conflictResolver: 'renameAndKeepBoth',
	customHeaders: [],
	decider: 'bidirectional',
	exclusionRules: [{ caseSensitive: false, expr: '.trash' }],
	inclusionRules: [],
	maxFileSize: { enabled: false, value: 1 },
	maxMemoryConsumption: { enabled: true, value: 1 },
	maxRequestConcurrency: { enabled: true, value: 1 },
	minRequestInterval: { enabled: false, value: 0 },
	realtimeSync: { enabled: false, value: 5000 },
	realtimeSyncFastMode: true,
	remoteFs: 'gdrive',
	scheduledSync: { enabled: true, value: 1 },
	skipState: { failures: {}, skipped: [] as Array<string> },
	startupSync: { enabled: true, value: 1 },
	syncOnLeave: true,
	syncTiming: 'custom',
	waitingConflicts: {},
};

function buildTab(engine?: { destination: () => string }) {
	let tab: { getSettingDefinitions: () => Array<SettingDefinitionItem> } | undefined;
	const setting: InstanceType<typeof Setting> = new Setting({
		app: { workspace: { on: () => ({}) } },
		conflictResolverRegistry: new Map<string, unknown>([
			['renameAndKeepBoth', { order: 10, prettyName: () => 'rename' }],
			['keepLocal', { lossy: true, order: 50, prettyName: () => 'keepLocal' }],
			['skip', { order: 30, prettyName: () => 'skip' }],
		]),
		deciderRegistry: new Map<string, unknown>([
			[
				'mirrorLocal',
				{
					order: 20,
					prettyName: () => 'mirrorLocal',
					repair: true,
					warning: () => 'deletes',
				},
			],
			['bidirectional', { order: 10, prettyName: () => 'bidirectional' }],
		]),
		getSyncEngine: () => engine,
		isIdle: ref(true),
		memoryDB: { getMeta: () => {}, getStore: () => new Map() },
		on: () => () => {},
		registerEvent: () => {},
		registerSetting: (entry: never) => setting.root.registerSetting(entry),
		remoteFsRegistry: new Map([['gdrive', { prettyName: () => 'Google Drive' }]]),
		settings,
		translate: (key: string) => key,
		usesRemoteFs: () => !engine,
		waitsForUser: () => Boolean(engine),
	} as never);
	Object.assign(setting['ctx' as never], setting.root);
	setting.start();
	setting.root.addSettingTab({ addSettingTab: (created: never) => (tab = created) } as never);
	return tab?.getSettingDefinitions() ?? [];
}

type Named = { name?: string; heading?: string; type?: string; items?: Array<Named> };
const names = (items: Array<Named> | undefined) =>
	(items ?? []).map((item) => item.name ?? item.heading ?? item.type);

test('the main screen keeps daily settings and links to the sub-pages', () => {
	const top = buildTab() as Array<Named>;
	// Grouped by purpose: how it syncs, deletions, then more pages, help and the footer.
	expect(names(top)).toStrictEqual([
		'lastSync',
		'filesWaiting',
		'backend',
		'howItSyncs',
		'deletions',
		'group',
		'group',
		'group',
		'group',
		'about',
	]);
	const [how, deletions, more, helpLink, help, about, credit] = top.slice(-7);
	expect(names(how.items)).toStrictEqual([
		'syncStrategy',
		'conflictResolveStrategy',
		'automaticSync',
		'filterRules',
	]);
	expect(names(deletions.items)).toStrictEqual(['neverDeleteRemote']);
	expect(names(more.items)).toStrictEqual(['advanced']);
	// The help page's entry sits in a group of its own, hidden; the card opens it.
	expect((helpLink as Named & { cls?: string }).cls).toBe('smart-sync-help-link');
	const helpPage = (
		helpLink.items as Array<{ name: string; items?: Array<{ name: string }> }>
	).at(-1);
	expect(names(helpPage?.items as never)).toStrictEqual([
		'guideTitle',
		'bugTitle',
		'featureTitle',
		'problemReportTitle',
	]);
	expect(names(help.items)).toStrictEqual(['helpAndSupport']);
	expect(names(about.items)).toStrictEqual(['starOnGithub']);
	// The credit is the last thing on the page.
	expect(names(credit.items)).toStrictEqual(['builtOn', 'Smart Sync for Google Drive']);
});

test('each sub-page holds its settings', () => {
	const tab = buildTab();
	const [automatic, filters] = ((tab.at(-7) as Named).items ?? []).slice(2);
	const [advanced] = (tab.at(-5) as Named).items ?? [];
	expect(names(automatic.items)).toStrictEqual([
		'syncTiming',
		'syncInterval',
		'pauseAutomaticSync',
		'realtimeSync',
		'startupSync',
		'scheduledSync',
		'syncOnLeave',
		'syncOnFileOpen',
		'realtimeSyncFastMode',
	]);
	expect(names(filters.items)).toStrictEqual(['inclusionRules', 'exclusionRules']);
	expect(names(advanced.items)).toStrictEqual([
		'controls',
		'miscellaneous',
		'webhooks',
		'development',
		'group',
		'group',
	]);
});

type Page = Named & { displayValue: () => string; status: () => string | null };

/** The pages in the How it syncs group. */
const howItSyncs = () =>
	((buildTab() as Array<Page>).find((item) => item.heading === 'howItSyncs')?.items ??
		[]) as Array<Page & { desc?: unknown }>;

test('the strategy pages group safe and risky choices and warn on the risky ones', () => {
	const top = howItSyncs();
	const strategy = top.find((item) => item.name === 'syncStrategy');
	const conflicts = top.find((item) => item.name === 'conflictResolveStrategy');
	expect(strategy?.type).toBe('page');
	expect(strategy?.items?.map((group) => [group.heading, names(group.items)])).toStrictEqual([
		[undefined, ['bidirectional']],
		['forRepairs', ['mirrorLocal']],
	]);
	expect(conflicts?.items?.map((group) => [group.heading, names(group.items)])).toStrictEqual([
		['nothingLost', ['rename', 'skip']],
		['replacesOneVersion', ['keepLocal']],
	]);
	expect(strategy?.displayValue()).toBe('bidirectional');
	expect(strategy?.status()).toBeFalsy();

	settings.decider = 'mirrorLocal';
	settings.conflictResolver = 'keepLocal';
	expect(strategy?.status()).toBe('warning');
	expect(conflicts?.status()).toBe('warning');
	expect(conflicts?.displayValue()).toBe('keepLocal');
	settings.decider = 'bidirectional';
	settings.conflictResolver = 'renameAndKeepBoth';
});

test('a risky strategy replaces the entry description with its warning', () => {
	const entry = () => howItSyncs().find((item) => item.name === 'syncStrategy');
	expect(entry()?.desc).toBe('syncStrategyDescription');
	settings.decider = 'mirrorLocal';
	expect(entry()?.desc).not.toBe('syncStrategyDescription');
	expect((entry()?.desc as { textContent?: string })?.textContent).toContain('deletes');
	settings.decider = 'bidirectional';
});

test('strategies and deletions hide while another service syncs alone', () => {
	type Row = Named & { visible?: () => boolean };
	const hidden = (engine?: { destination: () => string }) => {
		const top = buildTab(engine) as Array<Row>;
		return [...top, ...top.flatMap((item) => (item.items ?? []) as Array<Row>)]
			.filter((item) => item.visible?.() === false)
			.map((item) => item.name ?? item.heading);
	};
	const alone = hidden({ destination: () => 'GitHub' });
	for (const name of ['syncStrategy', 'conflictResolveStrategy', 'deletions', 'automaticSync'])
		expect(alone).toContain(name);
	expect(hidden()).not.toContain('syncStrategy');
});

test('countAutomaticSyncs counts each independent automatic trigger', () => {
	expect(
		countAutomaticSyncs({
			realtimeSync: { enabled: false },
			scheduledSync: { enabled: false },
			startupSync: { enabled: false },
			syncOnFileOpen: false,
			syncOnLeave: false,
		} as never),
	).toStrictEqual({ on: 0, total: 5 });
	expect(
		countAutomaticSyncs({
			realtimeSync: { enabled: true },
			scheduledSync: { enabled: true },
			startupSync: { enabled: false },
			syncOnFileOpen: true,
			syncOnLeave: true,
		} as never),
	).toStrictEqual({ on: 4, total: 5 });
});

test('the automatic-sync page reports how many triggers are on, or that they are paused', () => {
	const automatic = howItSyncs().find((item) => item.name === 'automaticSync') as Page;
	// The fake translate() in this file ignores its argument, so only the key is asserted;
	// countAutomaticSyncs itself is checked above.
	expect(automatic.displayValue()).toBe('xOfYOn');

	settings.automaticSyncPaused = true;
	expect(automatic.displayValue()).toBe('automaticSyncPausedStatus');
	settings.automaticSyncPaused = false;

	settings.syncTiming = 'interval';
	expect(automatic.displayValue()).toBe('everyInterval');
	settings.syncTiming = 'manual';
	expect(automatic.displayValue()).toBe('timingManual');
	settings.syncTiming = 'custom';
});

test('the filters page reports how many rules are configured', () => {
	const filters = howItSyncs().find((item) => item.name === 'filterRules') as Page;
	expect(filters.displayValue()).toBe('xConfigured');
});
