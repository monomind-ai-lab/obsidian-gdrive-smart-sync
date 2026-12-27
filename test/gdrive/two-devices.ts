// Devices with a vault in memory that sync, through the whole plugin core, with one Drive in
// memory. That Drive behaves as the real one where it matters: version 2 of its interface refuses
// a change whose `If-Match` is out of date, version 3 takes every one, names need not be unique,
// what is in a trashed folder still takes changes and does not say that it is in the trash, and
// changes are listed only after `catchUp`, as are new files if asked. Each request can be held up.

import { memoryFs, memoryRecords } from '$/support/memory-fs';
import type { Fs } from '@/fs';
import type { RequestParam } from '@/modules/registrar';
import type { SyncOptions, SyncTerminateReason } from '@/modules/sync';
import type { ConflictChoice } from '@/sync/conflict-desk';
import type { Binary } from '@/types';
import { hierarchicalOptimizer, optimizationCompanionWrapper, optimizationWrapper } from '@/fs';
import GdriveFs from '@/gdrive/fs';
import Sync from '@/modules/sync';
import { openMemoryDB } from '@/shared/key-value-store';
import Md5 from '@/shared/md5';
import smartMergeResolver from '@/smart-merge/resolver';
import smartMergeBaseTextWrapper from '@/smart-merge/wrapper';
import { bidirectionalDecider } from '@/sync';
import persistentDB from './persistent-db';

type Entry = {
	id: string;
	mimeType: string;
	name: string;
	parents: Array<string>;
	createdTime: string;
	modifiedTime: string;
	/** The texts it had, the current one last. None for a folder. */
	texts: Array<Binary>;
	trashed: boolean;
	properties: Record<string, string>;
	version: number;
	etag: string;
};
type Kind = 'create' | 'delete' | 'get' | 'list' | 'patch' | 'read' | 'upload';
/** Awaited before Drive handles a request, and after it did but before the device hears of it. */
type Hook = (kind: Kind, name: string) => Promise<void> | void;
type Call = { body?: Binary; id: string; isV2: boolean; searchParams: URLSearchParams };

const decode = (data: Binary) => new TextDecoder('latin1').decode(data);
const encode = (text: string): Binary => Uint8Array.from(text, (char) => char.codePointAt(0) ?? 0);

const answer = (value: unknown, status = 200) => ({
	bytes: () => value as Binary,
	headers: {},
	json: () => structuredClone(value),
	status,
	text: () => '',
});
const refuse = (status: number) => answer({ error: { message: 'Refused' } }, status);

function kindOf(id: string | undefined, method: string, isUpload: boolean): Kind {
	if (method === 'GET') return id ? 'get' : 'list';
	if (method === 'DELETE') return 'delete';
	if (method === 'POST') return 'create';
	return isUpload ? 'upload' : 'patch';
}

/** The metadata and the contents of an upload. */
function parts(body: Binary) {
	const all = decode(body).split(/\r\n--smart-sync-[\da-f-]+(?:--)?(?:\r\n)?|\r\n\r\n/u);
	return [all[1], all[3]];
}

function describe(entry: Entry, isV2 = false) {
	const { createdTime, etag, id, mimeType, modifiedTime, name, parents, texts } = entry;
	const data = texts.at(-1);
	const file = {
		id,
		mimeType,
		version: String(entry.version),
		...(data && { md5Checksum: new Md5().update(data).digest() }),
	};
	const size = data && String(data.byteLength);
	return isV2
		? {
				...file,
				createdDate: createdTime,
				etag,
				fileSize: size,
				labels: { trashed: entry.trashed },
				modifiedDate: modifiedTime,
				parents: parents.map((parent) => ({ id: parent })),
				title: name,
			}
		: {
				...file,
				createdTime,
				explicitlyTrashed: entry.trashed,
				modifiedTime,
				name,
				parents,
				properties: entry.properties,
				size,
				trashed: entry.trashed,
			};
}

export class FakeDrive {
	private readonly files = new Map<string, Entry>();
	private readonly feed: Array<string> = [];
	private readonly late: Array<string> = [];
	private count = 0;
	private readonly unlisted = new Set<string>();
	/** New files are missing from the listings of their folder until `catchUp`. */
	isListingLate = false;

	private isTrashed({ parents: [parent], trashed }: Entry): boolean {
		const folder = this.files.get(parent);
		return trashed || (folder !== undefined && this.isTrashed(folder));
	}

	private touch(entry: Entry, isV2: boolean) {
		entry.version = ++this.count;
		entry.etag = `"${this.count}"`;
		this.late.push(entry.id);
		const told = answer(describe(entry, isV2));
		// Drive does this a moment later, to the version alone.
		entry.version = ++this.count;
		return told;
	}

	catchUp() {
		this.feed.push(...this.late.splice(0));
		this.unlisted.clear();
	}

	private path({ name, parents: [parent] }: Entry): string {
		const folder = this.files.get(parent);
		return folder ? `${this.path(folder)}/${name}` : name;
	}

