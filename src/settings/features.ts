import type { Settings } from '@';
import type { Translate } from '@/modules/i18n';
import type { CallableOrObjectTree } from '@/modules/setting';
import type { SyncTiming } from '@/modules/sync-timing';
import { formatTime, parseTime } from '@/utils/unit-converter';
import type { LabelDefinition } from './utils';
import { HOW, PAGE } from './layout';
import { reactivelyValidate, renderTogglableValue, s } from './utils';

export type FeaturesSettingTranslations = {
	realtimeSyncFastMode: string;
	realtimeSyncFastModeDescription: string;
	realtimeSync: string;
	realtimeSyncDescription: string;
	realtimeSyncPlaceholder: string;
	startupSync: string;
	startupSyncDescription: string;
	startupSyncPlaceholder: string;
	scheduledSync: string;
	scheduledSyncDescription: string;
	scheduledSyncPlaceholder: string;
	syncOnLeave: string;
	syncOnLeaveDescription: string;
	syncOnFileOpen: string;
	syncOnFileOpenDescription: string;
	pauseAutomaticSync: string;
	pauseAutomaticSyncDescription: string;
	syncTiming: string;
	syncTimingDescription: string;
	timingManual: string;
	timingInterval: string;
	timingCustom: string;
	syncInterval: string;
	syncIntervalDescription: string;
};

const SHORTEST_INTERVAL = 60_000;

/** A plain number means minutes here; seconds would be far too often. */
const parseInterval = (value: string) =>
	parseTime(/^\s*[\d.]+\s*$/u.test(value) ? `${value.trim()}min` : value);

export default function featuresSettings(ctx: {
	setAutomaticSyncPaused: (paused: boolean) => void;
	translate: Translate<FeaturesSettingTranslations>;
	saveSettings: () => Promise<void>;
	restartSchedule: () => void;
	rerenderSettingTab: () => void;
	settings: Settings;
	speedLabel: () => LabelDefinition;
	usesRemoteFs: () => boolean;
}): CallableOrObjectTree {
	const {
		setAutomaticSyncPaused,
		translate,
		saveSettings,
		restartSchedule,
		rerenderSettingTab,
		settings,
		speedLabel,
		usesRemoteFs,
	} = ctx;
	const timing = (value: SyncTiming) => () => settings.syncTiming === value;
	const isCustom = timing('custom');
	return {
		[HOW]: {
			[PAGE.automaticSync]: {
				// What starts a sync, before everything that depends on it.
				100: s(() => ({
					desc: translate('syncTimingDescription'),
					name: translate('syncTiming'),
					render: (setting) => {
						setting.addDropdown((dropdown) =>
							dropdown
								// From the fewest syncs to the most.
								.addOption('manual', translate('timingManual'))
								.addOption('interval', translate('timingInterval'))
								.addOption('custom', translate('timingCustom'))
								.setValue(settings.syncTiming)
								.onChange((value) => {
									settings.syncTiming = value as SyncTiming;
									void saveSettings();
									restartSchedule();
									rerenderSettingTab();
								}),
						);
					},
				})),
				1000: s(() => ({
					desc: translate('realtimeSyncDescription'),
					name: translate('realtimeSync'),
					render: renderTogglableValue({
						field: settings.realtimeSync,
						placeholder: translate('realtimeSyncPlaceholder'),
						saveSettings,
						type: 'time',
					}),
					visible: isCustom,
				})),
				200: s(() => ({
					desc: translate('syncIntervalDescription'),
					name: translate('syncInterval'),
					render: (setting) => {
						setting.addText((text) => {
							text.setPlaceholder(translate('scheduledSyncPlaceholder')).setValue(
								formatTime(settings.scheduledSync.value),
							);
							reactivelyValidate<number>({
								format: formatTime,
								onSave: (value) => {
									settings.scheduledSync.value = value;
									void saveSettings();
									restartSchedule();
								},
								parse: (value) => {
									const time = parseInterval(value);
									return time !== undefined && time >= SHORTEST_INTERVAL
										? time
										: undefined;
								},
								text,
							});
						});
					},
					visible: timing('interval'),
				})),
				2000: s(() => ({
					desc: translate('startupSyncDescription'),
					name: translate('startupSync'),
					render: renderTogglableValue({
						field: settings.startupSync,
						placeholder: translate('startupSyncPlaceholder'),
						saveSettings,
						type: 'time',
					}),
					visible: isCustom,
				})),
				3000: s(() => ({
					desc: translate('scheduledSyncDescription'),
					name: translate('scheduledSync'),
					render: renderTogglableValue({
						field: settings.scheduledSync,
						onChange: restartSchedule,
						onToggle: restartSchedule,
						placeholder: translate('scheduledSyncPlaceholder'),
						rejectZero: true,
						saveSettings,
						type: 'time',
					}),
					visible: isCustom,
				})),
				3500: s(() => ({
					control: { key: 'syncOnLeave', type: 'toggle' },
					desc: translate('syncOnLeaveDescription'),
					name: translate('syncOnLeave'),
					visible: isCustom,
				})),
				3600: s(() => ({
					control: { key: 'syncOnFileOpen', type: 'toggle' },
					desc: translate('syncOnFileOpenDescription'),
					name: translate('syncOnFileOpen'),
					visible: isCustom,
				})),
				4000: s(() => ({
					control: {
						key: 'realtimeSyncFastMode',
						type: 'toggle',
					},
					desc: translate('realtimeSyncFastModeDescription'),
					labels: [speedLabel()],
					name: translate('realtimeSyncFastMode'),
					visible: () => isCustom() && usesRemoteFs(),
				})),
				500: s(() => ({
					desc: translate('pauseAutomaticSyncDescription'),
					name: translate('pauseAutomaticSync'),
					render: (setting) => {
						setting.addToggle((toggle) =>
							toggle
								.setValue(settings.automaticSyncPaused)
								.onChange((paused) => setAutomaticSyncPaused(paused)),
						);
					},
					visible: () => !timing('manual')(),
				})),
			},
		},
	};
}
