import type { ListReporter, RootFs } from '@/fs/interface';
import type { Request, RequestParam, RequestResponse } from '@/modules/registrar';
import type { DatabaseSync, StoreSync } from '@/shared/key-value-store';
import type { Binary, FileStat, Stat, Twin } from '@/types';
import RemoteChangedError from '@/fs/remote-changed';
import { textToUint8Array } from '@/shared/binary';
import { getStatus } from '@/shared/error';
import { basename, dirname, isFolder } from '@/shared/path';
import createRangeReadStream from '@/shared/read-stream';
import { chunkSize, concurrency } from '@/utils/pipe';
import type { DriveFile, DriveFileList } from './api';
import type { DriveFileV2 } from './api-v2';
import type { RemoteScan, SnapshotDB } from './changes';
import type { OwnChange } from './own-changes';
import type { Seen } from './safe-writes';
import type { ScanProgress } from './tree';
import type { UploadOptions } from './upload';
import type { RequestOrThrow } from './vault-tag';
import {
	DRIVE_API,
	DRIVE_UPLOAD_API,
	FILE_FIELDS,
	FOLDER_MIME,
	buildUrl,
	driveError,
	escapeQuery,
	toFileStat,
} from './api';
import { applyChanges, fullScanReason, getStartToken, snapshotStore } from './changes';
import OwnChanges from './own-changes';
import SafeWrites, { WRITTEN_FIELDS } from './safe-writes';
import { addContents, groupByName } from './tree';
import { guessMimeType, resumableUpload, singleUpload } from './upload';
import { findFolderByTag, getLocalVaultId, reconcileTag, tagCreatedFolder } from './vault-tag';

type Target = Omit<UploadOptions, 'request'>;

export type GdriveFsOptions = {
	userId: string;
	useTrash: boolean;
	remoteScan?: RemoteScan;
};

export type GdriveDB = DatabaseSync<
	{
		gdriveIds: string;
		gdriveOwnChanges: OwnChange;
		gdriveSeen: Seen;
		gdriveTwins: Array<string>;
	},
	{ gdriveIdsMarker?: string }
>;

const ROOT_ID = 'root';

function notFoundError(key: string): Error {
	const error = new Error(`Google Drive: ${key} does not exist.`);
	(error as { status?: number }).status = 404;
	return error;
}

/**
 * Google Drive stores files by immutable id inside real folders, while
 * Smart Sync speaks path keys. Fs translates keys to ids
 * and caches the mapping.
 *
 * Limitation: cannot download a file with known key but not cached ID, this is
 * fine in current implementation (impossible to happen).
 */
export default class GdriveFs implements RootFs {
	/** Path key (`'/'`, `folder/`, `folder/note.md`) to Drive file id. */
	private readonly ids: StoreSync<string>;
	/** Further folders with the same path, by key. Together they are one folder. */
	private readonly twins: StoreSync<Array<string>>;
	private readonly writes: SafeWrites;
	private readonly ownChanges: OwnChanges;
	private readonly snapshots: ReturnType<typeof snapshotStore>;
	private readonly log: (line: string) => void;
	private readonly onScan?: ScanProgress;
	private readonly persistentDB?: SnapshotDB;
	/** The vault's base folder key; only this key gets the vault-id tag (#78). */
	private readonly rootKey?: string;

	constructor(
		private readonly request: Request,
		private readonly options: GdriveFsOptions,
		memoryDB: GdriveDB,
		{
			persistentDB,
			log,
			onScan,
			rootKey,
		}: {
			persistentDB?: SnapshotDB;
			log?: (line: string) => void;
			onScan?: ScanProgress;
			rootKey?: string;
		} = {},
	) {
		this.snapshots = snapshotStore(persistentDB);
		this.persistentDB = persistentDB;
		this.onScan = onScan;
		this.rootKey = rootKey;
		this.log = log ?? (() => {});
		this.ids = memoryDB.getStore('gdriveIds');
		this.twins = memoryDB.getStore('gdriveTwins');
		const ownChanges = memoryDB.getStore('gdriveOwnChanges');
		this.ownChanges = new OwnChanges(ownChanges);
		this.writes = new SafeWrites({
			own: this.ownChanges,
			requestOrThrow: (url, params) => this.requestOrThrow(url, params),
			seen: memoryDB.getStore('gdriveSeen'),
		});
		if (memoryDB.getMeta('gdriveIdsMarker') !== this.getUid()) {
			this.ids.clear();
			this.twins.clear();
			ownChanges.clear();
			this.writes.clear();
			memoryDB.setMeta('gdriveIdsMarker', this.getUid());
		}
	}

	getUid(): string {
		return `gdrive~${this.options.userId}`;
	}

