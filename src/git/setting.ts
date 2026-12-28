import type { App, SettingGroupItem } from 'obsidian';
import { Notice } from 'obsidian';
import type { Translate } from '@/modules/i18n';
import type { CallableOrObjectTree } from '@/modules/setting';
import type { LabelDefinition } from '@/settings/utils';
import { WHERE } from '@/settings/layout';
import { choiceRows } from '@/settings/strategy';
import { s } from '@/settings/utils';
import { getMessage } from '@/shared/error';
import formatDateTime from '@/utils/format-date';
import type { LastGitSync } from './git-sync';
import type { GitTranslations } from './i18n';
import type { GitHost, Repository } from './repository';
import { HOSTS, HOST_NAMES, parseRepository, repositoryUrl, tokenPage } from './repository';

export type GitSettings = {
	/** What the vault syncs with: Google Drive, a Git host, or Drive with a backup on the host. */
	mode: 'drive' | 'git' | 'both';
	host: GitHost;
	/** Off, the host is only contacted when the user starts it: a push, a pull or a sync. */
	automatic: boolean;
	/** Its web address, or what the user typed while that is not one yet. */
	repository: string;
	/** Empty for the default branch of the repository. */
	branch: string;
	conflicts: 'auto' | 'keep-both' | 'local' | 'remote';
	allowPublic: boolean;
	/** What a pull deletes or renames goes from Google Drive too, also when Drive keeps the rest. */
	pullDeletesOnDrive: boolean;
};

const INVALID = 'smart-sync-invalid-input';