	/** Paths and texts of the files a person would see, in the order they were made. */
	list(): Array<[path: string, text: string]> {
		return [...this.files.values()]
			.filter((entry) => entry.texts.length && !this.isTrashed(entry))
			.map((entry) => [this.path(entry), decode(entry.texts.at(-1) as Binary)]);
	}

	/** Paths of the folders that are not in the trash. */
	folders(): Array<string> {
		return [...this.files.values()]
			.filter((entry) => !entry.texts.length && !this.isTrashed(entry))
			.map((entry) => this.path(entry));
	}

	/** Leaves a file out of listings until `catchUp`. */
	hide(name: string) {
		for (const { id, name: own } of this.files.values())
			if (own === name) this.unlisted.add(id);
	}

	/** What a person does in Drive itself. */
	trash(name: string) {
		const entry = [...this.files.values()].find(
			(file) => file.name === name && !file.trashed,
		) as Entry;
		entry.trashed = true;
		this.touch(entry, true);
	}

	/** Moves a file or folder to a place outside of the vault's folder. */
	moveOut(name: string) {
		const entry = [...this.files.values()].find((file) => file.name === name) as Entry;
		entry.parents = [];
		this.touch(entry, true);
	}

	/** Deletes a file or folder for good, with all that is in it. */
	erase(name: string) {
		const erase = (id: string) => {
			for (const file of this.files.values()) if (file.parents.includes(id)) erase(file.id);
			this.files.delete(id);
			this.late.push(id);
		};
		for (const file of this.files.values()) if (file.name === name) erase(file.id);
	}

	/** A folder out of the trash brings back all in it, also what was deleted before it. */
	private revive(folder: string) {
		for (const entry of this.files.values())
			if (entry.parents.includes(folder)) {
				entry.trashed = false;
				this.revive(entry.id);
			}
	}

	texts() {
		return Object.fromEntries(this.list());
	}

	history(name: string) {
		return [...this.files.values()].find((file) => file.name === name)?.texts.map(decode) ?? [];
	}

	request = (before: Hook, after: Hook) => async (url: string, params: RequestParam) => {
		const { pathname, searchParams } = new URL(url);
		const { method = 'GET' } = params;
		const id = /files\/(?<id>[^/]+)$/u.exec(pathname)?.groups?.id;
		const kind =
			searchParams.get('alt') === 'media'
				? 'read'
				: kindOf(id, method, pathname.startsWith('/upload'));
		const name = this.files.get(id ?? '')?.name ?? '';
		await before(kind, name);
		const isV2 = pathname.includes('/drive/v2/');
		const call = { body: params.body as Binary, id: id ?? '', isV2, searchParams };
		const entry = this.files.get(call.id);
		const condition = isV2 ? params.headers?.['If-Match'] : undefined;
		const told = pathname.includes('/changes')
			? this.changes(searchParams.get('pageToken'))
			: id && !entry
				? refuse(404)
				: condition !== undefined && condition !== entry?.etag
					? refuse(412)
					: this.handle(kind, call, entry as Entry);
		await after(kind, name);
		return told;
	};

	private changes(since: string | null) {
		const token = String(this.feed.length);
		if (since === null) return answer({ startPageToken: token });
		return answer({
			changes: this.feed.slice(Number(since)).map((fileId) => {
				const entry = this.files.get(fileId);
				return entry ? { file: describe(entry), fileId } : { fileId, removed: true };
			}),
			newStartPageToken: token,
		});
	}

	private handle(kind: Kind, { body, id, isV2, searchParams }: Call, entry: Entry) {
		if (kind === 'list') return this.query(searchParams.get('q') ?? '');
		if (kind === 'create') return this.create(body as Binary);
		if (kind === 'get') return answer(describe(entry, isV2));
		if (kind === 'read') return answer(entry.texts.at(-1));
		if (kind === 'delete') {
			this.files.delete(id);
			this.late.push(id);
			return answer({});
		}
		if (kind === 'upload') {
			const [metadata, text] = parts(body as Binary);
			entry.texts.push(encode(text));
			entry.modifiedTime = (JSON.parse(metadata) as { modifiedDate: string }).modifiedDate;
		} else {
			const change = JSON.parse(decode(body as Binary)) as {
				labels?: { trashed: boolean };
				properties?: Array<{ key: string; value: string }> | Record<string, string>;
				title?: string;
				trashed?: boolean;
			};
			entry.name = change.title ?? entry.name;
			const wasTrashed = entry.trashed;
			entry.trashed = change.labels?.trashed ?? change.trashed ?? entry.trashed;
			if (wasTrashed && !entry.trashed) this.revive(id);
			Object.assign(
				entry.properties,
				Array.isArray(change.properties)
					? Object.fromEntries(change.properties.map(({ key, value }) => [key, value]))
					: change.properties,
			);
			entry.parents = searchParams.get('addParents')?.split(',') ?? entry.parents;
		}
		return this.touch(entry, isV2);
	}