	private async requestOrThrow(url: string, params: RequestParam = {}): Promise<RequestResponse> {
		const response = await this.request(url, { ...params, throw: false });
		if (response.status >= 200 && response.status < 300) return response;
		throw driveError(response, `Google Drive request failed: ${params.method} ${url}`);
	}

	private resolveId(key: string): string | undefined {
		if (key === '/') return ROOT_ID;
		return this.ids.get(key);
	}

	/** Forgets where `key` and what is in it are, or remembers it under another key. */
	private dropCache(key: string, newKey?: string): void {
		const update = <T>(store: StoreSync<T>, cachedKey: string) => {
			const value = store.get(cachedKey);
			store.delete(cachedKey);
			if (newKey !== undefined && value !== undefined)
				store.set(newKey + cachedKey.slice(key.length), value);
		};
		const isInside = (cachedKey: string) =>
			cachedKey === key || (isFolder(key) && cachedKey.startsWith(key));
		for (const cachedKey of [...this.ids.keys()].filter(isInside)) update(this.ids, cachedKey);
		for (const cachedKey of [...this.twins.keys()].filter(isInside))
			update(this.twins, cachedKey);
	}

	/** Leaves the folders above `key` that are in the trash out of the next listing. */
	private async forgetTrashedFolders(key: string): Promise<void> {
		for (let parent = dirname(key); parent !== '/'; parent = dirname(parent)) {
			if (parent === this.rootKey) return;
			for (const id of [this.resolveId(parent) ?? [], this.twins.get(parent) ?? []].flat())
				// oxlint-disable-next-line no-await-in-loop : a few at most, and hardly ever.
				await this.writes.isGone(id);
		}
	}

	/**
	 * Walks the path chain of `key` from root with fresh queries, ignoring and
	 * refreshing the cache along the way.
	 */
	private async resolveIdFresh(key: string): Promise<string | undefined> {
		if (key === '/') return ROOT_ID;
		const segments = key.split('/').filter((segment) => segment !== '');
		let parentId = ROOT_ID;
		let prefix = '';
		for (const [index, segment] of segments.entries()) {
			const last = index === segments.length - 1;
			const childKey = `${prefix}${segment}${last && !isFolder(key) ? '' : '/'}`;
			const folder = !last || isFolder(key);
			const response = await this.requestOrThrow(
				buildUrl(DRIVE_API, '/files', {
					fields: 'files(id)',
					pageSize: '1',
					q: `'${parentId}' in parents and name = '${escapeQuery(segment)}' and mimeType ${folder ? '=' : '!='} '${FOLDER_MIME}' and trashed = false`,
				}),
				{ method: 'GET' },
			);
			const id = response.json<DriveFileList>().files?.[0]?.id;
			if (!id) return undefined;
			this.ids.set(childKey, id);
			parentId = id;
			prefix = childKey;
		}
		return parentId;
	}

	/**
	 * Resolves the vault's base folder: by its path first, then by its id tag if the path
	 * moved (that tag is device-local, written here once this device has adopted or chosen
	 * one). Only called for `rootKey`; any other key keeps the plain path lookup.
	 */
	private async resolveRoot(key: string): Promise<string | undefined> {
		const byPath = this.resolveId(key) ?? (await this.resolveIdFresh(key));
		if (!this.persistentDB) return byPath;
		const localId = await getLocalVaultId(this.persistentDB);
		const requestOrThrow: RequestOrThrow = (url, params) => this.requestOrThrow(url, params);
		if (byPath !== undefined) {
			await reconcileTag(requestOrThrow, byPath, localId, {
				log: this.log,
				persistentDB: this.persistentDB,
			});
			return byPath;
		}
		if (localId === undefined) return undefined;
		const found = await findFolderByTag(requestOrThrow, localId);
		if (found?.trashed)
			throw new Error(
				'This vault’s Drive folder is in the trash; restore it or pick another.',
			);
		if (!found) return undefined;
		this.ids.set(key, found.id);
		return found.id;
	}

	/** Uploads to `key`: a new file, or the next version of the one that is there. */
	private async upload(
		key: string,
		stat: FileStat,
		uploadType: 'multipart' | 'resumable',
		send: <T extends object>(target: Target) => Promise<T>,
	): Promise<string> {
		const existing = this.resolveId(key);
		let file: DriveFile;
		try {
			file =
				existing === undefined
					? this.writes.created(key, await send(this.newFile(key, stat, uploadType)))
					: await this.writes.update(
							{ id: existing, key, mtime: stat.mtime, uploadType },
							(target) => send<DriveFileV2>(target),
						);
		} catch (error) {
			const isGone =
				error instanceof RemoteChangedError ? error.isGone : getStatus(error) === 404;
			if (isGone) await this.forgetTrashedFolders(key);
			// A 404 here means that the folder was deleted for good.
			throw isGone ? new RemoteChangedError(key, true) : error;
		}
		if (file.id) this.ids.set(key, file.id);
		return file.md5Checksum ?? `${stat.mtime}~${stat.size}`;
	}