export default function gitSetting(ctx: {
	app: App;
	translate: Translate<GitTranslations>;
	saveSettings: () => Promise<void>;
	refreshSettingTab: () => void;
	rerenderSettingTab: () => void;
	matchLabel: () => LabelDefinition;
	settings: GitSettings;
	getRepository: () => Repository | undefined;
	getToken: (repository: Repository) => string;
	setToken: (repository: Repository, token: string) => void;
	getLast: () => LastGitSync | undefined;
	pull: () => void;
	push: () => void;
	check: () => Promise<{ isPrivate?: boolean }>;
	/** Settings the check of the repository depends on have changed. */
	forgetChecks: () => void;
}): CallableOrObjectTree {
	const { getRepository, getToken, matchLabel, settings, translate: t } = ctx;
	const usesGit = () => settings.mode !== 'drive';
	const save = () => {
		ctx.forgetChecks();
		void ctx.saveSettings();
	};
	const redraw = () => {
		ctx.rerenderSettingTab();
		ctx.refreshSettingTab();
	};

	const modes = () =>
		choiceRows(
			[
				{
					description: t('modeDriveDescription'),
					key: 'drive',
					name: t('modeDrive'),
					order: 1,
				},
				{ description: t('modeGitDescription'), key: 'git', name: t('modeGit'), order: 2 },
				{
					description: t('modeBothDescription'),
					key: 'both',
					name: t('modeBoth'),
					order: 3,
				},
			],
			() => settings.mode,
			(mode) => {
				settings.mode = mode as GitSettings['mode'];
				save();
				redraw();
			},
		);

	const service = s(() => ({
		desc: t('gitServiceDescription'),
		name: t('gitService'),
		render: (setting) => {
			setting.addDropdown((dropdown) => {
				for (const host of HOSTS)
					dropdown.addOption(
						host,
						host === 'gitea' ? t('gitServiceGitea') : HOST_NAMES[host],
					);
				dropdown.setValue(settings.host).onChange((value) => {
					settings.host = value as GitHost;
					save();
					redraw();
				});
			});
		},
	}));

	const repository = s(() => ({
		desc: t('repositoryDescription'),
		labels: [matchLabel()],
		name: t('repository'),
		render: (setting) => {
			setting.settingEl.addClass('smart-sync-stacked-setting');
			setting.addText((text) => {
				const { inputEl } = text;
				const flag = () =>
					inputEl.toggleClass(INVALID, Boolean(text.getValue()) && !getRepository());
				text.setPlaceholder('https://github.com/you/notes').setValue(settings.repository);
				flag();
				inputEl.addEventListener('blur', () => {
					const value = text.getValue().trim();
					if (value === settings.repository) return;
					const parsed = parseRepository(value, settings.host);
					settings.repository = parsed ? repositoryUrl(parsed) : value;
					if (parsed) settings.host = parsed.host;
					text.setValue(settings.repository);
					flag();
					if (value && !parsed) new Notice(t('repositoryInvalid'));
					save();
					redraw();
				});
			});
		},
	}));

	const token = s(() => ({
		desc: t('accessTokenDescription', settings.host),
		name: t('accessToken'),
		render: (setting) => {
			setting.settingEl.addClass('smart-sync-stacked-setting');
			setting
				.addText((text) => {
					const current = getRepository();
					const saved = current ? getToken(current) : '';
					text.inputEl.type = 'password';
					text.setValue(saved).setDisabled(!current);
					text.inputEl.addEventListener('blur', () => {
						const value = text.getValue().trim();
						if (!current || value === getToken(current)) return;
						ctx.setToken(current, value);
						ctx.forgetChecks();
					});
				})
				.addButton((button) =>
					button.setButtonText(t('createToken')).onClick(() => {
						window.open(
							tokenPage(settings.host, getRepository(), ctx.app.vault.getName()),
						);
					}),
				);
		},
	}));

	const branch = s(() => ({
		desc: t('branchDescription'),
		labels: [matchLabel()],
		name: t('branch'),
		render: (setting) => {
			setting.addText((text) =>
				text
					.setPlaceholder(t('branchPlaceholder'))
					.setValue(settings.branch)
					.inputEl.addEventListener('blur', () => {
						const value = text.getValue().trim();
						text.setValue(value);
						if (value === settings.branch) return;
						settings.branch = value;
						save();
					}),
			);
		},
	}));

	const conflicts = s(() => ({
		desc: t('gitConflictsDescription'),
		name: t('gitConflicts'),
		render: (setting) => {
			setting.addDropdown((dropdown) =>
				dropdown
					.addOption('auto', t('gitConflictsAuto'))
					.addOption('keep-both', t('gitConflictsKeepBoth'))
					.addOption('local', t('gitConflictsLocal'))
					.addOption('remote', t('gitConflictsRemote'))
					.setValue(settings.conflicts)
					.onChange((value) => {
						settings.conflicts = value as GitSettings['conflicts'];
						void ctx.saveSettings();
					}),
			);
		},
		// A backup never changes the vault, so there is nothing to resolve.
		visible: () => settings.mode === 'git',
	}));

	const allowPublic = s(() => ({
		desc: t('allowPublicDescription'),
		name: t('allowPublic'),
		render: (setting) => {
			setting.addToggle((toggle) =>
				toggle.setValue(settings.allowPublic).onChange((value) => {
					settings.allowPublic = value;
					save();
				}),
			);
		},
	}));

	const describeLast = () => {
		const last = ctx.getLast();
		if (!last) return t('gitConnectionNever');
		const time = formatDateTime(last.at);
		return last.error
			? t('gitConnectionFailed', { error: last.error, time })
			: t('gitConnectionLast', { skipped: last.skipped, time });
	};
	const connection = s(() => ({
		desc: describeLast(),
		name: t('gitConnection'),
		render: (setting) => {
			setting.addButton((button) =>
				button.setButtonText(t('testGitConnection')).onClick(async () => {
					button.setDisabled(true);
					try {
						const { isPrivate = false } = await ctx.check();
						new Notice(
							t('gitConnected', { isPrivate, url: settings.repository }),
							8000,
						);
					} catch (error) {
						new Notice(getMessage(error), 8000);
					} finally {
						button.setDisabled(false);
					}
				}),
			);
		},
	}));

	const pull = s(() => ({
		desc: t('pullDescription', HOST_NAMES[settings.host]),
		name: t('pullFrom', HOST_NAMES[settings.host]),
		render: (setting) => {
			setting.addButton((button) => button.setButtonText(t('pull')).onClick(ctx.pull));
		},
	}));

	const push = s(() => {
		const pushedAt = ctx.getLast()?.pushedAt;
		return {
			desc: t('pushDescription', {
				service: HOST_NAMES[settings.host],
				time: pushedAt === undefined ? undefined : formatDateTime(pushedAt),
			}),
			name: t('pushTo', HOST_NAMES[settings.host]),
			render: (setting) => {
				setting.addButton((button) => button.setButtonText(t('push')).onClick(ctx.push));
			},
		};
	});

	const automatic = s(() => ({
		desc: t('gitAutomaticDescription', {
			service: HOST_NAMES[settings.host],
			withDrive: settings.mode === 'both',
		}),
		name: t('gitAutomatic', HOST_NAMES[settings.host]),
		render: (setting) => {
			setting.addToggle((toggle) =>
				toggle.setValue(settings.automatic).onChange((value) => {
					settings.automatic = value;
					void ctx.saveSettings();
					// Without Drive, When to sync only counts while this is on.
					ctx.rerenderSettingTab();
				}),
			);
		},
	}));

	const pullDeletes = s(() => ({
		desc: t('pullDeletesOnDriveDescription'),
		name: t('pullDeletesOnDrive'),
		render: (setting) => {
			setting.addToggle((toggle) =>
				toggle.setValue(settings.pullDeletesOnDrive).onChange((value) => {
					settings.pullDeletesOnDrive = value;
					void ctx.saveSettings();
				}),
			);
		},
		visible: () => settings.mode === 'both',
	}));

	// oxlint-disable-next-line eslint/sort-keys -- Rows are listed in screen order.
	return {
		[WHERE]: s(() => ({ heading: t('whereItSyncs'), items: modes(), type: 'group' })),
		560: s(
			(self) => ({
				heading: HOST_NAMES[settings.host],
				items: Object.values(self).map((node) => node(node) as SettingGroupItem),
				type: 'group',
				visible: usesGit,
			}),
			{
				1000: service,
				1010: repository,
				1020: token,
				1030: branch,
				1040: conflicts,
				1050: allowPublic,
				1060: connection,
				1070: push,
				1080: pull,
				1090: pullDeletes,
				1100: automatic,
			},
		),
	};
}