	private query(query: string) {
		const wanted = /name = '(?<name>[^']*)' and (?:mimeType (?<sign>!?=) )?/u.exec(
			query,
		)?.groups;
		return answer({
			files: [...this.files.values()]
				.filter(
					(entry) =>
						!this.unlisted.has(entry.id) &&
						query.includes(`'${entry.parents[0]}'`) &&
						(!wanted || wanted.name === entry.name) &&
						(!wanted?.sign || (wanted.sign === '=') === !entry.texts.length) &&
						(!query.includes('trashed = false') || !this.isTrashed(entry)),
				)
				.map((entry) => describe(entry)),
		});
	}

	private create(body: Binary) {
		const hasText = decode(body).startsWith('--');
		const [metadata, text] = hasText ? parts(body) : [decode(body), ''];
		const id = `file-${++this.count}`;
		const createdTime = new Date(1_700_000_000_000 + this.count * 1000).toISOString();
		const entry: Entry = {
			createdTime,
			etag: '',
			mimeType: '',
			modifiedTime: createdTime,
			name: '',
			parents: [],
			...(JSON.parse(metadata) as Partial<Entry>),
			id,
			properties: {},
			texts: hasText ? [encode(text)] : [],
			trashed: false,
			version: 0,
		};
		this.files.set(id, entry);
		if (this.isListingLate) this.unlisted.add(id);
		return this.touch(entry, false);
	}
}

const nothing: Hook = () => {};

export function driveDevice(
	drive: FakeDrive,
	{
		remoteScan = 'changes',
		useTrash = true,
	}: { remoteScan?: 'changes' | 'full'; useTrash?: boolean } = {},
) {
	const vault = memoryFs('vault');
	const records = memoryRecords();
	const hooks = { after: nothing, before: nothing };
	const logs: Array<string> = [];
	const lastingDB = persistentDB();
	const bases = openMemoryDB(`base-${crypto.randomUUID()}`) as never as {
		getStore: (name: string) => never;
	};
	const openMemory = () => openMemoryDB(`drive-${crypto.randomUUID()}`) as never;
	let memoryDB = openMemory();
	const getBases = () => bases.getStore('base-text-ns');
	const listeners = new Map<string, Set<(payload: never) => void>>();
	const on = (name: string, listener: (payload: never) => void) => {
		const set = listeners.get(name) ?? new Set();
		listeners.set(name, set.add(listener));
		return () => void set.delete(listener);
	};
	const dispatch = (name: string, payload?: unknown) => {
		if (name === 'logSync') logs.push(payload as string);
		for (const listener of listeners.get(name) ?? []) listener(payload as never);
	};
	const settings = {
		conflictResolver: 'smartMerge',
		exclusionRules: [],
		inclusionRules: [],
		keptOnRemote: {},
		maxFileSize: { enabled: false, value: 0 },
		neverDeleteRemote: false,
		passedOnDeletions: {},
		renames: {} as Record<string, string>,
		skipState: { failures: {}, skipped: [] as Array<string> },
		waitingConflicts: {} as Record<string, unknown>,
	};
	const pools = { local: new Set<string>(), remote: new Set<string>() };
	/** Wraps one side as the plugin does, so that folders come first and deletions are joined. */
	const wrap = (fs: Fs, side: 'local' | 'remote', getThatFs: () => Fs) =>
		smartMergeBaseTextWrapper(
			optimizationCompanionWrapper(
				optimizationWrapper(fs, {
					batchOptimizer: hierarchicalOptimizer,
					thisPool: pools[side],
				}),
				{ getThatFs, thatPool: pools[side === 'local' ? 'remote' : 'local'] },
			),
			getBases,
		);
	const sync = new Sync({
		dispatch,
		getConflictResolver: () => smartMergeResolver(bases as never, () => 'ns'),
		getDecider: () => bidirectionalDecider,
		getSyncEngine: () => {},
		initializeSync: () => {
			const drives: Fs = new GdriveFs(
				drive.request(
					(...args) => hooks.before(...args),
					(...args) => hooks.after(...args),
				) as never,
				{ remoteScan, useTrash, userId: 'user-1' },
				memoryDB,
				{
					log: (line) => logs.push(line),
					persistentDB: lastingDB,
				},
			);
			const localFs: Fs = wrap(vault.fs, 'local', () => remoteFs);
			const remoteFs: Fs = wrap(drives, 'remote', () => localFs);
			return { localFs, record: records.store, remoteFs };
		},
		on,
		saveSettings: () => Promise.resolve(),
		translate: (key: string) => key,
	} as never);
	Object.assign(sync, { settings });
	return {
		/** Answers the questions of the next syncs. */
		choose: (choice: ConflictChoice) =>
			on('requestConflictChoice', () =>
				dispatch('conflictChosen', { choice, forAll: false }),
			),
		hooks,
		logs,
		/** Closes and opens Obsidian, which forgets what is only in memory. */
		restart: () => void (memoryDB = openMemory()),
		settings,
		sync: (options?: SyncOptions): Promise<SyncTerminateReason> =>
			sync.root.executeSync('manual', options),
		texts: () =>
			Object.fromEntries([...vault.files.keys()].map((key) => [key, vault.text(key) ?? ''])),
		vault,
	};
}
