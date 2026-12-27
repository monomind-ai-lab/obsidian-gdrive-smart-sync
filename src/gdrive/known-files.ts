import type { StoreAsync } from '@/shared/key-value-store';
import type { FileStat, Stat } from '@/types';
import { getStatus } from '@/shared/error';
import { isFolder, isSub } from '@/shared/path';
import type { DriveFile } from './api';
import type OwnChanges from './own-changes';
import type { Json } from './tree';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl } from './api';

/**
 * Marks what this plugin put in the trash: a file with the checksum of the text that went, a folder
 * with 1. It checks that a file was not edited elsewhere before, and takes the files it knows in a
 * folder before the folder. Neither is certain of what a person deletes in Drive, or an earlier
 * version did. A file that was made again elsewhere is marked too, so that it is made only once.
 */
export const DELETED_BY_SYNC = 'smartSyncDeleted';

/** Whether a deletion took this very text on purpose. Folders have none. */
export const isMarked = ({ md5Checksum = '1', properties }: Looked) =>
	properties?.[DELETED_BY_SYNC] === md5Checksum;

/** The folder of each file, by id. */
export type FileFolders = Record<string, string | undefined>;

/** A file this device made or changed. */
export type Written = { at: number; key: string; md5?: string; parent?: string };

/** Who deletes a file this soon after an edit may not have seen the edit. */
const UNSEEN_FOR = 10 * 60_000;

/** Everything the last listing had. */
const LISTING = 'listing';
const LOOK_FIELDS = `${FILE_FIELDS},trashed,explicitlyTrashed,properties`;

export type Looked = DriveFile & { properties?: Record<string, string> };

const toFolders = (files: Array<DriveFile>): FileFolders =>
	Object.fromEntries(
		files
			.filter(({ mimeType }) => mimeType !== FOLDER_MIME)
			.map(({ id, parents }) => [id, parents?.[0]]),
	);

/** What can be reached from the vault's folder. A folder that is gone may leave its files behind. */
function reachable(files: Array<DriveFile>, rootId: string): Array<DriveFile> {
	const byParent = new Map<string | undefined, Array<DriveFile>>();
	for (const file of files) {
		const siblings = byParent.get(file.parents?.[0]);
		if (siblings) siblings.push(file);
		else byParent.set(file.parents?.[0], [file]);
	}
	const found: Array<DriveFile> = [];
	const folders = [rootId];
	for (const folder of folders)
		for (const file of byParent.get(folder) ?? []) {
			found.push(file);
			if (file.mimeType === FOLDER_MIME) folders.push(file.id);
		}
	return found;
}

/** The folders of a file, the vault's own left out, and what became of them. */
type Place = {
	folders: Array<Looked>;
	state: 'deleted' | 'deletedBySync' | 'outside' | 'there';
};
/** What was not meant to be deleted. */
type Lost = { file?: Looked; id: string; isOwn: boolean } & Written;

/**
 * Finds out why a file is no longer listed, before that removes it from the vault. The sync takes
 * files to the trash one by one, and their folder last. So a file that is only in the trash because
 * its folder is was never meant to go: the device that deleted the folder did not know about it.
 * What this device knew and wrote is kept across restarts, and files are asked for by their id,
 * as Drive's listings may run behind. Nothing is taken out of the trash: with a folder, Drive also
 * brings back the files that were deleted before it. The file is made again from the vault.
 */
export default class KnownFiles {
	private lost: Array<Lost> = [];

	constructor(
		private readonly ctx: {
			json: Json;
			log: (line: string) => void;
			/** Marks a file in the trash that has been dealt with. */
			mark: (file: DriveFile) => Promise<void>;
			own: OwnChanges;
			store: StoreAsync<FileFolders | Written>;
		},
	) {}

	/** Stays until a listing has the file, and others had the time to see the change. */
	readonly wrote = async (key: string, file: DriveFile) => {
		const { id, md5Checksum: md5, mimeType, parents } = file;
		if (id && mimeType !== FOLDER_MIME)
			await this.ctx.store.set(id, { at: Date.now(), key, md5, parent: parents?.[0] });
	};

	/** A file or folder has another path now. */
	readonly moved = async (oldKey: string, newKey: string) => {
		const { store } = this.ctx;
		const written = await this.written();
		await Promise.all(
			[...written].map(async ([id, file]) => {
				if (file.key === oldKey || (isFolder(oldKey) && isSub(oldKey, file.key)))
					await store.set(id, { ...file, key: newKey + file.key.slice(oldKey.length) });
			}),
		);
	};

	private readonly written = async (): Promise<Map<string, Written>> =>
		new Map(
			(await this.ctx.store.entries()).filter(
				(entry): entry is [string, Written] => entry[0] !== LISTING,
			),
		);

	readonly look = async (id: string): Promise<Looked | undefined> => {
		try {
			const url = buildUrl(DRIVE_API, `/files/${id}`, { fields: LOOK_FIELDS });
			return (await this.ctx.json(url)) as Looked;
		} catch (error) {
			if (getStatus(error) !== 404) throw error;
		}
	};