	private newFile(key: string, stat: FileStat, uploadType: string): Target {
		const parentId = this.resolveId(dirname(key));
		// Drive would put it at the top of My Drive.
		if (!parentId) throw new Error(`Parent is not created when creating "${key}"!`);
		return {
			metadata: {
				mimeType: guessMimeType(basename(key)),
				modifiedTime: new Date(stat.mtime).toISOString(),
				name: basename(key),
				parents: [parentId],
			},
			method: 'POST',
			url: buildUrl(DRIVE_UPLOAD_API, '/files', { fields: WRITTEN_FIELDS, uploadType }),
		};
	}

	async read(key: string): Promise<Binary> {
		const id = this.resolveId(key);
		if (id === undefined) throw notFoundError(key);
		const response = await this.requestOrThrow(
			buildUrl(DRIVE_API, `/files/${id}`, { alt: 'media' }),
			{ method: 'GET' },
		);
		return response.bytes();
	}

	readStream(key: string, { size }: FileStat) {
		const id = this.resolveId(key);
		if (id === undefined) throw notFoundError(key);
		const url = buildUrl(DRIVE_API, `/files/${id}`, { alt: 'media' });
		return createRangeReadStream({
			chunkSize,
			concurrency,
			requestRange: async (start, endInclusive) => {
				const response = await this.requestOrThrow(url, {
					headers: { Range: `bytes=${start}-${endInclusive}` },
					method: 'GET',
				});
				return response.bytes();
			},
			size,
		});
	}

	write(key: string, value: Binary, stat: FileStat): Promise<string> {
		const mimeType = guessMimeType(basename(key));
		return this.upload(key, stat, 'multipart', (target) =>
			singleUpload({ ...target, mimeType, request: this.request }, value),
		);
	}

	writeStream(key: string, value: ReadableStream<Binary>, stat: FileStat): Promise<string> {
		return this.upload(key, stat, 'resumable', (target) =>
			resumableUpload({ ...target, request: this.request, size: stat.size }, value),
		);
	}

	async delete(key: string): Promise<void> {
		const id = this.resolveId(key);
		if (id === undefined) return;
		for (const each of [id, ...(this.twins.get(key) ?? [])])
			// oxlint-disable-next-line no-await-in-loop : there is hardly ever more than one.
			await this.writes.remove(each, key, this.options.useTrash);
		this.dropCache(key);
	}

	async move(oldKey: string, newKey: string): Promise<void> {
		const id = this.resolveId(oldKey);
		if (id === undefined) throw notFoundError(oldKey);
		let parentId: string | undefined;
		if (dirname(oldKey) !== dirname(newKey)) {
			parentId = this.resolveId(dirname(newKey));
			if (!parentId) throw new Error(`Parent not created when moving to "${newKey}"!`);
		}
		const target = { name: basename(newKey), parentId };
		for (const each of [id, ...(this.twins.get(oldKey) ?? [])])
			// oxlint-disable-next-line no-await-in-loop : there is hardly ever more than one.
			await this.writes.move({ id: each, key: oldKey }, target);
		// It, or what is in it, may be written to under its new name next.
		this.dropCache(oldKey, newKey);
	}

	/** Drive folders always need an existing parent id, so missing parents are created regardless of `recursive`. */
	async mkdir(key: string, recursive: boolean): Promise<void> {
		const parent = dirname(key);
		let parentId = this.resolveId(parent);
		if (!parentId && recursive) {
			await this.mkdir(parent, true);
			parentId = this.resolveId(parent);
		}
		if (!parentId) throw new Error(`Parent is not created when creating "${key}"!`);
		const response = await this.requestOrThrow(
			buildUrl(DRIVE_API, '/files', { fields: FILE_FIELDS }),
			{
				body: textToUint8Array(
					JSON.stringify({
						mimeType: FOLDER_MIME,
						name: basename(key),
						parents: [parentId],
					}),
				),
				headers: { 'Content-Type': 'application/json; charset=UTF-8' },
				method: 'POST',
			},
		);
		const created = response.json<DriveFile>();
		if (!created.id) throw new Error('Google Drive did not return an id for a created folder!');
		this.ids.set(key, created.id);
		this.ownChanges.wrote(created);
		if (key === this.rootKey && this.persistentDB) {
			const localId = await getLocalVaultId(this.persistentDB);
			await this.persistentDB.setMeta(
				'gdriveVaultId',
				await tagCreatedFolder(
					(url, params) => this.requestOrThrow(url, params),
					created.id,
					localId,
					this.log,
				),
			);
		}
	}

