import type { Context, Events, SelectFromContext, Translations } from '@';
import type { App, Command } from 'obsidian';
import type { Dispatch } from '@/modules/event-bus';
import type { Translate, TranslationResource } from '@/modules/i18n';
import type { SettingEntry } from '@/modules/setting';
import type { SyncEngineEntry } from '@/modules/sync-engine';
import hash from '@/shared/crypto';
import secretScope from '@/shared/secret-scope';
import type { GitDB, GitSyncContext, LastGitSync } from './git-sync';
import type { GitTranslations } from './i18n';
import type { PullContext } from './pull';
import type { Repository } from './repository';
import type { GitSettings } from './setting';
import GitSync from './git-sync';
import en from './i18n';
import { pullCommand, pullFromHost, pushCommand, pushToHost } from './pull';
import { HOST_NAMES } from './repository';
import gitSetting from './setting';

const TOKEN_ID = 'gdrive-smart-sync-git-token';
const LAST_SYNC_KEY = 'gdrive-smart-sync-git-last';

/** What Reset to defaults puts back; the rest ties the device to its repository. */
const PREFERENCES: Pick<GitSettings, 'automatic' | 'conflicts' | 'pullDeletesOnDrive'> = {
	automatic: false,
	conflicts: 'auto',
	pullDeletesOnDrive: true,
};

/** Syncs with a repository on GitHub, GitLab, Gitea or Bitbucket, instead of or after Drive. */
export default class Git {
	private readonly cleanup: Array<() => void> = [];
	private readonly scope: string;
	private readonly sync: GitSync;
	private disposed = false;

	constructor(
		private readonly ctx: SelectFromContext<{
			addCommand: (command: Command) => Command;
			app: App;
			executeSync: PullContext['executeSync'];
			isIdle: PullContext['isIdle'];
			dispatch: Dispatch<Events>;
			indexedDB: GitDB;
			translate: Translate<Translations & GitTranslations>;
			registerSetting: (entry: SettingEntry) => () => void;
			registerSyncEngine: (id: string, entry: SyncEngineEntry) => () => void;
			registerTranslations: (resource: TranslationResource) => void;
		}>,
	) {
		const { app, dispatch, indexedDB, translate } = ctx;
		ctx.registerTranslations(en);
		this.scope = secretScope(app);
		this.sync = new GitSync({
			app,
			dispatch,
			getToken: this.getToken,
			indexedDB,
			isDisposed: () => this.disposed,
			rules: () => this.settings,
			saveLast: (last) =>
				app.saveLocalStorage(LAST_SYNC_KEY, {
					pushedAt: this.getLast()?.pushedAt,
					...last,
				}),
			scope: this.scope,
			settings: this.moduleSettings,
			translate,
		});
	}

	declare readonly settings: ReturnType<GitSyncContext['rules']> & PullContext['settings'];

	readonly moduleSettings: GitSettings = {
		allowPublic: false,
		branch: '',
		host: 'github',
		mode: 'drive',
		repository: '',
		...PREFERENCES,
	};

	private readonly getLast = () =>
		(this.ctx.app.loadLocalStorage(LAST_SYNC_KEY) as LastGitSync | null) ?? undefined;

	readonly resetSettings = () => Object.assign(this.moduleSettings, PREFERENCES);

	// The mode and repository always travel: every device needs the same ones.
	readonly transferDefaults = PREFERENCES;

	readonly secrets = {
		export: (): Record<string, string> => {
			const repository = this.sync.repository();
			const token = repository && this.getToken(repository);
			return token ? { token } : {};
		},
		import: ({ token }: Record<string, string>) => {
			const repository = this.sync.repository();
			if (token && repository) this.setToken(repository, token);
			return Promise.resolve();
		},
	};

	// Each server has a token of its own, so pointing the settings at another server, by hand
	// or with an import, can never send it a token meant for the first.
	private readonly tokenId = ({ origin }: Repository) =>
		`${TOKEN_ID}-${hash(origin)}-${this.scope}`;

	private readonly getToken = (repository: Repository) =>
		this.ctx.app.secretStorage.getSecret(this.tokenId(repository)) ?? '';

	private readonly setToken = (repository: Repository, token: string) =>
		this.ctx.app.secretStorage.setSecret(this.tokenId(repository), token);

	private readonly pullContext = (): PullContext => ({
		executeSync: this.ctx.executeSync,
		gitSettings: this.moduleSettings,
		isIdle: this.ctx.isIdle,
		settings: this.settings,
		translate: this.ctx.translate,
	});

	readonly start = () => {
		this.ctx.addCommand(pullCommand(this.pullContext));
		this.ctx.addCommand(pushCommand(this.pullContext));
		const { registerSetting, registerSyncEngine } = this.ctx;
		const { moduleSettings, sync } = this;
		this.cleanup.push(
			registerSyncEngine('git', {
				clearRecords: sync.clearRecords,
				destination: () => {
					const repository = sync.repository();
					if (!repository) return;
					const { host, name, owner } = repository;
					return `${HOST_NAMES[host]} · ${owner}/${name}`;
				},
				isManual: () => !moduleSettings.automatic,
				role: () =>
					moduleSettings.mode === 'drive'
						? 'off'
						: moduleSettings.mode === 'git'
							? 'alone'
							: 'after',
				run: sync.run,
			}),
			registerSetting({
				apply: gitSetting({
					...(this.ctx as Context),
					check: sync.test,
					forgetChecks: sync.forgetChecks,
					getLast: this.getLast,
					getRepository: sync.repository,
					getToken: this.getToken,
					pull: () => pullFromHost(this.pullContext()),
					push: () => pushToHost(this.pullContext()),
					setToken: this.setToken,
					settings: moduleSettings,
				}),
				priority: 690,
			}),
		);
	};

	readonly dispose = () => {
		this.disposed = true;
		this.cleanup.splice(0).forEach((fn) => fn());
	};
}