	/** Looks each folder up once, from the one of the file up to the vault's own. */
	private readonly tracer = (rootId: string) => {
		const traced = new Map<string, Promise<Place>>();
		const trace = async (id: string | undefined): Promise<Place> => {
			if (id === rootId) return { folders: [], state: 'there' };
			if (id === undefined) return { folders: [], state: 'outside' };
			const known = traced.get(id);
			if (known) return known;
			const tracing = this.look(id).then(async (folder): Promise<Place> => {
				if (!folder) return { folders: [], state: 'deleted' };
				const { folders, state } = await trace(folder.parents?.[0]);
				const isBlind = folder.explicitlyTrashed && !isMarked(folder);
				const isGone = folder.explicitlyTrashed && state === 'there';
				return {
					folders: [...folders, folder],
					state: isBlind ? 'deleted' : isGone ? 'deletedBySync' : state,
				};
			});
			traced.set(id, tracing);
			return tracing;
		};
		return trace;
	};

	/** The files missing from a listing that should be in it, with their folders. */
	private readonly findUnlisted = async (
		missing: FileFolders,
		{
			prefix,
			rootId,
			written,
		}: { prefix: string; rootId: string; written: ReadonlyMap<string, Written> },
	): Promise<Array<Looked>> => {
		const trace = this.tracer(rootId);
		const found = new Map<string, Looked>();
		const lose = (id: string, file: Looked | undefined, folders: Array<Looked>) => {
			const own = written.get(id);
			// Changed elsewhere since: whoever did that has the latest.
			if (own && file && own.md5 !== file.md5Checksum) return;
			const names = [...folders, file].map((each) => each?.name);
			this.lost.push({
				at: Date.now(),
				file,
				id,
				isOwn: Boolean(own),
				key: `${prefix}${names.join('/')}`,
				md5: file?.md5Checksum,
				...own,
			});
		};
		await Promise.all(
			Object.entries(missing).map(async ([id, parent]) => {
				const isOwn = written.has(id);
				const before = await trace(parent);
				// Gone from a folder that is still there: deleted, unless a listing never had it.
				if (!isOwn && before.state !== 'deletedBySync') return;
				const file = await this.look(id);
				// The plugin takes folders to the trash only, even when it deletes files for good.
				if (!file) {
					if (isOwn && !(parent && (await this.look(parent)))) lose(id, file, []);
					return;
				}
				if (isMarked(file)) return;
				const { folders, state } = await trace(file.parents?.[0]);
				if (file.explicitlyTrashed) {
					if (isOwn) lose(id, file, folders);
				} else if (state === 'there')
					for (const each of [...folders, file]) found.set(each.id, each);
				// Whoever deletes a folder by hand means what is in it, but may not know the latest.
				else if (state === 'deletedBySync' || (isOwn && state === 'deleted'))
					lose(id, file, folders);
			}),
		);
		return [...found.values()];
	};

	/** Adds to a listing what is missing from it by mistake. */
	readonly complete = async (
		files: Array<DriveFile>,
		{ key: prefix, rootId }: { key: string; rootId: string },
	): Promise<Array<DriveFile>> => {
		const { own, store } = this.ctx;
		const listed = reachable(files, rootId);
		const ids = new Set(listed.map(({ id }) => id));
		const written = await this.written();
		const known = {
			...((await store.get(LISTING)) as FileFolders | undefined),
			...Object.fromEntries([...written].map(([id, { parent }]) => [id, parent])),
		};
		const missing = Object.fromEntries(
			Object.entries(known).filter(([id]) => !ids.has(id) && !own.isRemovedHere(id)),
		);
		this.lost = [];
		const unlisted = await this.findUnlisted(missing, { prefix, rootId, written });
		const added: Array<DriveFile> = [];
		for (const { explicitlyTrashed: _, properties: __, trashed: ___, ...file } of unlisted) {
			own.wrote(file);
			if (!ids.has(file.id)) added.push(file);
		}
		const all = [...listed, ...added];
		const lost = this.lost.map(({ id }) => id);
		await store.set(LISTING, {
			...toFolders(all),
			...Object.fromEntries(lost.map((id) => [id, known[id]])),
		});
		// Kept while Drive does not list the file yet, so that it is asked for again.
		const waiting = new Set([...added.map(({ id }) => id), ...lost]);
		await Promise.all(
			[...written].map(async ([id, { at }]) => {
				const isNew = ids.has(id) && Date.now() - at < UNSEEN_FOR;
				if (!waiting.has(id) && !isNew) await store.delete(id);
			}),
		);
		return all;
	};

	/**
	 * Adds the lost files as versions that give way to the one on Drive, if there is one. So the
	 * vault's copy counts as new, and goes to Drive again.
	 */
	readonly addLost = (stats: Array<Stat>) => {
		const files = new Map(stats.map((stat) => [stat.key, stat]));
		for (const { at, file, id, isOwn, key, md5 } of this.lost) {
			const there = files.get(key);
			if (md5 === undefined || there?.isDir) continue;
			this.ctx.log(
				`\`${key}\` was deleted on Drive by somebody who did not know of ${isOwn ? 'an edit made here' : 'its last edit'}. Keeping it.`,
			);
			const stat: FileStat = there ?? {
				isDir: false,
				isGone: true,
				key,
				mtime: at,
				size: 0,
				uid: '',
			};
			const discard = async (onClaimed?: () => Promise<void>) => {
				await onClaimed?.();
				if (file) await this.ctx.mark(file);
				await this.ctx.store.delete(id);
			};
			stat.twins = [...(stat.twins ?? []), { discard, uid: md5 }];
			if (!there) {
				stats.push(stat);
				files.set(key, stat);
			}
		}
		return stats;
	};
}
