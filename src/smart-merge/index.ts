import type { Events, SelectFromContext } from '@';
import type { App } from 'obsidian';
import type { Fs } from '@/fs/interface';
import type { On } from '@/modules/event-bus';
import type { TranslationResource, Translate } from '@/modules/i18n';
import type { ConflictResolverEntry, FsWrapperEntry } from '@/modules/registrar';
import type { DatabaseAsync, StoreAsync } from '@/shared/key-value-store';
import type { SmartMergeTranslations } from './i18n';
import en from './i18n';
import smartMergeResolver from './resolver';
import { hasBaseText } from './utils/is-mergeable-path';
import smartMergeBaseTextWrapper from './wrapper';

type SmartMergeStoreSchema = Record<`base-text-${string}`, string>;
type SmartMergeStoreMeta = Record<string, never>;

export type SmartMergeDatabase = DatabaseAsync<SmartMergeStoreSchema, SmartMergeStoreMeta>;
export type BaseTextStore = StoreAsync<string>;

const RESOLVER_ID = 'smartMerge';
export default class SmartMerge {
	private readonly cleanup: Array<() => void> = [];

	constructor(
		private readonly ctx: SelectFromContext<{
			indexedDB: SmartMergeDatabase;
			translate: Translate<SmartMergeTranslations>;
			app: App;
			on: On<Events>;
			registerLocalFsWrapper: (entry: FsWrapperEntry) => () => void;
			getNamespace: (localFs?: Fs, remoteFs?: Fs) => string;
			registerTranslations: (resource: TranslationResource) => void;
			registerRemoteFsWrapper: (entry: FsWrapperEntry) => () => void;
			registerConflictResolver: (id: string, entry: ConflictResolverEntry) => () => void;
		}>,
	) {
		ctx.registerTranslations(en);
	}

	// Reads the core setting so base texts are only captured when they can be used.
	declare readonly settings: { conflictResolver: string };

	/** The base texts of the vault and backend that are syncing. */
	private store?: BaseTextStore;
	private syncStarted = 0;
	private reading: Promise<unknown> = Promise.resolve();

	readonly start = () => {
		const {
			getNamespace,
			indexedDB,
			on,
			registerConflictResolver,
			registerLocalFsWrapper,
			registerRemoteFsWrapper,
			translate,
		} = this.ctx;
		const wrapper: FsWrapperEntry = {
			// Storing a copy of every synced note is only worth it while Smart merge is the
			// chosen conflict strategy.
			apply: (fs) => {
				if (this.settings.conflictResolver !== RESOLVER_ID) return;
				return smartMergeBaseTextWrapper(fs, () => this.store);
			},
			priority: 20_098,
		};
		this.cleanup.push(
			registerLocalFsWrapper(wrapper),
			registerRemoteFsWrapper(wrapper),
			on('syncInitialized', ({ localFs, remoteFs }) => {
				this.syncStarted = Date.now();
				this.store = indexedDB.getStore(`base-text-${getNamespace(localFs, remoteFs)}`);
			}),
			on('syncTerminated', () => (this.store = undefined)),
			on('taskCompleted', ({ key, name }) => {
				const { store } = this;
				if (name !== 'addRecord' || !store || !hasBaseText(key)) return;
				if (this.settings.conflictResolver !== RESOLVER_ID) return;
				this.reading = this.reading.then(() => this.keepFound(key, store));
			}),
			registerConflictResolver(RESOLVER_ID, {
				description: () => translate('smartMergeDescription'),
				order: 20,
				prettyName: () => translate('smartMerge'),
				resolver: smartMergeResolver(indexedDB, getNamespace),
			}),
		);
	};

	/** A first sync finds notes that are the same on both sides, and copies nothing. */
	private readonly keepFound = async (key: string, store: BaseTextStore) => {
		const { adapter } = this.ctx.app.vault;
		try {
			const text = await adapter.read(key);
			const stat = await adapter.stat(key);
			// Edited since the sync compared it: no longer the text that both sides have.
			if (stat && stat.mtime < this.syncStarted) await store.set(key, text);
		} catch {
			// Moved or deleted meanwhile. Without a text the user is asked, and nothing is lost.
		}
	};

	readonly dispose = () => this.cleanup.splice(0).forEach((fn) => fn());
}
