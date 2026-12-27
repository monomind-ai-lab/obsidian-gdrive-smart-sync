import type { DatabaseSync } from '@/shared/key-value-store';
import type { SnapshotDB } from './changes';
import type { FileFolders } from './known-files';
import type { OwnChange } from './own-changes';
import type { Seen, TrashedFolder } from './safe-writes';

export type GdriveDB = DatabaseSync<
	{
		gdriveIds: string;
		gdriveKnown: FileFolders;
		gdriveOwnChanges: OwnChange;
		gdriveSeen: Seen;
		gdriveTrashed: TrashedFolder;
		gdriveTwins: Array<string>;
	},
	{ gdriveIdsMarker?: string }
>;

/** What must survive a restart, as far as there is a place for it. */
export function lastingStores(memoryDB: GdriveDB, persistentDB?: SnapshotDB) {
	// Awaiting what is there at once works just as well.
	const { getStore } = persistentDB ?? (memoryDB as unknown as SnapshotDB);
	return { known: getStore('gdriveKnown'), trashed: getStore('gdriveTrashed') };
}
