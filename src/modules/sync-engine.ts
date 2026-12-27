import type { Ref } from '@/shared/reactive';
import type { BaseTask } from '@/sync';
import type { ConflictDesk } from '@/sync/conflict-desk';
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
	/** Where files go that only the user can settle. */
	desk: ConflictDesk;
	/**
	 * Files the engine is about to delete or rename in the vault, which the storage backend
	 * should delete too, even when it otherwise keeps what is deleted in the vault.
	 */
	passOnDeletions: (keys: Array<string>) => Promise<void>;
};

/**
 * A sync target with an engine of its own, for services that do not work like a remote
 * folder. `alone` replaces the storage backend's sync. `after` follows it, and must not
 * change the vault by itself: only one engine at a time may write to it.
 */
export type SyncEngineEntry = {
	role: () => 'alone' | 'after' | 'off';
	/**
	 * With `options.pull`, an `after` engine brings changes of its target into the vault instead,
	 * after the user reviewed them. It is the only time it may write to the vault.
	 */
	run: (request: SyncEngineRequest) => Promise<SyncTerminateReason>;
	/**
	 * An `after` engine hears of each file the backend synced on its own (`only`), which it does
	 * not follow. It can then tell a version the vault had from one it never saw.
	 */
	noteFile?: (path: string) => Promise<void>;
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

/**
 * Runs an `after` engine once the storage backend is done. For a pull, the vault first has
 * the newest state of the backend, so an older copy of a file is not taken for an edit. What
 * is pulled then goes to the backend like any edit in the vault, and only after that into the
 * copy again. A pull that stops halfway leaves ordinary edits for the next sync.
 */
export async function followWithEngine({
	follow,
	options,
	reason,
	runEngine,
	syncRemoteFs,
}: {
	/** Tells the rest of the plugin that the engine only reads the vault from here on. */
	follow: () => void;
	options: SyncOptions;
	reason: SyncTerminateReason;
	runEngine: (options: SyncOptions) => Promise<SyncTerminateReason>;
	syncRemoteFs: (options: SyncOptions) => Promise<SyncTerminateReason>;
}): Promise<SyncTerminateReason> {
	// What the user left for later in the first round is not asked again.
	const { choose: _, pull = false, ...rest } = options;
	let result = reason;
	if (pull) {
		const pulled = await runEngine(options);
		if (pulled.result === 'failed' || pulled.result === 'cancelled') return pulled;
		if (pulled.result === 'completed') {
			const sent = await syncRemoteFs(rest);
			if (!engineFollows(sent, rest)) return sent;
			result = pulled;
		}
	}
	follow();
	const followed = await runEngine(rest);
	return followed.result === 'failed' || followed.result === 'cancelled' ? followed : result;
}
