import type { RequestParam, RequestResponse } from '@/modules/registrar';
import type { StoreAsync, StoreSync } from '@/shared/key-value-store';
import type { Twin } from '@/types';
import RemoteChangedError from '@/fs/remote-changed';
import { textToUint8Array } from '@/shared/binary';
import { getStatus } from '@/shared/error';
import { isFolder } from '@/shared/path';
import type { DriveFile } from './api';
import type { DriveFileV2 } from './api-v2';
import type OwnChanges from './own-changes';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl, toFileStat } from './api';
import { DRIVE_API_V2, DRIVE_UPLOAD_API_V2, FIELDS_V2, fromV2 } from './api-v2';
import { DELETED_BY_SYNC } from './known-files';
import { addContents } from './tree';

/** What Drive is asked to say about a file that was just created or trashed. */
export const WRITTEN_FIELDS = `${FILE_FIELDS},trashed`;

const REFUSED = 412;

/** What the last listing said about a file. */
export type Seen = { isDir: boolean; md5: string; name: string; parent?: string };
/** A folder this device trashed, with everything it knew to be in it. */
export type TrashedFolder = { at: number; key: string; known: Array<string> };
type Current = { etag: string; file: DriveFile };
export type UpdateTarget = {
	headers: Record<string, string>;
	metadata: object;
	method: 'PUT';
	url: string;
};

const describe = ({ md5Checksum = '', mimeType, name, parents }: DriveFile): Seen => ({
	isDir: mimeType === FOLDER_MIME,
	md5: md5Checksum,
	name,
	parent: parents?.[0],
});

/** Drive's listings have everything by then. */
const LISTED_AFTER = 60_000;

function isChanged(file: DriveFile, seen: Seen, withPlace: boolean) {
	const { md5, name, parent } = describe(file);
	if (md5 !== seen.md5) return true;
	return withPlace && (name !== seen.name || (parent ?? seen.parent) !== (seen.parent ?? parent));
}

/**
 * Changes existing files on Drive only while they are what this device last saw, however fast
 * another device is. Drive's listings run behind, so a file is asked for by its id. Its etag goes
 * along with the change, and Drive refuses the change if the file is no longer that one.
 */
export default class SafeWrites {
	private readonly seen: StoreSync<Seen>;

	constructor(
		private readonly ctx: {
			log: (line: string) => void;
			own: OwnChanges;
			requestOrThrow: (url: string, params: RequestParam) => Promise<RequestResponse>;
			seen: StoreSync<Seen>;
			/** Tells the listings of later what was written. */
			onWrote: (file: DriveFile) => Promise<void>;
			trashed: StoreAsync<TrashedFolder>;
		},
	) {
		this.seen = ctx.seen;
	}

	/** Forgets what the last listing had. */
	readonly clear = () => this.seen.clear();
	readonly saw = (file: DriveFile) => this.seen.set(file.id, describe(file));

	private readonly get = async (id: string): Promise<Current | undefined> => {
		try {
			const url = buildUrl(DRIVE_API_V2, `/files/${id}`, { fields: FIELDS_V2 });
			const file = (
				await this.ctx.requestOrThrow(url, { method: 'GET' })
			).json<DriveFileV2>();
			// Without it Drive would take any change.
			if (!file.etag) throw new Error('Google Drive did not return the etag of a file!');
			return { etag: file.etag, file: fromV2(file) };
		} catch (error) {
			if (getStatus(error) !== 404) throw error;
		}
	};

	/** Whether the file is gone. The next listing knows, even if Drive's own runs behind. */
	readonly isGone = async (id: string): Promise<boolean> => {
		const now = await this.get(id);
		if (now && !now.file.trashed) return false;
		this.ctx.own.removed(id, now?.file);
		return true;
	};

	/**
	 * The file as it is now. Throws when another device changed or deleted it since it was
	 * listed. Its name and folder only matter to what changes or removes those.
	 */
	private readonly check = async (id: string, key: string, withPlace: boolean) => {
		const seen = this.seen.get(id);
		const now = await this.get(id);
		if (!now || now.file.trashed) {
			this.ctx.own.removed(id, now?.file);
			throw new RemoteChangedError(key, true);
		}
		if (seen && isChanged(now.file, seen, withPlace)) {
			this.ctx.own.wrote(now.file);
			throw new RemoteChangedError(key);
		}
		return now;
	};

	/** Runs a request on the condition that the file stays as it was just now. */
	private readonly ifUnchanged = async <T>(
		{ id, key, withPlace }: { id: string; key: string; withPlace: boolean },
		send: (now: Current) => Promise<T>,
	): Promise<T> => {
		const now = await this.check(id, key, withPlace);
		try {
			return await send(now);
		} catch (error) {
			if (getStatus(error) !== REFUSED) throw error;
			// Never tried again with a new etag alone: what changed has to be compared first.
			await this.check(id, key, withPlace);
			throw new RemoteChangedError(key);
		}
	};

