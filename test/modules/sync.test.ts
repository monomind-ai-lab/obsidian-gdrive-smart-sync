// Drives whole syncs through the Sync module with an in-memory vault, Drive and record store.

import type { MemoryFs } from '$/support/memory-fs';
import type { Command } from 'obsidian';
import { memoryFs, memoryRecords } from '$/support/memory-fs';
import { NoticeSpy, notices, resetSpies } from '$/support/modal-spies';
import ObsidianMock from '$/support/obsidian-mock';
import testKit from '$/support/test-kit';
import { beforeEach, expect, mock, test } from 'bun:test';
import type { SyncOptions, SyncTerminateReason } from '@/modules/sync';
import type { SyncEngineEntry, SyncEngineRequest } from '@/modules/sync-engine';
import type { BaseTask, RemoveLocal } from '@/sync';
import type { ConflictChoice, WaitingConflicts } from '@/sync/conflict-desk';
import type { RecordStat } from '@/types';

void mock.module('obsidian', () => ({ ...ObsidianMock, Notice: NoticeSpy }));
const { EditedMeanwhileError } = await import('@/fs/vault/edit-guard');
const { default: RemoteChangedError } = await import('@/fs/remote-changed');
const { default: Sync } = await import('@/modules/sync');
const { openMemoryDB } = await import('@/shared/key-value-store');
const { default: smartMergeResolver } = await import('@/smart-merge/resolver');
const { bidirectionalDecider, keepLocalResolver } = await import('@/sync');
const { ref } = await import('@/shared/reactive');
const { TFile } = await import('obsidian');

const { deferred, flush } = testKit;

beforeEach(resetSpies);

type Listener = (payload: never) => void;

const uidOf = (side: MemoryFs, key: string) => side.files.get(key)?.uid ?? '';
type Setup = {
	local?: Record<string, string>;
	remote?: Record<string, string>;
	/** Files and folders on both sides, with records, as after an earlier sync. */
	synced?: Record<string, string>;
	settings?: Record<string, unknown>;
	/** A second sync target, such as GitHub. */
	engine?: SyncEngineEntry;
};

function setup({ local = {}, remote = {}, synced = {}, settings = {}, engine }: Setup = {}) {
	const localFs = memoryFs('local', { ...synced, ...local });
	const remoteFs = memoryFs('remote', { ...synced, ...remote });
	const initial: Record<string, RecordStat> = {};
	for (const key of Object.keys(synced))
		initial[key] = key.endsWith('/')
			? { isDir: true }
			: {
					isDir: false,
					local: uidOf(localFs, key),
					remote: uidOf(remoteFs, key),
				};
	const records = memoryRecords(initial);

	const events: Array<[string, unknown]> = [];
	const listeners = new Map<string, Set<Listener>>();
	const on = (event: string, callback: Listener) => {
		const set = listeners.get(event) ?? new Set();
		listeners.set(event, set);
		set.add(callback);
		return () => void set.delete(callback);
	};
	const dispatch = (event: string, payload?: unknown) => {
		events.push([event, payload]);
		for (const callback of listeners.get(event) ?? []) callback(payload as never);
	};

	const commands: Array<Command> = [];
	const workspaceEvents = new Map<string, (...args: Array<never>) => void>();
	const workspace = {
		activeFile: undefined as unknown,
		getActiveFile: () => workspace.activeFile,
		getMostRecentLeaf: () => {},
		on: (name: string, callback: (...args: Array<never>) => void) => {
			workspaceEvents.set(name, callback);
			return {};
		},
		onLayoutReady: (callback: () => void) => callback(),
	};
	let saves = 0;
	const isIdle = ref(true);
	const sync = new Sync({
		addCommand: (command: Command) => {
			commands.push(command);
			return command;
		},
		app: { workspace },
		dispatch,
		getConflictResolver: () => keepLocalResolver,
		getDecider: () => bidirectionalDecider,
		getSyncEngine: () => (engine?.role() === 'off' ? undefined : engine),
		initializeSync: () => ({
			localFs: localFs.fs,
			record: records.store,
			remoteFs: remoteFs.fs,
		}),
		isIdle,
		on,
		registerEvent: () => {},
		saveSettings: () => {
			saves += 1;
			return Promise.resolve();
		},
		translate: (key: string, ...args: Array<string>) =>
			args.length ? `${key} ${args.join(' ')}` : key,
	} as never);
	const state = {
		conflictResolver: 'smartMerge',
		exclusionRules: [],
		inclusionRules: [],
		keptOnRemote: {},
		maxFileSize: { enabled: false, value: 0 },
		neverDeleteRemote: false,
		noticeStatusOnMobile: true,
		passedOnDeletions: {},
		renames: {},
		skipState: { failures: {}, skipped: [] },
		waitingConflicts: {},
		...settings,
	} as {
		keptOnRemote: Record<string, string>;
		passedOnDeletions: Record<string, true>;
		renames: Record<string, string>;
		waitingConflicts: WaitingConflicts;
		conflictResolver: string;
		skipState: { failures: Record<string, number>; skipped: Array<string> };
	};
	Object.assign(sync, { settings: state });

	const run = (trigger = 'manual', options?: SyncOptions): Promise<SyncTerminateReason> =>
		sync.root.executeSync(trigger, options);
	const named = (name: string) =>
		events.filter(([event]) => event === name).map(([, payload]) => payload);
	const logs = () => named('logSync') as Array<string>;
	return {
		commands,
		dispatch,
		events,
		isIdle,
		localFs,
		logs,
		named,
		on,
		records: records.values,
		remoteFs,
		run,
		saves: () => saves,
		settings: state,
		sync,
		workspace,
		workspaceEvents,
	};
}

const keys = (tasks: unknown) =>
	(tasks as Array<BaseTask>).map((task) => `${task.name} ${task.key}`);
