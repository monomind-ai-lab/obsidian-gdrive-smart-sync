// A device with a vault in memory that syncs with a Git host, for the tests of the modes.

import type { Events } from '@';
import type { App } from 'obsidian';
import testDesk from '$/support/desk';
import translateWith from '$/support/translate';
import type { GitSyncContext, LastGitSync } from '@/git/git-sync';
import type { GitSettings } from '@/git/setting';
import type { SyncEngineRequest } from '@/modules/sync-engine';
import type { BaseTask } from '@/sync';
import type { ConflictChoice, ConflictQuestion, WaitingConflicts } from '@/sync/conflict-desk';
import core from '@/en';
import GitSync from '@/git/git-sync';
import en from '@/git/i18n';
import { ref } from '@/shared/reactive';
import { FakeFS } from './engine/fakes';

export default function createDevice(settings: Partial<GitSettings> = {}) {
	const vault = new FakeFS();
	const stores = new Map<string, Map<string, unknown>>();
	const events: Array<{ name: string; payload: unknown }> = [];
	const saved: Array<LastGitSync> = [];
	const questions: Array<unknown> = [];
	const choices: Array<ConflictQuestion> = [];
	const passedOn: Array<string> = [];
	const answers = {
		/** What the user picks for a file that clashes; without it nobody is there to ask. */
		conflict: undefined as undefined | ((question: ConflictQuestion) => ConflictChoice),
		deletions: true,
		tasks: (tasks: Array<BaseTask>) => tasks,
	};
	const waiting: WaitingConflicts = {};
	const disposed = ref(false);
	const rules = {
		exclusionRules: [] as Array<never>,
		exportLogsDirectory: 'Smart Sync Logs/',
		inclusionRules: [] as Array<never>,
		keptOnRemote: {} as Record<string, unknown>,
		maxFileSize: { enabled: false, value: 0 },
	};
	const gitSettings: GitSettings = {
		allowPublic: false,
		automatic: true,
		branch: '',
		conflicts: 'auto',
		host: 'github',
		mode: 'git',
		pullDeletesOnDrive: true,
		repository: 'https://github.com/me/notes',
		...settings,
	};
	const getStore = (name: string) => {
		const values = stores.get(name) ?? new Map<string, unknown>();
		stores.set(name, values);
		return {
			clear: () => Promise.resolve(values.clear()),
			get: (key: string) => Promise.resolve(structuredClone(values.get(key))),
			set: (key: string, value: unknown) =>
				Promise.resolve(void values.set(key, structuredClone(value))),
		};
	};
	const tokens = { current: 'token-1' };
	const sync = new GitSync({
		app: vault.app() as App,
		dispatch: (name: keyof Events, payload: unknown) => void events.push({ name, payload }),
		getToken: () => tokens.current,
		indexedDB: { getStore },
		isDisposed: disposed,
		rules: () => rules,
		saveLast: (last: LastGitSync) => void saved.push(last),
		scope: 'test',
		settings: gitSettings,
		translate: translateWith({ ...core, ...en }),
	} as unknown as GitSyncContext);
	const run = async (options: SyncEngineRequest['options'] = {}, isCancelled = ref(false)) => {
		const { conflict } = answers;
		const { asked, desk } = testDesk({
			answer: conflict && ((question) => ({ choice: conflict(question), forAll: false })),
			by: 'engine',
			waiting,
		});
		const ended = (await sync.run({
			confirmMassDeletion: (counts) => {
				questions.push(counts);
				return Promise.resolve(answers.deletions);
			},
			confirmTasks: (tasks) => {
				questions.push(tasks.map(({ key, name }) => [name, key]));
				return Promise.resolve(answers.tasks(tasks));
			},
			desk,
			isCancelled,
			options,
			passOnDeletions: (keys) => Promise.resolve(void passedOn.push(...keys)),
		})) as { result: string; error?: string };
		choices.push(...asked);
		if (ended.result === 'completed' || ended.result === 'noop') desk.settle(options.only);
		return ended;
	};
	return {
		answers,
		choices,
		disposed,
		events,
		/** Names and paths of what the last syncs reported. */
		notes: () =>
			Object.fromEntries(
				[...vault.files.keys()].toSorted().map((path) => [path, vault.text(path)]),
			) as Record<string, string>,
		/** Deletions the storage backend was asked to follow. */
		passedOn,
		payloads: (name: keyof Events) =>
			events.filter((event) => event.name === name).map(({ payload }) => payload),
		questions,
		rules,
		run,
		saved,
		settings: gitSettings,
		stores,
		sync,
		tokens,
		vault,
		/** Makes a file wait for a choice between the vault and Google Drive. */
		waitFor: (key: string) => {
			waiting[key] = { by: 'backend', strategy: 'smartMerge', version: '1 2' };
		},
		/** Files that wait for the user's choice. */
		waiting: () => Object.keys(waiting).toSorted(),
	};
}
