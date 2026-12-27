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

/** What a pull brings in: every change made in the repository. The rest goes the other way. */
export const isIncoming = ({ name }: PlannedChange) =>
	name === 'download' ||
	name === 'moveLocal' ||
	name === 'removeLocal' ||
	name === 'resolveConflict';

export type PullContext = {
	executeSync: (trigger: string, options?: SyncOptions) => Promise<SyncTerminateReason>;
	isIdle: Ref<boolean>;
	settings: Pick<Settings, 'confirmDeleteInAutoSync' | 'decider'>;
	gitSettings: GitSettings;
	translate: Translate<GitTranslations>;
};

/**
 * Brings changes made in the repository into the vault. Like a push, it runs directly rather
 * than through the scheduler, which would merge it with a waiting sync.
 */
export function pullFromHost(ctx: PullContext) {
	const { executeSync, gitSettings, isIdle, settings, translate } = ctx;
	if (!isIdle()) return void new Notice(translate('gitBusy'));
	const withDrive = gitSettings.mode === 'both';
	// A mirror would delete or overwrite what was just pulled.
	if (withDrive && settings.decider !== 'bidirectional')
		return void new Notice(translate('pullNeedsBidirectional'), 8000);
	new Notice(translate('pullStarted', { service: HOST_NAMES[gitSettings.host], withDrive }));
	void executeSync('pull', {
		needConfirmDeletion: settings.confirmDeleteInAutoSync,
		pull: true,
	});
}

/** Copies the vault's changes to the repository. What changed on both sides waits for a pull. */
export function pushToHost({ executeSync, gitSettings, isIdle, settings, translate }: PullContext) {
	if (!isIdle()) return void new Notice(translate('gitBusy'));
	const withDrive = gitSettings.mode === 'both';
	new Notice(translate('pushStarted', { service: HOST_NAMES[gitSettings.host], withDrive }));
	void executeSync('push', {
		needConfirmDeletion: settings.confirmDeleteInAutoSync,
		push: true,
	});
}

/** A command that is offered only while a repository is used. */
const gitCommand = (
	getContext: () => PullContext,
	run: (ctx: PullContext) => void,
	command: Pick<Command, 'icon' | 'id' | 'name'>,
): Command => ({
	...command,
	checkCallback: (checking) => {
		const ctx = getContext();
		if (ctx.gitSettings.mode === 'drive') return false;
		if (!checking) run(ctx);
		return true;
	},
});

export const pullCommand = (getContext: () => PullContext) =>
	gitCommand(getContext, pullFromHost, {
		icon: 'git-pull-request-arrow',
		id: 'pull-from-repository',
		name: getContext().translate('pullCommand'),
	});

export const pushCommand = (getContext: () => PullContext) =>
	gitCommand(getContext, pushToHost, {
		icon: 'upload-cloud',
		id: 'push-to-repository',
		name: getContext().translate('pushCommand'),
	});