const many = (count: number, prefix = 'n') =>
	Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}.md`, `text ${i}`]));

test('a two-way sync copies each side to the other and records every item', async () => {
	const s = setup({ local: { 'a.md': 'A', 'dir/': '' }, remote: { 'b.md': 'B' } });

	expect(await s.run()).toStrictEqual({ result: 'completed' });

	expect(s.remoteFs.text('a.md')).toBe('A');
	expect(s.remoteFs.folders.has('dir/')).toBe(true);
	expect(s.localFs.text('b.md')).toBe('B');
	expect([...s.records.keys()].toSorted()).toStrictEqual(['a.md', 'b.md', 'dir/']);
	expect(s.records.get('a.md')).toStrictEqual({
		isDir: false,
		local: uidOf(s.localFs, 'a.md'),
		remote: uidOf(s.remoteFs, 'a.md'),
	});
	expect(s.events.map(([event]) => event)).toContain('syncInitialized');
	expect(s.named('syncStarted')).toMatchObject([{ trigger: 'manual' }]);
	expect(keys(s.named('executionStarted')[0])).toStrictEqual([
		'createRemoteDir dir/',
		'upload a.md',
		'download b.md',
	]);
	expect(s.named('taskCompleted')).toContainEqual({
		isDir: true,
		key: 'dir/',
		name: 'createRemoteDir',
		prettyName: 'createRemoteDir',
	});
	expect(s.named('taskCompleted')).toHaveLength(3);
	expect(s.named('syncTerminated')).toStrictEqual([{ result: 'completed' }]);
	expect(s.saves()).toBe(1);
	expect(s.logs()).toContain('Local 2 item(s), remote 1 item(s), record 0 item(s).');

	// Nothing left to do: the next sync is a no-op and saves nothing.
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.named('syncTerminated').at(-1)).toStrictEqual({ result: 'noop' });
	expect(s.saves()).toBe(1);
});

test('a note edited while the sync runs is left to the next sync, without a failure', async () => {
	const s = setup({ remote: { 'a.md': 'A', 'b.md': 'B' } });
	s.localFs.onWrite.set('a.md', () => {
		throw new EditedMeanwhileError('a.md');
	});
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.records.keys()]).toStrictEqual(['b.md']);
	expect(s.named('taskFailed')).toStrictEqual([]);
	expect(s.settings.skipState).toStrictEqual({ failures: {}, skipped: [] });
	expect(s.logs().join(' ')).toContain('"a.md" was edited while the sync ran');

	s.localFs.onWrite.clear();
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.localFs.text('a.md')).toBe('A');
});

test('files above the size limit are left out on both sides', async () => {
	const s = setup({
		local: { 'big.md': 'x'.repeat(20), 'small.md': 'x' },
		remote: { 'huge.md': 'y'.repeat(30) },
		settings: { maxFileSize: { enabled: true, value: 10 } },
	});
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual(['huge.md', 'small.md']);
	expect(s.localFs.files.has('huge.md')).toBe(false);
});

test('exclusion rules keep matching files out of the sync', async () => {
	const s = setup({ local: { 'a.md': 'A', 'secret/b.md': 'B' } });
	const options: SyncOptions = {
		exclusionRules: [{ caseSensitive: false, expr: 'secret' }],
	};
	expect(await s.run('manual', options)).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['a.md']);
});

test('Drive names that differ only in case are left alone everywhere, with a notice', async () => {
	const s = setup({ remote: { 'note.md': 'theirs' }, synced: { 'Note.md': 'mine' } });

	// Without this, note.md would be downloaded over Note.md on a case-insensitive vault.
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.localFs.text('Note.md')).toBe('mine');
	expect(s.localFs.files.has('note.md')).toBe(false);
	expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual(['Note.md', 'note.md']);
	expect([...s.records.keys()]).toStrictEqual(['Note.md']);
	expect(notices).toStrictEqual(['caseCollision Note.md, note.md']);
});

test('a moved file is moved on the other side instead of copied again', async () => {
	const s = setup({ synced: { 'old.md': 'text' } });
	s.localFs.rename('old.md', 'new.md');

	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['new.md']);
	expect(s.logs()).toContain('Discovered and converted 1 move task(s).');

	// Without move detection the same change is an upload and a deletion.
	const plain = setup({ synced: { 'old.md': 'text' } });
	plain.localFs.rename('old.md', 'new.md');
	await plain.run('manual', { detectMoves: false });
	expect(keys(plain.named('executionStarted')[0])).toStrictEqual([
		'removeRemote old.md',
		'upload new.md',
	]);
});

test('a rename reaches Drive while deleted files stay there', async () => {
	const s = setup({
		settings: { neverDeleteRemote: true },
		synced: {
			'a/': '',
			'a/in/': '',
			'a/in/old.md': 'text',
			'b/': '',
			'b/gone.md': 'deleted',
			'b/out.md': 'moved out',
		},
	});
	s.localFs.folders.add('c/');
	s.localFs.rename('a/in/old.md', 'c/new.md');
	s.localFs.rename('b/out.md', 'out.md');
	for (const key of ['b/gone.md', 'a/in/', 'a/', 'b/']) s.localFs.remove(key);
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual([
		'b/gone.md',
		'c/new.md',
		'out.md',
	]);
	// Only the folder that still has something in it stays.
	expect([...s.remoteFs.folders].toSorted()).toStrictEqual(['b/', 'c/']);
	expect(Object.keys(s.settings.keptOnRemote).toSorted()).toStrictEqual(['b/', 'b/gone.md']);
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect([...s.localFs.files.keys()].toSorted()).toStrictEqual(['c/new.md', 'out.md']);
});

/** Gives files the same time and size, as when they are unpacked or copied together. */
const lookAlike = (s: ReturnType<typeof setup>, ...names: Array<string>) => {
	for (const key of names) {
		const entry = s.localFs.files.get(key);
		if (entry) entry.uid = 'same time and size';
		s.records.set(key, {
			isDir: false,
			local: 'same time and size',
			remote: uidOf(s.remoteFs, key),
		});
	}
};

test.each([true, false])(
	'look-alike notes keep their own texts (%p)',
	async (neverDeleteRemote) => {
		const s = setup({
			settings: { neverDeleteRemote },
			synced: {
				'old/': '',
				'old/One.md': 'text 1',
				'old/Three.md': 'text 3',
				'old/Two.md': 'text 2',
			},
		});
		lookAlike(s, 'old/One.md', 'old/Two.md', 'old/Three.md');
		s.localFs.folders.add('new/');
		// Listed in another order than before, and one of them with a new name.
		s.localFs.rename('old/One.md', 'new/Z.md');
		s.localFs.rename('old/Two.md', 'new/Two.md');
		s.localFs.rename('old/Three.md', 'new/A.md');
		s.localFs.remove('old/');
		expect(await s.run()).toStrictEqual({ result: 'completed' });
		expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual([
			'new/A.md',
			'new/Two.md',
			'new/Z.md',
		]);
		expect(s.remoteFs.text('new/Z.md')).toBe('text 1');
		expect(s.remoteFs.text('new/Two.md')).toBe('text 2');
		expect(s.remoteFs.text('new/A.md')).toBe('text 3');
		expect([...s.remoteFs.folders]).toStrictEqual(['new/']);
		expect(await s.run()).toStrictEqual({ result: 'noop' });
	},
);

test('a new note is not taken for a deleted one that looked like it', async () => {
	const s = setup({ settings: { neverDeleteRemote: true }, synced: { 'gone.md': 'text 1' } });
	lookAlike(s, 'gone.md');
	s.localFs.remove('gone.md');
	s.localFs.put('new.md', 'text 2');
	const entry = s.localFs.files.get('new.md');
	if (entry) entry.uid = 'same time and size';
	await s.run();
	expect(s.remoteFs.text('gone.md')).toBe('text 1');
	expect(s.remoteFs.text('new.md')).toBe('text 2');
});

test('a note renamed here and edited on Drive stays one note while deleted files stay', async () => {
	const s = setup({ settings: { neverDeleteRemote: true }, synced: { 'old.md': 'text' } });
	s.localFs.rename('old.md', 'new.md');
	s.remoteFs.put('old.md', 'text, edited elsewhere');
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['new.md']);
	expect([...s.localFs.files.keys()]).toStrictEqual(['new.md']);
	expect(s.localFs.text('new.md')).toBe('text, edited elsewhere');
});

test('reviewing the tasks runs only the approved ones', async () => {
	const s = setup({ local: { 'a.md': 'A' }, remote: { 'b.md': 'B' } });
	s.on('requestConfirmTasks', (tasks: Array<BaseTask>) =>
		s.dispatch(
			'tasksConfirmed',
			tasks.filter((task) => task.key === 'a.md'),
		),
	);

	expect(await s.run('manual', { needConfirmTasks: true })).toStrictEqual({
		result: 'completed',
	});
	expect(keys(s.named('requestConfirmTasks')[0])).toStrictEqual(['upload a.md', 'download b.md']);
	expect(s.remoteFs.text('a.md')).toBe('A');
	expect(s.localFs.files.has('b.md')).toBe(false);
});

test('rejecting every reviewed task ends as a no-op', async () => {
	const s = setup({ local: { 'a.md': 'A' } });
	s.on('requestConfirmTasks', () => s.dispatch('tasksConfirmed', []));
	expect(await s.run('manual', { needConfirmTasks: true })).toStrictEqual({ result: 'noop' });
	expect(s.remoteFs.files.size).toBe(0);
});

test('a reviewed list does not ask again about mass deletion or deletions', async () => {
	const s = setup({ synced: many(51) });
	for (const key of Object.keys(many(51))) s.localFs.remove(key);
	s.on('requestConfirmTasks', (tasks: Array<BaseTask>) => s.dispatch('tasksConfirmed', tasks));

	const result = await s.run('manual', { needConfirmDeletion: true, needConfirmTasks: true });
	expect(result).toStrictEqual({ result: 'completed' });
	expect(s.named('requestConfirmMassDelete')).toStrictEqual([]);
	expect(s.named('requestConfirmDelete')).toStrictEqual([]);
	expect(s.remoteFs.files.size).toBe(0);
});

test('a mass deletion asks first, and declining keeps every file', async () => {
	const s = setup({ synced: { ...many(51), 'kept.md': 'k' } });
	for (const key of Object.keys(many(51))) s.localFs.remove(key);
	s.on('requestConfirmMassDelete', () => s.dispatch('massDeleteConfirmed', false));

	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.named('requestConfirmMassDelete')).toStrictEqual([{ local: 0, remote: 51 }]);
	// Deleted in the vault, kept on Drive: downloaded back.
	expect(s.localFs.files.size).toBe(52);
	expect(s.remoteFs.files.size).toBe(52);
	expect(s.localFs.text('n7.md')).toBe('text 7');
	expect(s.logs()).toContain('0 local and 51 remote deletion(s) exceed the limit of 50; asking.');
});

test('a mass deletion that is approved goes ahead', async () => {
	const s = setup({ synced: many(51) });
	for (const key of Object.keys(many(51))) s.remoteFs.remove(key);
	s.on('requestConfirmMassDelete', () => s.dispatch('massDeleteConfirmed', true));

	// Approving the mass deletion also approves each deletion.
	expect(await s.run('manual', { needConfirmDeletion: true })).toStrictEqual({
		result: 'completed',
	});
	expect(s.named('requestConfirmMassDelete')).toStrictEqual([{ local: 51, remote: 0 }]);
	expect(s.named('requestConfirmDelete')).toStrictEqual([]);
	expect(s.localFs.files.size).toBe(0);
	expect(s.records.size).toBe(0);
});

test('a mass change asks first, and declining stops the sync untouched', async () => {
	const s = setup({ synced: many(101) });
	for (const key of Object.keys(many(101))) s.localFs.put(key, 'rewritten');
	s.on('requestConfirmMassChange', () => s.dispatch('massChangeConfirmed', false));

	const result = await s.run();
	expect(s.named('requestConfirmMassChange')).toStrictEqual([{ changes: 101, percent: 100 }]);
	// Stopping is the user's choice: cancelled, not failed (#141).
	expect(result).toStrictEqual({ result: 'cancelled' });
	expect(s.named('syncTerminated')).toStrictEqual([result]);
	expect(s.named('executionStarted')).toStrictEqual([]);
	expect(s.remoteFs.text('n0.md')).toBe('text 0');
});

test('an approved mass change goes ahead', async () => {
	const s = setup({ synced: many(101) });
	for (const key of Object.keys(many(101))) s.localFs.put(key, 'rewritten');
	s.on('requestConfirmMassChange', () => s.dispatch('massChangeConfirmed', true));

	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.remoteFs.text('n100.md')).toBe('rewritten');
	expect(s.logs()).toContain('101 change(s) to synced files (100%) exceed the limit; asking.');
});

test('confirming local deletions deletes some and uploads the others again', async () => {
	const s = setup({
		synced: { 'back.md': 'B', 'dir/': '', 'gone.md': 'G', 'missing.md': 'M', 'stay.md': 'S' },
	});
	for (const key of ['back.md', 'dir/', 'gone.md', 'missing.md']) s.remoteFs.remove(key);
	s.on('requestConfirmDelete', (tasks: Array<RemoveLocal>) => {
		// Deleted from the vault too while the user was deciding.
		s.localFs.remove('missing.md');
		s.dispatch('deleteConfirmed', {
			delete: tasks.filter((task) => task.key === 'gone.md'),
			reupload: tasks.filter((task) => task.key !== 'gone.md'),
		});
	});

	expect(await s.run('manual', { needConfirmDeletion: true })).toStrictEqual({
		result: 'completed',
	});
	expect(keys(s.named('requestConfirmDelete')[0]).toSorted()).toStrictEqual([
		'removeLocal back.md',
		'removeLocal dir/',
		'removeLocal gone.md',
		'removeLocal missing.md',
	]);
	expect(s.localFs.files.has('gone.md')).toBe(false);
	expect(s.records.has('gone.md')).toBe(false);
	expect(s.remoteFs.text('back.md')).toBe('B');
	expect(s.remoteFs.folders.has('dir/')).toBe(true);
	expect(s.records.get('dir/')).toStrictEqual({ isDir: true });
	expect(s.remoteFs.files.has('missing.md')).toBe(false);
	expect(s.logs()).toContain('Local file `missing.md` not found during reupload.');
});

test('without asking, deletions on Drive delete the vault copies', async () => {
	const s = setup({ synced: { 'gone.md': 'G' } });
	s.remoteFs.remove('gone.md');
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.named('requestConfirmDelete')).toStrictEqual([]);
	expect(s.localFs.files.size).toBe(0);
});

test('with never delete on Drive, vault deletions only forget the record', async () => {
	const s = setup({
		settings: { keptOnRemote: { 'stale.md': 'old' }, neverDeleteRemote: true },
		synced: { 'a.md': 'A', 'b.md': 'B' },
	});
	s.localFs.remove('a.md');

	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.remoteFs.text('a.md')).toBe('A');
	expect(s.records.has('a.md')).toBe(false);
	// The stale mark (gone from Drive) is dropped, the new one is kept.
	expect(s.settings.keptOnRemote).toStrictEqual({ 'a.md': uidOf(s.remoteFs, 'a.md') });
	expect(s.logs()).toContain('Kept 1 file(s) on Drive instead of deleting them.');
	// Dropping the stale mark, keeping the file, and the end of the run each save.
	expect(s.saves()).toBe(3);

	// The kept file is hidden from later syncs: not downloaded back.
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.localFs.files.has('a.md')).toBe(false);
});

test('syncing one file leaves every other file and record alone', async () => {
	const s = setup({
		local: { 'dir/b.md': 'B', 'other.md': 'O' },
		synced: { 'kept.md': 'K' },
	});
	s.remoteFs.remove('kept.md');

	expect(await s.run('file', { only: 'dir/b.md' })).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['dir/b.md']);
	expect(s.remoteFs.folders.has('dir/')).toBe(true);
	expect(s.localFs.files.has('kept.md')).toBe(true);
	expect(s.records.has('kept.md')).toBe(true);
});

test('a failing task fails the sync, and after three failures in a row it is skipped', async () => {
	const s = setup({ local: { 'bad.md': 'x', 'good.md': 'y' } });
	s.remoteFs.onWrite.set('bad.md', () => {
		throw new Error('Drive said no');
	});

	const failed = { error: 'Execution of 1 sync task(s) failed.', result: 'failed' } as const;
	expect(await s.run()).toStrictEqual(failed);
	expect(s.named('taskFailed')).toStrictEqual([
		{
			error: 'Drive said no',
			isDir: false,
			key: 'bad.md',
			name: 'upload',
			prettyName: 'upload',
		},
	]);
	expect(s.remoteFs.text('good.md')).toBe('y');
	expect(s.settings.skipState).toStrictEqual({ failures: { 'bad.md': 1 }, skipped: [] });

	expect(await s.run()).toStrictEqual(failed);
	expect(notices).toStrictEqual([]);
	expect(await s.run()).toStrictEqual(failed);
	expect(s.settings.skipState).toStrictEqual({ failures: {}, skipped: ['bad.md'] });
	expect(notices).toStrictEqual(['fileSkipped bad.md']);
	expect(s.logs()).toContain('Moved `bad.md` to the skip list.');

	// Skipped files are left out; with nothing else to do, the sync is a no-op.
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.logs()).toContain('Skipping 1 file(s) on the skip list.');

	// The retry command clears the list, so the next sync tries the file again.
	s.sync.start();
	const retry = s.commands.find((command) => command.id === 'retry-skipped-files');
	expect(retry?.name).toBe('retrySkippedFiles');
	const saves = s.saves();
	retry?.callback?.();
	expect(s.settings.skipState).toStrictEqual({ failures: {}, skipped: [] });
	expect(s.saves()).toBe(saves + 1);
	expect(notices).toContain('skippedFilesCleared');
	s.remoteFs.onWrite.delete('bad.md');
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.remoteFs.text('bad.md')).toBe('x');
});

test('a success resets the failure count of a file', async () => {
	const s = setup({ local: { 'flaky.md': 'x' } });
	s.remoteFs.onWrite.set('flaky.md', () => {
		throw new Error('timeout');
	});
	await s.run();
	s.remoteFs.onWrite.delete('flaky.md');
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.settings.skipState).toStrictEqual({ failures: {}, skipped: [] });
});

test('cancelling during execution ends as cancelled and hides the failures it causes', async () => {
	const s = setup({ local: { 'fast.md': 'f', 'slow.md': 's' } });
	const gate = deferred<void>();
	s.remoteFs.onWrite.set('slow.md', () => gate.promise);
	s.on('executionStarted', () => s.dispatch('syncCanceled'));

	const running = s.run();
	await flush(20);
	gate.reject(new Error('aborted'));

	expect(await running).toStrictEqual({ result: 'cancelled' });
	expect(s.named('taskFailed')).toStrictEqual([]);
	expect(s.named('syncTerminated')).toStrictEqual([{ result: 'cancelled' }]);
	expect(s.settings.skipState.failures).toStrictEqual({});
});

test('cancelling while a question is open ends as cancelled', async () => {
	const s = setup({ local: { 'a.md': 'A' } });
	s.on('requestConfirmTasks', () => s.dispatch('syncCanceled'));

	expect(await s.run('manual', { needConfirmTasks: true })).toStrictEqual({
		result: 'cancelled',
	});
	expect(s.remoteFs.files.size).toBe(0);
	// The answer listener was removed: a late answer changes nothing.
	s.dispatch('tasksConfirmed', []);
	expect(s.named('syncTerminated')).toHaveLength(1);
});

test('cancelling right at the start or during listing ends as cancelled', async () => {
	const atStart = setup({ local: { 'a.md': 'A' } });
	atStart.on('syncStarted', () => atStart.dispatch('syncCanceled'));
	expect(await atStart.run()).toStrictEqual({ result: 'cancelled' });
	expect(atStart.named('syncInitialized')).toStrictEqual([]);

	const whileListing = setup({ local: { 'a.md': 'A' } });
	const lister = () => {
		whileListing.dispatch('syncCanceled');
		return [];
	};
	expect(await whileListing.run('manual', { remoteLister: lister })).toStrictEqual({
		result: 'cancelled',
	});
	expect(whileListing.remoteFs.files.size).toBe(0);
});

test('a listing error fails the sync with its message', async () => {
	const s = setup({ local: { 'a.md': 'A' } });
	s.remoteFs.fs.list = () => {
		throw new Error('Drive unreachable');
	};
	expect(await s.run()).toStrictEqual({ error: 'Drive unreachable', result: 'failed' });
	expect(s.named('syncTerminated')).toStrictEqual([
		{ error: 'Drive unreachable', result: 'failed' },
	]);
});

test('a deleted Drive root is created again and the records cleared', async () => {
	const s = setup({ synced: { 'a.md': 'A' } });
	s.remoteFs.fs.list = () => {
		throw new Error('404');
	};
	s.remoteFs.fs.exists = () => false;

	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.logs()).toContain('Remote root deleted, recreating.');
	// With no records left, the vault copy is uploaded instead of deleted.
	expect(s.localFs.text('a.md')).toBe('A');
	expect(s.records.get('a.md')).toMatchObject({
		isDir: false,
		local: uidOf(s.localFs, 'a.md'),
	});
});

test('the remote listing reports its progress', async () => {
	const s = setup({ local: { 'a.md': 'A' } });
	await s.run('manual', {
		remoteLister: ({ reporter }) => {
			void reporter({ completed: 1, current: 'b.md', total: 2 });
			return [];
		},
	});
	expect(s.named('remoteWalkProgress')).toStrictEqual([
		{ completed: 1, current: 'b.md', total: 2 },
	]);
});

test('an explicit decider and conflict resolver replace the configured ones', async () => {
	const s = setup({ local: { 'a.md': 'local' }, remote: { 'a.md': 'remote!' } });
	const used: Array<string> = [];
	const result = await s.run('manual', {
		conflictResolver: ({ key }) => void used.push(key),
		decider: (input) => {
			used.push('decider');
			return bidirectionalDecider(input);
		},
	});
	expect(result).toStrictEqual({ result: 'completed' });
	expect(used).toStrictEqual(['decider', 'a.md']);
});

test('sync this file runs a one-file sync for the active note', async () => {
	const s = setup({ local: { 'note.md': 'N', 'other.md': 'O' } });
	s.sync.start();
	const command = s.commands.find((item) => item.id === 'sync-this-file');
	expect(command?.name).toBe('syncThisFile');

	// No active note: nothing to offer.
	expect(command?.checkCallback?.(true)).toBe(false);

	s.workspace.activeFile = Object.assign(new TFile(), { path: 'note.md' });
	expect(command?.checkCallback?.(true)).toBe(true);
	expect(s.named('syncStarted')).toStrictEqual([]);
	command?.checkCallback?.(false);
	await flush(40);

	expect(s.named('syncStarted')).toMatchObject([{ trigger: 'file' }]);
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['note.md']);
	expect(notices).toContain('fileSynced note.md');
});

test('a preview shows the plan and changes nothing', async () => {
	const s = setup({
		local: { 'a.md': 'new here' },
		remote: { 'b.md': 'new there' },
		synced: many(60),
	});
	for (const key of Object.keys(many(60))) s.localFs.remove(key);
	const recordsBefore = new Map(s.records);

	expect(await s.run('preview', { preview: true })).toStrictEqual({ result: 'noop' });
	// The whole plan, without asking about the mass deletion it contains.
	const plan = keys(s.named('requestPreview')[0]);
	expect(plan).toContain('upload a.md');
	expect(plan).toContain('download b.md');
	expect(plan.filter((task) => task.startsWith('removeRemote'))).toHaveLength(60);
	expect(s.named('requestConfirmMassDelete')).toStrictEqual([]);
	expect(s.named('executionStarted')).toStrictEqual([]);
	expect(s.remoteFs.text('a.md')).toBeUndefined();
	expect(s.localFs.text('b.md')).toBeUndefined();
	expect(s.records).toStrictEqual(recordsBefore);
	expect(s.saves()).toBe(0);
});

test('a preview with never delete on Drive leaves the kept marks alone', async () => {
	const s = setup({
		settings: { keptOnRemote: { 'stale.md': 'old' }, neverDeleteRemote: true },
		synced: { 'a.md': 'A' },
	});
	s.localFs.remove('a.md');
	await s.run('preview', { preview: true });
	// The plan forgets the record instead of deleting on Drive, as a real sync would.
	expect(keys(s.named('requestPreview')[0])).toStrictEqual([]);
	expect(s.settings.keptOnRemote).toStrictEqual({ 'stale.md': 'old' });
	expect(s.saves()).toBe(0);
});

test('a preview of a vault in sync says so', async () => {
	const s = setup({ synced: { 'a.md': 'A' } });
	expect(await s.run('preview', { preview: true })).toStrictEqual({ result: 'noop' });
	expect(s.named('requestPreview')).toStrictEqual([[]]);
});

test('the preview command runs only while idle', async () => {
	const s = setup({ synced: { 'a.md': 'A' } });
	s.sync.start();
	const command = s.commands.find((item) => item.id === 'preview-sync') as Command;
	s.isIdle(false);
	expect(command.checkCallback?.(true)).toBe(false);
	s.isIdle(true);
	expect(command.checkCallback?.(true)).toBe(true);
	command.checkCallback?.(false);
	await new Promise((resolve) => {
		setTimeout(resolve, 0);
	});
	expect(s.named('syncStarted')).toMatchObject([{ trigger: 'preview' }]);
});

function fakeEngine(
	role: 'alone' | 'after',
	run: SyncEngineEntry['run'] = () => Promise.resolve({ result: 'completed' }),
) {
	const requests: Array<SyncEngineRequest> = [];
	const engine: SyncEngineEntry = {
		clearRecords: () => {},
		destination: () => 'GitHub',
		role: () => role,
		run: (request) => {
			requests.push(request);
			return run(request);
		},
	};
	return { engine, requests };
}

test('an engine that syncs alone replaces the backend, inside the same sync', async () => {
	const { engine, requests } = fakeEngine('alone');
	const s = setup({ engine, local: { 'a.md': 'a' } });
	expect(await s.run('manual', { needConfirmTasks: true })).toStrictEqual({
		result: 'completed',
	});
	expect(s.remoteFs.files.size).toBe(0);
	expect(requests.map(({ options }) => options)).toStrictEqual([{ needConfirmTasks: true }]);
	expect(s.named('syncStarted')).toHaveLength(1);
	expect(s.named('syncTerminated')).toStrictEqual([{ result: 'completed' }]);
});

test('an engine that follows runs once the backend has finished', async () => {
	const seen: Array<boolean> = [];
	const { engine } = fakeEngine('after', () => {
		seen.push(s.remoteFs.files.has('a.md'));
		return Promise.resolve({ result: 'noop' });
	});
	const s = setup({ engine, local: { 'a.md': 'a' } });
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(seen).toStrictEqual([true]);
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(seen).toHaveLength(2);
});

test('an engine that follows waits for a whole, finished sync', async () => {
	const { engine, requests } = fakeEngine('after');
	const s = setup({ engine, local: { 'a.md': 'a' } });
	await s.run('manual', { preview: true });
	await s.run('manual', { only: 'a.md' });
	s.remoteFs.fs.list = () => Promise.reject(new Error('offline'));
	s.remoteFs.fs.exists = () => Promise.resolve(true);
	expect(await s.run()).toStrictEqual({ error: 'offline', result: 'failed' });
	expect(requests).toHaveLength(0);
});

test('a manual engine only runs for a push or a pull, and a pull does not push', async () => {
	const { engine, requests } = fakeEngine('after');
	engine.isManual = () => true;
	const s = setup({ engine, local: { 'a.md': 'a' } });
	await s.run('interval');
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['a.md']);
	expect(requests).toHaveLength(0);
	await s.run('push', { push: true });
	expect(requests.map(({ options }) => options)).toStrictEqual([{ push: true }]);
	await s.run('pull', { pull: true });
	expect(requests.map(({ options }) => options).slice(1)).toStrictEqual([{ pull: true }]);
});

test('a push that sends something is a completed sync, though Drive had nothing to do', async () => {
	const s = setup({
		engine: fakeEngine('after', () => Promise.resolve({ result: 'completed' })).engine,
	});
	expect(await s.run('push', { push: true })).toStrictEqual({ result: 'completed' });
});

test('a failure of the engine that follows fails the sync, and a throw is reported', async () => {
	const failed = { error: 'GitHub backup failed', result: 'failed' } as const;
	const first = setup({ engine: fakeEngine('after', () => Promise.resolve(failed)).engine });
	expect(await first.run()).toStrictEqual(failed);
	const second = setup({
		engine: fakeEngine('alone', () => Promise.reject(new Error('no token'))).engine,
	});
	expect(await second.run()).toStrictEqual({ error: 'no token', result: 'failed' });
});

test('an engine can ask the same questions as the backend', async () => {
	const { engine } = fakeEngine('alone', async ({ confirmMassDeletion }) => ({
		result: (await confirmMassDeletion({ local: 0, remote: 30, service: 'GitHub' }))
			? 'completed'
			: 'noop',
	}));
	const s = setup({ engine });
	s.on('requestConfirmMassDelete', () => s.dispatch('massDeleteConfirmed', false));
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.named('requestConfirmMassDelete')).toStrictEqual([
		{ local: 0, remote: 30, service: 'GitHub' },
	]);
});

test('a first sync keeps both versions of a file that differs only in content', async () => {
	const s = setup({ local: { 'a.md': 'mine', 'b.md': 'same' } });
	s.remoteFs.put('a.md', 'your');
	s.remoteFs.put('b.md', 'same');
	const conflicts: Array<string> = [];
	await s.run('manual', {
		conflictResolver: ({ key }) => void conflicts.push(key),
	});
	expect(conflicts).toStrictEqual(['a.md']);
	expect(s.records.has('b.md')).toBe(true);
});

test('a pull runs between two backend syncs, and the copy comes last', async () => {
	const steps: Array<string> = [];
	const { engine } = fakeEngine('after', ({ options }) => {
		if (options.pull) {
			steps.push(`pull ${s.remoteFs.files.has('mine.md')}`);
			s.localFs.put('theirs.md', 'pulled');
			return Promise.resolve({ result: 'completed' });
		}
		steps.push(`copy ${s.remoteFs.files.has('theirs.md')}`);
		return Promise.resolve({ result: 'noop' });
	});
	const s = setup({ engine, local: { 'mine.md': 'a' } });
	expect(await s.run('pull', { pull: true })).toStrictEqual({ result: 'completed' });
	expect(steps).toStrictEqual(['pull true', 'copy true']);
	expect(s.named('syncTerminated')).toHaveLength(1);
});

test('a pulled deletion follows "Never delete on Drive", and stays deleted here', async () => {
	const pullDeletion = async (neverDeleteRemote: boolean) => {
		const { engine } = fakeEngine('after', ({ options }) => {
			if (options.pull) s.localFs.files.delete('gone.md');
			return Promise.resolve({ result: options.pull ? 'completed' : 'noop' });
		});
		const s = setup({
			engine,
			settings: { neverDeleteRemote },
			synced: { 'gone.md': 'old', 'kept.md': 'text' },
		});
		await s.run('pull', { pull: true });
		await s.run();
		expect(s.localFs.files.has('gone.md')).toBe(false);
		return s.remoteFs.files.has('gone.md');
	};
	expect(await pullDeletion(true)).toBe(true);
	expect(await pullDeletion(false)).toBe(false);
});

/** Pulls what `change` does to the vault, and passes the deletion of `gone` on to Drive. */
function pulling(synced: Record<string, string>, gone: Array<string>, change?: () => void) {
	const { engine } = fakeEngine('after', async ({ options, passOnDeletions }) => {
		if (!options.pull) return { result: 'noop' };
		await passOnDeletions(gone);
		for (const key of gone) s.localFs.remove(key);
		change?.();
		return { result: 'completed' };
	});
	const s = setup({ engine, settings: { neverDeleteRemote: true }, synced });
	return s;
}

test('a passed on deletion goes from Drive too, and only that one', async () => {
	const s = pulling({ 'gone.md': 'old', 'mine.md': 'a', 'other.md': 'b' }, ['gone.md']);
	s.localFs.remove('mine.md');
	await s.run('pull', { pull: true });
	expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual(['mine.md', 'other.md']);
	expect(Object.keys(s.settings.keptOnRemote)).toStrictEqual(['mine.md']);
	await s.run();
	expect(s.settings.passedOnDeletions).toStrictEqual({});
	// Written again and then deleted by the user, it stays on Drive like any other.
	s.localFs.put('gone.md', 'again');
	await s.run();
	s.localFs.remove('gone.md');
	await s.run();
	expect(s.remoteFs.text('gone.md')).toBe('again');
});

test('a passed on rename moves the file on Drive', async () => {
	const { engine } = fakeEngine('after', async ({ options, passOnDeletions }) => {
		if (!options.pull) return { result: 'noop' };
		await passOnDeletions(['a/old.md']);
		s.localFs.folders.delete('a/');
		s.localFs.folders.add('b/');
		s.localFs.rename('a/old.md', 'b/new.md');
		return { result: 'completed' };
	});
	const s = setup({
		engine,
		settings: { neverDeleteRemote: true },
		synced: { 'a/': '', 'a/old.md': 'text' },
	});
	await s.run('pull', { pull: true });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['b/new.md']);
	expect([...s.remoteFs.folders]).toStrictEqual(['b/']);
	expect(s.settings.keptOnRemote).toStrictEqual({});
	expect(s.logs()).toContain('Discovered and converted 1 move task(s).');
});

test('a folder goes with its last passed on file, unless Drive has more in it', async () => {
	const synced = {
		'empty/': '',
		'empty/in/': '',
		'empty/in/a.md': 'a',
		'filtered/': '',
		'filtered/a.md': 'a',
		'kept/': '',
		'kept/a.md': 'a',
		'kept/mine.md': 'b',
	};
	const gone = ['empty/in/a.md', 'filtered/a.md', 'kept/a.md'];
	const s = pulling(synced, gone, () => s.localFs.folders.clear());
	s.localFs.remove('kept/mine.md');
	s.remoteFs.put('filtered/secret.md', 'left out by the filters');
	await s.run('pull', {
		exclusionRules: [{ caseSensitive: false, expr: 'secret.md' }],
		pull: true,
	});
	expect([...s.remoteFs.files.keys()].toSorted()).toStrictEqual([
		'filtered/secret.md',
		'kept/mine.md',
	]);
	expect([...s.remoteFs.folders].toSorted()).toStrictEqual(['filtered/', 'kept/']);
	expect(await s.run('manual', { exclusionRules: [] })).toStrictEqual({ result: 'completed' });
	expect(s.localFs.text('filtered/secret.md')).toBe('left out by the filters');
});

test('a folder stays when Drive was listed from memory, which may lack new files', async () => {
	const s = setup({
		settings: { neverDeleteRemote: true, passedOnDeletions: { 'dir/a.md': true } },
		synced: { 'dir/': '', 'dir/a.md': 'a' },
	});
	s.localFs.remove('dir/');
	const known = await s.remoteFs.fs.list('/', () => 'advance');
	s.remoteFs.put('dir/new.md', 'from another device');
	await s.run('realtime', { remoteLister: () => known });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['dir/new.md']);
	await s.run();
	expect(s.localFs.text('dir/new.md')).toBe('from another device');
});

test('a passed on deletion is not lost when the sync stops, nor stronger than an edit', async () => {
	const list = { fails: false };
	const s = pulling({ 'edited.md': 'a', 'gone.md': 'b' }, ['edited.md', 'gone.md'], () => {
		s.remoteFs.put('edited.md', 'edited elsewhere');
		list.fails = true;
	});
	const { list: original } = s.remoteFs.fs;
	s.remoteFs.fs.exists = () => true;
	s.remoteFs.fs.list = (...args) => {
		if (list.fails) throw new Error('offline');
		return original(...args);
	};
	expect(await s.run('pull', { pull: true })).toMatchObject({ result: 'failed' });
	expect(s.remoteFs.files.size).toBe(2);
	list.fails = false;
	expect(await s.run('manual', { preview: true })).toStrictEqual({ result: 'noop' });
	expect(keys(s.named('requestPreview')[0]).toSorted()).toStrictEqual([
		'download edited.md',
		'removeRemote gone.md',
	]);
	await s.run();
	await s.run();
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['edited.md']);
	expect(s.localFs.text('edited.md')).toBe('edited elsewhere');
	expect(s.settings.passedOnDeletions).toStrictEqual({});
});

test('a pull that finds nothing goes on with the copy; one that stops does not', async () => {
	const pull = async (reason: SyncTerminateReason) => {
		const { engine, requests } = fakeEngine('after', ({ options }) =>
			Promise.resolve(options.pull ? reason : { result: 'noop' }),
		);
		const s = setup({ engine, local: { 'a.md': 'a' } });
		return { calls: requests, reason: await s.run('pull', { pull: true }) };
	};
	const nothing = await pull({ result: 'noop' });
	expect(nothing.reason).toStrictEqual({ result: 'completed' });
	expect(nothing.calls).toHaveLength(2);
	const cancelled = await pull({ result: 'cancelled' });
	expect(cancelled.reason).toStrictEqual({ result: 'cancelled' });
	expect(cancelled.calls).toHaveLength(1);
});

test('nothing is pulled or copied when the backend fails before or after the pull', async () => {
	const { engine, requests } = fakeEngine('after', () => {
		s.remoteFs.fs.list = () => Promise.reject(new Error('offline'));
		s.remoteFs.fs.exists = () => Promise.resolve(true);
		return Promise.resolve({ result: 'completed' });
	});
	const s = setup({ engine, local: { 'a.md': 'a' } });
	const offline = { error: 'offline', result: 'failed' } as const;
	expect(await s.run('pull', { pull: true })).toStrictEqual(offline);
	expect(requests).toHaveLength(1);
	expect(await s.run('pull', { pull: true })).toStrictEqual(offline);
	expect(requests).toHaveLength(1);
});

/** Two notes that clash, and one that does not. */
function clashing(engine?: SyncEngineEntry) {
	const s = setup({ engine, synced: { 'a.md': 'old', 'b.md': 'old', 'c.md': 'old' } });
	for (const key of ['a.md', 'b.md']) {
		s.localFs.put(key, `${key} here`);
		s.remoteFs.put(key, `${key} on Drive`);
	}
	s.localFs.put('c.md', 'edited');
	const db = openMemoryDB(`sync-conflicts-${Math.random()}`) as never;
	const conflictResolver = smartMergeResolver(db, () => 'ns');
	const run = (options: SyncOptions = {}) =>
		s.run(options.choose ? 'choose' : 'manual', { conflictResolver, ...options });
	const answer = (choice: ConflictChoice, forAll = false) =>
		s.on('requestConflictChoice', () => s.dispatch('conflictChosen', { choice, forAll }));
	const asked = () =>
		(s.named('requestConflictChoice') as Array<{ key: string }>).map(({ key }) => key);
	const waiting = () => Object.keys(s.settings.waitingConflicts).toSorted();
	return { ...s, answer, asked, run, waiting };
}

test('files that clash wait, everything else syncs, and nobody is stopped', async () => {
	const s = clashing();
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md']);
	expect(s.named('conflictHeld')).toStrictEqual(['a.md', 'b.md']);
	expect((s.named('taskCompleted') as Array<{ key: string }>).map(({ key }) => key)).toEqual([
		'c.md',
	]);
	expect(s.remoteFs.text('c.md')).toBe('edited');
	expect([...s.localFs.files.keys(), ...s.remoteFs.files.keys()]).toHaveLength(6);
	// The next sync does not even plan them, and a preview still shows them.
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md']);
	expect(s.named('executionStarted')).toHaveLength(1);
	await s.run({ preview: true });
	expect(keys(s.named('requestPreview')[0])).toStrictEqual([
		'resolveConflict a.md',
		'resolveConflict b.md',
	]);
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md']);
	expect(s.asked()).toStrictEqual([]);
});

test('choosing asks about each file, and one put off keeps waiting', async () => {
	const s = clashing();
	await s.run();
	s.on('requestConflictChoice', ({ key }: { key: string }) =>
		s.dispatch('conflictChosen', { choice: key === 'a.md' ? 'there' : 'later', forAll: false }),
	);
	await s.run({ choose: true });
	expect(s.asked()).toStrictEqual(['a.md', 'b.md']);
	expect(s.localFs.text('a.md')).toBe('a.md on Drive');
	expect(s.waiting()).toStrictEqual(['b.md']);
	expect(s.remoteFs.text('b.md')).toBe('b.md on Drive');
	// Edited to match on another device.
	s.remoteFs.put('b.md', 'b.md here');
	await s.run();
	expect(s.waiting()).toStrictEqual([]);
});

test('one answer goes for all, and syncing one note asks about that one only', async () => {
	const all = clashing();
	all.answer('here', true);
	await all.run({ choose: true });
	expect(all.asked()).toStrictEqual(['a.md']);
	expect(all.remoteFs.text('b.md')).toBe('b.md here');
	expect(all.waiting()).toStrictEqual([]);

	const one = clashing();
	await one.run();
	one.answer('here');
	await one.run({ choose: true, only: 'b.md' });
	expect(one.asked()).toStrictEqual(['b.md']);
	expect(one.waiting()).toStrictEqual(['a.md']);
});

test('stopping at a question ends the sync, and asks nothing more', async () => {
	const s = clashing();
	await s.run();
	s.on('requestConflictChoice', () => s.dispatch('syncCanceled'));
	expect(await s.run({ choose: true })).toStrictEqual({ result: 'cancelled' });
	expect(s.asked()).toHaveLength(1);
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md']);
});

test('another conflict strategy settles what was waiting', async () => {
	const s = clashing();
	await s.run();
	s.settings.conflictResolver = 'keepLocal';
	await s.run({ conflictResolver: keepLocalResolver });
	expect(s.waiting()).toStrictEqual([]);
	expect(s.remoteFs.text('a.md')).toBe('a.md here');
});

test('an engine shares the list of waiting files, until it is turned off', async () => {
	const asking: Array<boolean> = [];
	const role: { current: 'after' | 'off' } = { current: 'after' };
	const s = clashing({
		...fakeEngine('after', ({ desk, options }) => {
			asking.push(Boolean(options.choose));
			if (!options.pull) desk.hold('git.md', 'pull');
			return Promise.resolve({ result: 'noop' });
		}).engine,
		role: () => role.current,
	});
	await s.run();
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md', 'git.md']);
	expect(s.settings.waitingConflicts['git.md'].by).toBe('engine');
	s.answer('later');
	await s.run({ choose: true, pull: true });
	// Put off in the first round, a file is not asked about in the rounds that follow.
	expect(s.asked()).toStrictEqual(['a.md', 'b.md']);
	expect(asking).toStrictEqual([false, true, false]);
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md', 'git.md']);
	role.current = 'off';
	await s.run();
	expect(s.waiting()).toStrictEqual(['a.md', 'b.md']);
});

test('a note renamed on Drive and edited here stays one note', async () => {
	const s = setup({ synced: { 'old.md': 'text' } });
	s.remoteFs.rename('old.md', 'new.md');
	s.localFs.put('old.md', 'edited');
	await s.run();
	for (const side of [s.localFs, s.remoteFs])
		expect([...side.files.keys()]).toStrictEqual(['new.md']);
	expect(s.remoteFs.text('new.md')).toBe('edited');
	expect(s.logs()).toContain('Discovered and converted 1 move task(s).');
});

/** A note renamed and also edited in the vault since the last sync. */
function renamedAndEdited(settings: Record<string, unknown> = {}) {
	const s = setup({
		settings: { neverDeleteRemote: true, renames: { 'new/b.md': 'old/a.md' }, ...settings },
		synced: { 'old/': '', 'old/a.md': 'one\ntwo\nthree\n' },
	});
	s.localFs.folders.add('new/');
	s.localFs.rename('old/a.md', 'new/b.md');
	s.localFs.put('new/b.md', 'ONE\ntwo\nthree\n');
	const run = (options: SyncOptions = {}) =>
		s.run('manual', {
			conflictResolver: smartMergeResolver(db, () => 'ns'),
			...options,
		});
	const db = openMemoryDB(`renames-${Math.random()}`) as never;
	return { ...s, run };
}

test('a note renamed and also edited stays one note on Drive', async () => {
	const s = renamedAndEdited();
	expect(await s.run()).toStrictEqual({ result: 'completed' });
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['new/b.md']);
	expect(s.remoteFs.text('new/b.md')).toBe('ONE\ntwo\nthree\n');
	expect(s.settings.keptOnRemote).not.toHaveProperty('old/a.md');
	expect(s.records.has('old/a.md')).toBe(false);
	expect(await s.run()).toStrictEqual({ result: 'noop' });
	expect(s.settings.renames).toStrictEqual({});
});

test('opening the renamed note first gives the same result', async () => {
	const s = renamedAndEdited();
	await s.run({ only: 'new/b.md' });
	await s.run();
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['new/b.md']);
});

test('renamed and edited here, edited on Drive too: one note, and no text is lost', async () => {
	const s = renamedAndEdited();
	s.remoteFs.put('old/a.md', 'one\ntwo\nTHREE\n');
	await s.run();
	expect([...s.remoteFs.files.keys()]).toStrictEqual(['new/b.md']);
	expect([...s.localFs.files.keys()]).toStrictEqual(['new/b.md']);
	// Without the text both started from it waits for a choice; neither side was replaced.
	expect(s.localFs.text('new/b.md')).toBe('ONE\ntwo\nthree\n');
	expect(s.remoteFs.text('new/b.md')).toBe('one\ntwo\nTHREE\n');
	expect(Object.keys(s.settings.waitingConflicts)).toStrictEqual(['new/b.md']);
});

test('a new note under the old name, or on Drive under the new one, is not mistaken', async () => {
	const again = renamedAndEdited();
	again.localFs.put('old/a.md', 'another note');
	await again.run();
	expect([...again.remoteFs.files.keys()].toSorted()).toStrictEqual(['new/b.md', 'old/a.md']);
	expect(again.remoteFs.text('old/a.md')).toBe('another note');
	const taken = renamedAndEdited();
	taken.remoteFs.put('new/b.md', 'from the phone');
	await taken.run();
	expect(taken.remoteFs.files.has('old/a.md')).toBe(true);
	const gone = renamedAndEdited();
	gone.remoteFs.remove('old/a.md');
	await gone.run();
	expect([...gone.remoteFs.files.keys()]).toStrictEqual(['new/b.md']);
});

/** Two devices edit different lines, and the other one is first by a moment. */
function overtaken(times: number, theirs = 'one\ntwo\nTHREE\n') {
	const s = setup({ synced: { 'a.md': 'one\ntwo\nthree\n' } });
	s.localFs.put('a.md', 'ONE\ntwo\nthree\n');
	const { write } = s.remoteFs.fs;
	let left = times;
	s.remoteFs.fs.write = (key, value, stat) => {
		if (left-- <= 0) return write(key, value, stat);
		s.remoteFs.put('a.md', theirs);
		return Promise.reject(new RemoteChangedError(key));
	};
	return s;
}

test('a file another device just changed is compared again at once', async () => {
	const s = overtaken(1);
	const seen: Array<string> = [];
	const conflictResolver = ({ key }: { key: string }) => void seen.push(key);
	expect(await s.run('manual', { conflictResolver })).toStrictEqual({ result: 'completed' });
	expect(seen).toStrictEqual(['a.md']);
	expect(s.remoteFs.text('a.md')).toBe('one\ntwo\nTHREE\n');
	expect(s.localFs.text('a.md')).toBe('ONE\ntwo\nthree\n');
	expect(s.named('taskFailed')).toHaveLength(0);
	expect(s.named('syncTerminated')).toHaveLength(1);
});

test('when another device never stops, the sync says so instead of going on', async () => {
	const s = overtaken(9, 'one\ntwo\nTHREE\n');
	expect((await s.run()).result).toBe('failed');
	expect(s.localFs.text('a.md')).toBe('ONE\ntwo\nthree\n');
});
