import type { StoreAsync } from '@/shared/key-value-store';
import { getStatus } from '@/shared/error';
import type { DriveFile } from './api';
import type OwnChanges from './own-changes';
import type { Json } from './tree';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl } from './api';

/** Marks a folder that this plugin put in the trash, after every file it knew to be in it. */
export const DELETED_BY_SYNC = 'smartSyncDeleted';

/** The folder of each file, by id. */
export type FileFolders = Record<string, string | undefined>;

/** Everything the last listing had. */
const LISTING = 'listing';
const LOOK_FIELDS = `${FILE_FIELDS},trashed,explicitlyTrashed,properties`;

type Looked = DriveFile & { properties?: Record<string, string> };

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

/**
 * Finds out why a file is no longer listed, before that removes it from the vault. The sync takes
 * files to the trash one by one, and their folder last. So a file that is only in the trash because
 * its folder is was never meant to go: the device that deleted the folder did not know about it.
 * What this device knew and wrote is kept across restarts, and files are asked for by their id,
 * as Drive's listings may run behind.
 */
export default class KnownFiles {
	constructor(
		private readonly ctx: {
			json: Json;
			log: (line: string) => void;
			own: OwnChanges;
			/** Takes a folder out of the trash, and its mark off. */
			restore: (id: string) => Promise<DriveFile>;
			store: StoreAsync<FileFolders>;
		},
	) {}

	/** Stays until a listing has the file. */
	readonly wrote = async (file: DriveFile) => {
		if (file.id && file.mimeType !== FOLDER_MIME)
			await this.ctx.store.set(file.id, { [file.id]: file.parents?.[0] });
	};

	private readonly look = async (id: string): Promise<Looked | undefined> => {
		try {
			const url = buildUrl(DRIVE_API, `/files/${id}`, { fields: LOOK_FIELDS });
			return (await this.ctx.json(url)) as Looked;
		} catch (error) {
			if (getStatus(error) !== 404) throw error;
		}
	};

	/** The files missing from a listing that should be in it, with their folders. */
	private readonly findUnlisted = async (
		missing: FileFolders,
		{ rootId, written }: { rootId: string; written: ReadonlySet<string> },
	): Promise<Array<Looked>> => {
		const traced = new Map<string, Promise<Array<Looked> | undefined>>();
		/** The folders from the vault's own down to this one, unless somebody deleted one of them. */
		const trace = async (id: string | undefined): Promise<Array<Looked> | undefined> => {
			if (id === rootId) return [];
			if (id === undefined) return undefined;
			const known = traced.get(id);
			if (known) return known;
			const tracing = this.look(id).then(async (folder) => {
				if (!folder) return;
				if (folder.explicitlyTrashed && !folder.properties?.[DELETED_BY_SYNC]) return;
				const above = await trace(folder.parents?.[0]);
				return above && [...above, folder];
			});
			traced.set(id, tracing);
			return tracing;
		};
		const found = new Map<string, Looked>();
		await Promise.all(
			Object.entries(missing).map(async ([id, parent]) => {
				const folders = await trace(parent);
				// Gone from a folder that is still there: deleted, unless a listing never had it.
				if (!written.has(id) && !folders?.some((folder) => folder.explicitlyTrashed))
					return;
				const file = await this.look(id);
				if (!file || file.explicitlyTrashed) return;
				const now = file.parents?.[0] === parent ? folders : await trace(file.parents?.[0]);
				if (now) for (const each of [...now, file]) found.set(each.id, each);
			}),
		);
		return [...found.values()];
	};

	/** Adds to a listing what is missing from it by mistake, and puts it back where needed. */
	readonly complete = async (
		files: Array<DriveFile>,
		rootId: string,
	): Promise<Array<DriveFile>> => {
		const { log, own, restore, store } = this.ctx;
		const listed = reachable(files, rootId);
		const ids = new Set(listed.map(({ id }) => id));
		const before = (await store.get(LISTING)) ?? {};
		const written = new Set((await store.keys()).filter((key) => key !== LISTING));
		const writes = await Promise.all([...written].map((id) => store.get(id)));
		const known = Object.assign({}, before, ...writes) as FileFolders;
		const missing = Object.fromEntries(
			Object.entries(known).filter(([id]) => !ids.has(id) && !own.isRemovedHere(id)),
		);
		const added: Array<DriveFile> = [];
		const unlisted = await this.findUnlisted(missing, { rootId, written });
		for (const { explicitlyTrashed, properties: _, trashed: __, ...file } of unlisted) {
			let current: DriveFile = file;
			// A listing that runs behind may still have the folder.
			if (explicitlyTrashed) {
				log(
					`Restoring the folder "${file.name}": it was deleted with files nobody deleted.`,
				);
				// oxlint-disable-next-line no-await-in-loop : a folder comes after the one it is in.
				current = await restore(file.id);
			} else own.wrote(file);
			if (!ids.has(file.id)) added.push(current);
		}
		const all = [...listed, ...added];
		await store.set(LISTING, toFolders(all));
		// Kept while Drive does not list the file yet, so that it is asked for again.
		const waiting = new Set(added.map(({ id }) => id));
		await Promise.all(
			[...written].map(async (id) => {
				if (!waiting.has(id)) await store.delete(id);
			}),
		);
		return all;
	};
}
