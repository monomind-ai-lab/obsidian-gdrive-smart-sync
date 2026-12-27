import type { TogglableValue } from '@/types';

/** What starts a sync: only the user, a fixed interval, or the switches the user set. */
export type SyncTiming = 'manual' | 'interval' | 'custom';

type TimingSettings = {
	automaticSyncPaused: boolean;
	scheduledSync: TogglableValue;
	syncTiming: SyncTiming;
};

/** Whether syncs start at an interval. */
export const isScheduled = ({
	scheduledSync,
	syncTiming,
}: Pick<TimingSettings, 'scheduledSync' | 'syncTiming'>) =>
	syncTiming === 'interval' || (syncTiming === 'custom' && scheduledSync.enabled);

/** Whether two intervals passed without a sync that should have run. */
export const isOverdue = (settings: TimingSettings, sinceLast: number) =>
	isScheduled(settings) &&
	!settings.automaticSyncPaused &&
	sinceLast > 2 * settings.scheduledSync.value;
