import type { Ref } from '@/shared/reactive';
import type { BaseTask } from '@/sync';
import type { MaybePromise } from '@/types';
import type { SyncOptions, SyncTerminateReason } from './sync';

/** Deletions to ask about, and which service the remote ones are on. */
export type MassDeleteCounts = {
	local: number;
	remote: number;
	/** The other side's name; Google Drive when left out. */
	service?: string;
	/** Asked because the user wants to confirm deletions, not because there are many. */
	routine?: boolean;
};

export type SyncEngineRequest = {
	options: SyncOptions;
	isCancelled: Ref<boolean>;
	/** Both reject when the sync is cancelled while the question is open. */
	confirmTasks: (tasks: Array<BaseTask>) => Promise<Array<BaseTask>>;
	confirmMassDeletion: (counts: MassDeleteCounts) => Promise<boolean>;
};

/**
 * A sync target with an engine of its own, for services that do not work like a remote
 * folder. `alone` replaces the storage backend's sync. `after` follows it, and must never
 * change the vault: only one engine at a time may write to it.
 */
export type SyncEngineEntry = {
	role: () => 'alone' | 'after' | 'off';
	run: (request: SyncEngineRequest) => Promise<SyncTerminateReason>;
	/** Forgets what earlier syncs recorded; the next one compares everything. */
	clearRecords: () => MaybePromise<void>;
	/** Where the engine syncs to, shown under Last sync. */
	destination: () => string | undefined;
};

/**
 * Whether an `after` engine runs. It waits for a finished sync of the whole vault, so it
 * never copies a state the vault was only passing through.
 */
export function engineFollows(reason: SyncTerminateReason, { only, preview }: SyncOptions) {
	return !only && !preview && (reason.result === 'completed' || reason.result === 'noop');
}
