import type { DatabaseSync } from '@/shared/key-value-store';
import type { SnapshotDB } from './changes';
import type { FileFolders, Written } from './known-files';
import type { OwnChange } from './own-changes';
import type { Seen, TrashedFolder } from './safe-writes';

export type GdriveDB = DatabaseSync<
	{
		gdriveIds: string;
		gdriveKnown: FileFolders | Written;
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

/**
 * This vault's part of the database, which Obsidian shares between all vaults on a device. The
 * vaults may sync with the same folder, as two devices would, or with different ones.
 */
export const forVault = (db: SnapshotDB, scope: string): SnapshotDB => {
	const own = <N extends string>(name: N) => `${name}-${scope}` as N;
	return {
		getMeta: (key) => db.getMeta(own(key)),
		getStore: (name) => db.getStore(own(name)),
		setMeta: (key, value) => db.setMeta(own(key), value),
	};
};