	private readonly change = async (
		target: { id: string; key: string; withPlace: boolean },
		send: (now: Current) => Promise<DriveFileV2>,
	): Promise<DriveFile> => {
		const file = fromV2(await this.ifUnchanged(target, send));
		await this.checkFolder(target.key, file);
		this.saw(file);
		this.ctx.own.wrote(file);
		await this.ctx.onWrote(file);
		return file;
	};

	/**
	 * Throws when the folder a file was just put in, or changed in, went to the trash meanwhile.
	 * Drive accepts that. A folder made since the last listing is known to nobody else. The file
	 * will be sent again, so this one goes too, or it would come back next to the new one.
	 */
	private readonly checkFolder = async (
		key: string,
		{ id, parents = [], trashed }: DriveFile,
	) => {
		const [parent] = parents;
		if (!trashed && (!parent || !this.seen.get(parent) || !(await this.isGone(parent)))) return;
		try {
			const stray = await this.patch(id, { labels: { trashed: true } });
			this.ctx.own.removed(id, fromV2(stray));
		} catch (error) {
			if (getStatus(error) !== 404) throw error;
			this.ctx.own.removed(id);
		}
		throw new RemoteChangedError(key, true);
	};

	/** Replaces the contents of a file. */
	readonly update = (
		{
			id,
			key,
			mtime,
			uploadType,
		}: { id: string; key: string; mtime: number; uploadType: string },
		upload: (target: UpdateTarget) => Promise<DriveFileV2>,
	) =>
		this.change({ id, key, withPlace: false }, ({ etag }) =>
			upload({
				headers: { 'If-Match': etag },
				metadata: { modifiedDate: new Date(mtime).toISOString() },
				method: 'PUT',
				url: buildUrl(DRIVE_UPLOAD_API_V2, `/files/${id}`, {
					fields: FIELDS_V2,
					modifiedDateBehavior: 'fromBody',
					uploadType,
				}),
			}),
		);

	/** Renames a file or folder, and moves it to another folder if one is given. */
	readonly move = (
		{ id, key }: { id: string; key: string },
		{ name, parentId }: { name: string; parentId?: string },
	) =>
		this.change({ id, key, withPlace: true }, async ({ etag, file: { parents = [] } }) => {
			const query: Record<string, string> = {};
			if (parentId !== undefined && !parents.includes(parentId)) {
				query.addParents = parentId;
				if (parents.length) query.removeParents = parents.join(',');
			}
			return this.patch(id, { title: name }, { etag, query });
		});

	/** What was put in a new place, unless that place went to the trash meanwhile. */
	readonly created = async (key: string, file: DriveFile): Promise<DriveFile> => {
		await this.checkFolder(key, file);
		if (file.id && file.md5Checksum) this.saw(file);
		this.ctx.own.wrote(file);
		await this.ctx.onWrote(file);
		return file;
	};

	private readonly patch = async (
		id: string,
		change: Partial<DriveFileV2>,
		{ etag, query }: { etag?: string; query?: Record<string, string> } = {},
	) => {
		const url = buildUrl(DRIVE_API_V2, `/files/${id}`, {
			fields: FIELDS_V2,
			modifiedDateBehavior: 'noChange',
			...query,
		});
		const response = await this.ctx.requestOrThrow(url, {
			body: textToUint8Array(JSON.stringify(change)),
			headers: {
				'Content-Type': 'application/json; charset=UTF-8',
				...(etag !== undefined && { 'If-Match': etag }),
			},
			method: 'PATCH',
		});
		return response.json<DriveFileV2>();
	};

	/** Moves a file to the trash, or deletes it, unless it was changed since it was listed. */
	private readonly removeFile = async (id: string, key: string, useTrash: boolean) => {
		const { own, requestOrThrow } = this.ctx;
		try {
			const trashed = await this.ifUnchanged({ id, key, withPlace: true }, ({ etag }) =>
				this.patch(id, { labels: { trashed: true } }, { etag }),
			);
			if (useTrash) return own.removed(id, fromV2(trashed));
			await requestOrThrow(buildUrl(DRIVE_API, `/files/${id}`, {}), { method: 'DELETE' });
		} catch (error) {
			// Already gone, as it should be.
			if (error instanceof RemoteChangedError && error.isGone) return;
			if (getStatus(error) !== 404) throw error;
		}
		own.removed(id);
	};

	/** The ids of everything the last listing had in a folder, the deepest last. */
	private readonly knownInside = (id: string) => {
		const inside = new Map([[id, true]]);
		const entries = this.seen.entries();
		for (const folder of inside.keys())
			for (const [child, { isDir, parent }] of entries)
				if (parent === folder) inside.set(child, isDir);
		return inside;
	};

