import type { Settings } from '@';
import type { Command } from 'obsidian';
import { Notice } from 'obsidian';
import type { Translate } from '@/modules/i18n';
import type { SyncOptions, SyncTerminateReason } from '@/modules/sync';
import type { Ref } from '@/shared/reactive';
import type { GitTranslations } from './i18n';
import type { PlannedChange } from './plan-tasks';
import type { GitSettings } from './setting';
import { HOST_NAMES } from './repository';

/**
 * What a pull may bring in: new files, edits and moves. Not deletions: a backup puts back what
 * is missing from the repository, so a deletion there would only sometimes be noticed.
 */
export const isIncoming = ({ name }: PlannedChange) =>
	name === 'download' || name === 'moveLocal' || name === 'resolveConflict';

export type PullContext = {
	executeSync: (trigger: string, options?: SyncOptions) => Promise<SyncTerminateReason>;
	isIdle: Ref<boolean>;
	settings: Pick<Settings, 'confirmDeleteInAutoSync' | 'decider'>;
	gitSettings: GitSettings;
	translate: Translate<GitTranslations>;
};

/**
 * Brings changes made in the repository into the vault while it is a backup of Google Drive.
 * Runs directly rather than through the scheduler, which would merge it with a waiting sync.
 */
export function pullFromHost(ctx: PullContext) {
	const { executeSync, gitSettings, isIdle, settings, translate } = ctx;
	if (!isIdle()) return void new Notice(translate('pullBusy'));
	// A mirror would delete or overwrite what was just pulled.
	if (settings.decider !== 'bidirectional')
		return void new Notice(translate('pullNeedsBidirectional'), 8000);
	new Notice(translate('pullStarted', HOST_NAMES[gitSettings.host]));
	void executeSync('pull', {
		needConfirmDeletion: settings.confirmDeleteInAutoSync,
		pull: true,
	});
}

/** The command, offered only while the repository is a backup; otherwise every sync pulls. */
export const pullCommand = (getContext: () => PullContext): Command => ({
	checkCallback: (checking) => {
		const ctx = getContext();
		if (ctx.gitSettings.mode !== 'both') return false;
		if (!checking) pullFromHost(ctx);
		return true;
	},
	icon: 'git-pull-request-arrow',
	id: 'pull-from-repository',
	name: getContext().translate('pullCommand'),
});