	async stat(key: string): Promise<Stat> {
		const parentId = this.resolveId(dirname(key));
		if (!parentId) throw notFoundError(key);
		const url = buildUrl(DRIVE_API, '/files', {
			fields: `files(${FILE_FIELDS})`,
			orderBy: 'modifiedTime desc',
			pageSize: '1',
			q: `'${parentId}' in parents and name = '${escapeQuery(basename(key))}' and trashed = false`,
		});
		const response = await this.requestOrThrow(url, { method: 'GET' });
		const entry = response.json<DriveFileList>().files?.[0];
		if (!entry) throw notFoundError(key);
		return toFileStat(key, entry);
	}

	// When Smart Sync calls `exists()`, the only possibility is that something is unexpected, don't trust cache here
	async exists(key: string): Promise<boolean> {
		if (key === this.rootKey) return (await this.resolveRoot(key)) !== undefined;
		return (await this.resolveIdFresh(key)) !== undefined;
	}

	private readonly getJson = async (url: string) =>
		(await this.requestOrThrow(url, { method: 'GET' })).json();

	/** Everything in the folder, from the changes since the last scan when that is allowed. */
	private async listEverything(rootId: string): Promise<Array<DriveFile>> {
		if (this.options.remoteScan !== 'changes') {
			this.log('Drive scan: full scan (setting).');
			return this.ownChanges.correct(await this.listTree(rootId));
		}
		const { userId } = this.options;
		const snapshot = await this.snapshots.load();
		let reason = fullScanReason(snapshot, { rootId, userId });
		if (snapshot && !reason)
			try {
				const { snapshot: next, changed } = await applyChanges(
					this.getJson,
					{ ...snapshot, files: this.ownChanges.addTo(snapshot.files) },
					this.ownChanges.isGone,
				);
				await this.snapshots.save(next);
				this.ownChanges.saved();
				this.log(`Drive scan: changes only (${changed} change(s)).`);
				return next.files;
			} catch {
				// An expired token or a failed page: the full scan below starts over.
				reason = 'changes could not be read';
			}
		this.log(`Drive scan: full scan (${reason}).`);
		const token = await getStartToken(this.getJson);
		const files = this.ownChanges.correct(await this.listTree(rootId));
		await this.snapshots.save({ files, rootId, scannedAt: Date.now(), token, userId });
		this.ownChanges.saved();
		return files;
	}

	private async listTree(rootId: string): Promise<Array<DriveFile>> {
		const files = new Map<string, DriveFile>();
		await addContents(this.getJson, files, [rootId], { onProgress: this.onScan });
		return [...files.values()];
	}

	private describeTwins(key: string, others: Array<DriveFile>): Array<Twin> {
		return others.map((other) => ({
			discard: async (onClaimed) => {
				await onClaimed();
				this.log(`Two files on Drive are named \`${key}\`. Making them one.`);
				await this.writes.remove(other.id, key, true);
			},
			uid: toFileStat(key, other).uid,
		}));
	}

	/**
	 * Fetches everything in the folder first, then walks its tree so the reporter
	 * can steer traversal.
	 */
	async list(key: string, reporter: ListReporter): Promise<Array<Stat>> {
		const startId =
			key === this.rootKey
				? await this.resolveRoot(key)
				: (this.resolveId(key) ?? (await this.resolveIdFresh(key)));
		if (startId === undefined) throw notFoundError(key);
		const all = await this.listEverything(startId);

		this.ids.clear();
		this.twins.clear();
		this.ids.set(key, startId);
		this.writes.clear();
		const childrenByParent = new Map<string, Array<DriveFile>>();
		for (const file of all) {
			if (file.mimeType !== FOLDER_MIME) this.writes.saw(file);
			const parent = file.parents?.[0];
			if (!parent) continue;
			const siblings = childrenByParent.get(parent);
			if (siblings) siblings.push(file);
			else childrenByParent.set(parent, [file]);
		}

		const results: Array<Stat> = [];
		const total = all.length;
		let completed = 0;
		const walk = async (folderIds: Array<string>, prefix: string): Promise<void> => {
			const children = folderIds.flatMap((id) => childrenByParent.get(id) ?? []);
			for (const [entry, ...others] of groupByName(children)) {
				const folder = entry.mimeType === FOLDER_MIME;
				const childKey = `${prefix}${entry.name}${folder ? '/' : ''}`;
				completed++;
				const verdict = await reporter({ completed, current: childKey, total });
				if (verdict === 'exclude') continue;
				this.ids.set(childKey, entry.id);
				if (folder) {
					results.push({ isDir: true, key: childKey });
					const twins = others.map(({ id }) => id);
					if (twins.length) this.twins.set(childKey, twins);
					if (verdict === 'advance') await walk([entry.id, ...twins], childKey);
				} else
					results.push({
						...toFileStat(childKey, entry),
						...(others.length && { twins: this.describeTwins(childKey, others) }),
					});
			}
		};
		await walk([startId], key === '/' ? '' : key);
		return results;
	}
}