	/** What is in a trashed folder, but was not in it when this device decided to delete it. */
	private readonly addedTo = async (id: string, known: ReadonlySet<string>) => {
		const inside = new Map<string, DriveFile>();
		const json = async (url: string) =>
			(await this.ctx.requestOrThrow(url, { method: 'GET' })).json();
		await addContents(json, inside, [id], { isTrashed: true });
		return [...inside.values()].filter(
			(file) => !file.explicitlyTrashed && !known.has(file.id),
		);
	};

	private readonly setFolderTrashed = async (id: string, isTrashed: boolean) => {
		const url = buildUrl(DRIVE_API, `/files/${id}`, { fields: WRITTEN_FIELDS });
		// Nothing removes the mark but null.
		// oxlint-disable-next-line unicorn/no-null : see above.
		const properties = { [DELETED_BY_SYNC]: isTrashed ? '1' : null };
		const response = await this.ctx.requestOrThrow(url, {
			body: textToUint8Array(JSON.stringify({ properties, trashed: isTrashed })),
			headers: { 'Content-Type': 'application/json; charset=UTF-8' },
			method: 'PATCH',
		});
		return response.json<DriveFile>();
	};

	/** Takes a folder out of the trash again. */
	readonly restoreFolder = async (id: string): Promise<DriveFile> => {
		const folder = await this.setFolderTrashed(id, false);
		this.ctx.own.wrote(folder);
		await this.ctx.trashed.delete(id);
		return folder;
	};

	/** Takes a folder out of the trash again, with the ones above it. */
	private readonly restore = async (id: string, added: Array<DriveFile>) => {
		const now = await this.get(id);
		if (!now) return this.ctx.trashed.delete(id);
		if (now.file.trashed) {
			const [parent] = now.file.parents ?? [];
			if (parent && (await this.ctx.trashed.get(parent))) await this.restore(parent, []);
			await this.restoreFolder(id);
		}
		await this.ctx.trashed.delete(id);
		for (const { explicitlyTrashed: _, ...file } of added) this.ctx.own.wrote(file);
	};

	/**
	 * Drive would take a folder to the trash with whatever is in it by then. So each file goes on
	 * its own, on the condition that it was not edited, and folders only once they are empty.
	 */
	private readonly removeFolder = async (id: string, key: string, useTrash: boolean) => {
		const { own, trashed } = this.ctx;
		const inside = this.knownInside(id);
		const known = new Set(inside.keys());
		const files = [...inside].filter(([, isDir]) => !isDir).map(([file]) => file);
		const results = await Promise.allSettled(
			files.map((file) => this.removeFile(file, key, useTrash)),
		);
		for (const result of results) if (result.status === 'rejected') throw result.reason;
		const folders = [...inside].filter(([, isDir]) => isDir).map(([folder]) => folder);
		/* oxlint-disable no-await-in-loop : a folder goes after the ones in it. */
		for (const folder of folders.toReversed()) {
			const now = await this.check(folder, key, true).catch((error: unknown) => {
				if (error instanceof RemoteChangedError && error.isGone) return;
				throw error;
			});
			if (!now) continue;
			await trashed.set(folder, { at: Date.now(), key, known: [...known] });
			own.removed(folder, await this.setFolderTrashed(folder, true));
			const added = await this.addedTo(folder, known);
			if (added.length) {
				await this.restore(folder, added);
				throw new RemoteChangedError(key);
			}
		}
		/* oxlint-enable no-await-in-loop */
	};

	/**
	 * Drive may list a note that was added to a folder only a while after the folder was deleted
	 * here. So deleted folders are looked at again, and come back if there is one.
	 */
	readonly recheckTrashed = async () => {
		for (const [id, { at, key, known }] of await this.ctx.trashed.entries()) {
			// oxlint-disable-next-line no-await-in-loop : there are few, and one may restore another.
			const added = await this.addedTo(id, new Set(known));
			if (added.length) {
				this.ctx.log(
					`Something was added to \`${key}\` while it was deleted. Restoring it.`,
				);
				// oxlint-disable-next-line no-await-in-loop : see above.
				await this.restore(id, added);
			} else if (Date.now() - at > LISTED_AFTER)
				// oxlint-disable-next-line no-await-in-loop : see above.
				await this.ctx.trashed.delete(id);
		}
	};

	/** Deletes a file or folder, unless it, or anything in it, was edited or added elsewhere. */
	readonly remove = (id: string, key: string, useTrash: boolean) =>
		isFolder(key) ? this.removeFolder(id, key, useTrash) : this.removeFile(id, key, useTrash);

	/** Files with the same path as another, and how to do away with them. */
	readonly describeTwins = (key: string, others: Array<DriveFile>): Array<Twin> =>
		others.map((other) => ({
			discard: async (onClaimed) => {
				await onClaimed?.();
				this.ctx.log(`Two files on Drive are named \`${key}\`. Making them one.`);
				await this.removeFile(other.id, key, true);
			},
			uid: toFileStat(key, other).uid,
		}));
}
