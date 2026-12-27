import type { RequestParam, RequestResponse } from '@/modules/registrar';
import type { StoreSync } from '@/shared/key-value-store';
import RemoteChangedError from '@/fs/remote-changed';
import { textToUint8Array } from '@/shared/binary';
import { getStatus } from '@/shared/error';
import type { DriveFile } from './api';
import type { DriveFileV2 } from './api-v2';
import type OwnChanges from './own-changes';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl } from './api';
import { DRIVE_API_V2, DRIVE_UPLOAD_API_V2, FIELDS_V2, fromV2 } from './api-v2';
import { addContents } from './tree';

/** What Drive is asked to say about a file that was just created or trashed. */
export const WRITTEN_FIELDS = `${FILE_FIELDS},trashed`;

const REFUSED = 412;

/** What the last listing said about a file. */
export type Seen = { md5: string; name: string };
type Current = { etag: string; file: DriveFile };
export type UpdateTarget = {
	headers: Record<string, string>;
	metadata: object;
	method: 'PUT';
	url: string;
};

const describe = ({ md5Checksum = '', name }: DriveFile): Seen => ({ md5: md5Checksum, name });

function isChanged(file: DriveFile, seen: Seen, withName: boolean) {
	const { md5, name } = describe(file);
	return md5 !== seen.md5 || (withName && name !== seen.name);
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
			own: OwnChanges;
			requestOrThrow: (url: string, params: RequestParam) => Promise<RequestResponse>;
			seen: StoreSync<Seen>;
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
	 * listed. The name only matters to what changes or removes the name.
	 */
	private readonly check = async (id: string, key: string, withName: boolean) => {
		const seen = this.seen.get(id);
		const now = await this.get(id);
		if (!now || now.file.trashed) {
			this.ctx.own.removed(id, now?.file);
			throw new RemoteChangedError(key, true);
		}
		if (seen && isChanged(now.file, seen, withName)) {
			this.ctx.own.wrote(now.file);
			throw new RemoteChangedError(key);
		}
		return now;
	};

	/** Runs a request on the condition that the file stays as it was just now. */
	private readonly ifUnchanged = async <T>(
		{ id, key, withName }: { id: string; key: string; withName: boolean },
		send: (now: Current) => Promise<T>,
	): Promise<T> => {
		const now = await this.check(id, key, withName);
		try {
			return await send(now);
		} catch (error) {
			if (getStatus(error) !== REFUSED) throw error;
			// Never tried again with a new etag alone: what changed has to be compared first.
			await this.check(id, key, withName);
			throw new RemoteChangedError(key);
		}
	};

	private readonly change = async (
		target: { id: string; key: string; withName: boolean },
		send: (now: Current) => Promise<DriveFileV2>,
	): Promise<DriveFile> => {
		const file = fromV2(await this.ifUnchanged(target, send));
		// Its folder went to the trash in the same moment, which leaves the file's etag alone.
		if (file.trashed) {
			this.ctx.own.removed(target.id, file);
			throw new RemoteChangedError(target.key, true);
		}
		this.saw(file);
		this.ctx.own.wrote(file);
		return file;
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
		this.change({ id, key, withName: false }, ({ etag }) =>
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
		this.change({ id, key, withName: true }, async ({ etag, file: { parents = [] } }) => {
			const query: Record<string, string> = {};
			if (parentId !== undefined && !parents.includes(parentId)) {
				query.addParents = parentId;
				if (parents.length) query.removeParents = parents.join(',');
			}
			return this.patch(id, { title: name }, { etag, query });
		});

	/** What was put in a new place, unless that place went to the trash meanwhile. */
	readonly created = (key: string, file: DriveFile): DriveFile => {
		if (file.trashed) throw new RemoteChangedError(key, true);
		if (file.id && file.md5Checksum) this.saw(file);
		this.ctx.own.wrote(file);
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

	/** Files in a folder that this device never saw as they are now. */
	private readonly unseenInside = async (id: string) => {
		const inside = new Map<string, DriveFile>();
		const json = async (url: string) =>
			(await this.ctx.requestOrThrow(url, { method: 'GET' })).json();
		await addContents(json, inside, [id], { isTrashed: true });
		return [...inside.values()].filter((file) => {
			if (file.explicitlyTrashed || file.mimeType === FOLDER_MIME) return false;
			const seen = this.seen.get(file.id);
			return !seen || isChanged(file, seen, false);
		});
	};

	/**
	 * Deletes a file or folder, unless it, or anything in it, was edited or added elsewhere since
	 * it was listed. It goes by way of the trash, as a folder can only be checked once it is there.
	 */
	readonly remove = async (id: string, key: string, useTrash: boolean) => {
		const { own, requestOrThrow } = this.ctx;
		try {
			const trashed = fromV2(
				await this.ifUnchanged({ id, key, withName: true }, ({ etag }) =>
					this.patch(id, { labels: { trashed: true } }, { etag }),
				),
			);
			const unseen = trashed.mimeType === FOLDER_MIME ? await this.unseenInside(id) : [];
			if (unseen.length) {
				own.wrote(fromV2(await this.patch(id, { labels: { trashed: false } })));
				for (const { explicitlyTrashed: _, ...file } of unseen) own.wrote(file);
				throw new RemoteChangedError(key);
			}
			if (useTrash) return own.removed(id, trashed);
			await requestOrThrow(buildUrl(DRIVE_API, `/files/${id}`, {}), { method: 'DELETE' });
		} catch (error) {
			// Already gone, as it should be.
			if (error instanceof RemoteChangedError && error.isGone) return;
			if (getStatus(error) !== 404) throw error;
		}
		own.removed(id);
	};
}
