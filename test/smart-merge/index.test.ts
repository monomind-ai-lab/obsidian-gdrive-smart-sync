// The Smart merge module: what it registers, and which notes it remembers the text of.

import { expect, test } from 'bun:test';
import type { ConflictResolverEntry, FsWrapperEntry } from '@/modules/registrar';
import { openMemoryDB } from '@/shared/key-value-store';
import SmartMerge from '@/smart-merge';

type Listener = (payload?: unknown) => void;

function setup(conflictResolver = 'smartMerge') {
	const translations: Array<unknown> = [];
	const wrappers: Record<string, FsWrapperEntry> = {};
	const resolvers = new Map<string, ConflictResolverEntry>();
	const listeners = new Map<string, Listener>();
	const files: Record<string, { text: string; mtime: number }> = {};
	const removed: Array<string> = [];
	const indexedDB = openMemoryDB('smart-merge-index-test');
	indexedDB.clearStores();
	const register = (name: string) => (entry: FsWrapperEntry) => {
		wrappers[name] = entry;
		return () => void removed.push(name);
	};
	const module = new SmartMerge({
		app: {
			vault: {
				adapter: {
					read: (key: string) =>
						files[key]
							? Promise.resolve(files[key].text)
							: Promise.reject(new Error('Not found')),
					stat: (key: string) => Promise.resolve(files[key]),
				},
			},
		},
		getNamespace: (localFs: string, remoteFs: string) => `${localFs}-${remoteFs}`,
		indexedDB,
		on: (event: string, listener: Listener) => {
			listeners.set(event, listener);
			return () => void removed.push(event);
		},
		registerConflictResolver: (id: string, entry: ConflictResolverEntry) => {
			resolvers.set(id, entry);
			return () => void removed.push('resolver');
		},
		registerLocalFsWrapper: register('local'),
		registerRemoteFsWrapper: register('remote'),
		registerTranslations: (resource: unknown) => void translations.push(resource),
		translate: (key: string) => key,
	} as never);
	const settings = { conflictResolver };
	Object.assign(module, { settings });
	module.start();
	return {
		dispatch: (event: string, payload?: unknown) => listeners.get(event)?.(payload),
		files,
		module,
		removed,
		resolvers,
		settings,
		stored: (key: string) => indexedDB.getStore('base-text-L-R').get(key),
		translations,
		wrappers,
	};
}

const fakeFs = () => ({
	delete: async () => {},
	list: () => Promise.resolve([]),
	move: async () => {},
	write: () => Promise.resolve('uid'),
	writeStream: () => Promise.resolve('uid'),
});
const text = (value: string) => new TextEncoder().encode(value);
const settle = () => Bun.sleep(1);

test('registers the strategy with its texts and order', () => {
	const { resolvers, translations } = setup();
	expect(translations).toHaveLength(1);
	const entry = resolvers.get('smartMerge');
	expect(entry?.order).toBe(20);
	expect(entry?.prettyName()).toBe('smartMerge');
	expect(entry?.description?.()).toBe('smartMergeDescription');
	expect(typeof entry?.resolver).toBe('function');
});

test('remembers what either side receives, during a sync with Smart merge only', async () => {
	const { dispatch, settings, stored, wrappers } = setup('keepLocal');
	expect(wrappers.local.apply(fakeFs() as never)).toBeUndefined();
	settings.conflictResolver = 'smartMerge';
	const local = wrappers.local.apply(fakeFs() as never);
	const remote = wrappers.remote.apply(fakeFs() as never);
	await local?.write('early.md', text('early'), {} as never);
	dispatch('syncInitialized', { localFs: 'L', remoteFs: 'R' });
	await local?.write('down.md', text('down'), {} as never);
	await remote?.write('up.md', text('up'), {} as never);
	dispatch('syncTerminated');
	await remote?.write('late.md', text('late'), {} as never);
	expect(['early.md', 'down.md', 'up.md', 'late.md'].map(stored)).toEqual([
		undefined,
		'down',
		'up',
		undefined,
	]);
});

test('remembers notes that a first sync finds equal, unless they were edited since', async () => {
	const { dispatch, files, settings, stored } = setup();
	const found = (key: string, name = 'addRecord') => dispatch('taskCompleted', { key, name });
	Object.assign(files, {
		'edited.md': { mtime: Date.now() + 60_000, text: 'newer' },
		'image.png': { mtime: 1, text: 'png' },
		'note.md': { mtime: 1, text: 'same' },
		'other.md': { mtime: 1, text: 'other' },
	});
	found('note.md');
	dispatch('syncInitialized', { localFs: 'L', remoteFs: 'R' });
	for (const key of ['note.md', 'edited.md', 'image.png', 'moved.md']) found(key);
	found('other.md', 'upload');
	settings.conflictResolver = 'keepLocal';
	found('other.md');
	await settle();
	expect(stored('note.md')).toBe('same');
	for (const key of ['edited.md', 'image.png', 'moved.md', 'other.md'])
		expect(stored(key)).toBeUndefined();
});

test('dispose removes everything start registered, once', () => {
	const { module, removed } = setup();
	module.dispose();
	expect(removed.toSorted()).toEqual([
		'local',
		'remote',
		'resolver',
		'syncInitialized',
		'syncTerminated',
		'taskCompleted',
	]);
	module.dispose();
	expect(removed).toHaveLength(6);
});
