import type { StoreAsync } from '@/shared/key-value-store';
import type { DriveFile } from './api';
import type { FileFolders, Written } from './known-files';
import type { TrashedFolder } from './safe-writes';
import type { Json } from './tree';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl } from './api';
import { isOlder } from './own-changes';
import { addContents } from './tree';

export type RemoteScan = 'full' | 'changes';

/** Everything in the vault's folder as of `token`, so the next scan only asks what changed since. */
export type Snapshot = {
	userId: string;
	/** The folder that was listed. Missing in snapshots from before only that folder was. */
	rootId?: string;
	token: string;
	scannedAt: number;
	files: Array<DriveFile>;
};

type PersistentStores = {
	gdriveKnown: FileFolders | Written;
	gdriveSnapshot: Snapshot;
	gdriveTrashed: TrashedFolder;
};

export type SnapshotDB = {
	getStore: <N extends keyof PersistentStores>(name: N) => StoreAsync<PersistentStores[N]>;
	/** This device's id for the vault, tagged onto the base folder's Drive `properties`. */
	getMeta: (key: 'gdriveVaultId') => Promise<string | undefined>;
	setMeta: (key: 'gdriveVaultId', value: string) => Promise<void>;
};

type Change = {
	changeType?: string;
	fileId?: string;
	removed?: boolean;
	file?: DriveFile & { trashed?: boolean };
};

type ChangeList = {
	changes?: Array<Change>;
	nextPageToken?: string;
	newStartPageToken?: string;
};

const PAGE_SIZE = 1000;
/** Changes only still lists everything once a day, to catch whatever the changes missed. */
export const FULL_SCAN_INTERVAL = 24 * 60 * 60 * 1000;
const SNAPSHOT_KEY = 'snapshot';

/** Taken before a full listing, so changes made while listing show up next time. */
export async function getStartToken(json: Json): Promise<string> {
	const { startPageToken } = (await json(buildUrl(DRIVE_API, '/changes/startPageToken'))) as {
		startPageToken?: string;
	};
	if (!startPageToken) throw new Error('Google Drive did not return a start page token!');
	return startPageToken;
}

/** The snapshot moved forward to now; files that were removed, trashed or lost go. */
export async function applyChanges(
	json: Json,
	snapshot: Snapshot,
	/** Files deleted by this device, which Drive may still list. */
	isGone: (file: DriveFile) => boolean = () => false,
): Promise<{ snapshot: Snapshot; changed: number }> {
	let changed = 0;
	const files = new Map(snapshot.files.map((file) => [file.id, file]));
	// Changes come from the whole Drive. What moves out of the vault's folder leaves the list.
	const isInside = ({ parents }: DriveFile) => {
		const parent = parents?.[0];
		return parent !== undefined && (parent === snapshot.rootId || files.has(parent));
	};
	// A folder new to the snapshot, restored from the trash say, may bring files with no change of their own.
	const arrivedFolders: Array<string> = [];
	let pageToken = snapshot.token;
	let page: ChangeList;
	do {
		page = (await json(
			buildUrl(DRIVE_API, '/changes', {
				fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${FILE_FIELDS},trashed))`,
				pageSize: String(PAGE_SIZE),
				pageToken,
			}),
		)) as ChangeList;
		for (const { changeType, fileId, removed, file } of page.changes ?? []) {
			// Shared drive changes carry no file of ours.
			if (changeType && changeType !== 'file') continue;
			const id = file?.id ?? fileId;
			if (file && !removed && (isOlder(file, files.get(file.id)) || isGone(file))) continue;
			const inside = file && !removed && !file.trashed && isInside(file);
			if (!id || (!inside && !files.has(id))) continue;
			changed++;
			if (inside) {
				const { trashed: _, ...kept } = file;
				if (kept.mimeType === FOLDER_MIME && !files.has(id)) arrivedFolders.push(id);
				files.set(id, kept);
			} else files.delete(id);
		}
		if (!page.newStartPageToken) {
			if (!page.nextPageToken)
				throw new Error('Google Drive ended the changes without a token!');
			pageToken = page.nextPageToken;
		}
	} while (!page.newStartPageToken);
	await addContents(json, files, arrivedFolders);
	return {
		changed,
		snapshot: { ...snapshot, files: [...files.values()], token: page.newStartPageToken },
	};
}

/** Why the snapshot cannot be used and a full scan runs, or undefined when it can. */
export function fullScanReason(
	snapshot: Snapshot | undefined,
	{ userId, rootId }: { userId: string; rootId: string },
	now = Date.now(),
) {
	if (!snapshot) return 'first sync';
	if (snapshot.userId !== userId) return 'another account';
	if (snapshot.rootId !== rootId) return 'another folder';
	// A clock set back is not trusted either.
	if (now - snapshot.scannedAt >= FULL_SCAN_INTERVAL || now < snapshot.scannedAt)
		return 'daily check';
}

/** Losing the snapshot only costs a full scan, so storage errors never fail a sync. */
export function snapshotStore(db?: SnapshotDB) {
	const store = db?.getStore('gdriveSnapshot');
	return {
		load: async (): Promise<Snapshot | undefined> => {
			try {
				return await store?.get(SNAPSHOT_KEY);
			} catch {
				// Unreadable: a full scan writes a new one.
			}
		},
		save: (snapshot: Snapshot) => store?.set(SNAPSHOT_KEY, snapshot).catch(() => {}),
	};
}
