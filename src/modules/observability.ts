import type { Events, Translations } from '@';
import type { App, Command, DataAdapter, IconName } from 'obsidian';
import { Notice, Platform } from 'obsidian';
import type { Ref } from '@/shared/reactive';
import type { SyncCounts, SyncSummary } from '@/sync/history';
import type { SkipState } from '@/sync/skip-list';
import type { Progress } from '@/types';
import { HistoryModal, LogModal } from '@/components/history-modal';
import { mountStatusBar, openPluginSettings } from '@/components/status-bar';
import { showProblemReport } from '@/settings/support';
import { getMessage } from '@/shared/error';
import { computed, ref } from '@/shared/reactive';
import { addToHistory, countTasks, emptyCounts } from '@/sync/history';
import { describeError } from '@/utils/describe-error';
import formatDateTime from '@/utils/format-date';
import roundPercent from '@/utils/round-percent';
import { formatTime } from '@/utils/unit-converter';
import type { Dispatch, On } from './event-bus';
import type { Snippet, Translate } from './i18n';
import type { SyncStage } from './progress-view';
import type { SyncTerminateReason, TaskInfo } from './sync';
import type { SyncTiming } from './sync-timing';
import { ANSWERS, QUESTIONS } from './progress-view';
import { isOverdue } from './sync-timing';

const MOBILE_SYNC_NOTICE_HIDE_DELAY = 2000;

export type LastSync = {
	at: number;
	result: SyncTerminateReason['result'];
	error?: string;
	/** Files on this device's skip list when the sync ended. */
	skipped?: number;
};

export type AddRibbonIcon = (
	icon: IconName,
	title: string,
	callback: (evt: MouseEvent) => void,
) => HTMLElement;

export default class Observability {
	private lastSyncTime = 0;
	private lastFailure?: string;
	private readonly sinceLastSyncText = ref('');
	private readonly paused = ref(false);
	/** No sync for twice the scheduled interval, while not paused. */
	private readonly overdue = ref(false);
	private readonly syncStage = ref<SyncStage>('none');
	private readonly walkProgress = ref<Progress>({ completed: 0, total: 1 });
	private readonly executionProgress = ref<Progress<TaskInfo>>({ completed: 0, total: 0 });
	private readonly cleanupCallbacks: Array<() => void> = [];
	private readonly t: Translate<Translations>;
	private readonly stageText = () => {
		const stage = this.syncStage();
		if (stage === 'walkingRemote') {
			const { completed, label = this.t('walkingRemote'), total } = this.walkProgress();
			return `${label} ${completed}/${total}`;
		} else if (stage === 'awaitingConfirmation' || stage === 'cancelled') return this.t(stage);
		else if (stage === 'executing') {
			const { completed, total } = this.executionProgress();
			return `${this.t('executing')} ${roundPercent(completed, total)}%`;
		} else if (stage === 'completed' || stage === 'completedNoop')
			return `${this.t(stage)}${this.sinceLastSyncText()}`;
		else if (stage === 'failed')
			return `${this.t('failed')}: ${describeError(this.lastFailure ?? '', this.t)}`;
		return '';
	};

	private readonly progressText = computed(
		() => {
			const text = this.stageText();
			const notes = [
				...(this.overdue() ? [this.t('syncOverdue')] : []),
				...(this.paused() ? [this.t('automaticSyncPausedStatus')] : []),
			];
			return [text, ...notes].filter(Boolean).join(' · ');
		},
		{
			deps: [
				this.syncStage,
				this.walkProgress,
				this.executionProgress,
				this.sinceLastSyncText,
				this.paused,
				this.overdue,
			],
		},
	);

	declare readonly events: {
		showStatusTextChanged: boolean;
	};

	declare readonly settings: {
		noticeStatusOnMobile: boolean;
		showStatusText: boolean;
		exportLogsDirectory: string;
		/** Result of the last sync on this device. Not synced, `data.json` is device-local. */
		lastSync?: LastSync;
		skipState: SkipState;
		automaticSyncPaused: boolean;
		scheduledSync: { enabled: boolean; value: number };
		syncTiming: SyncTiming;
		/** Recent sync summaries on this device, newest first. */
		syncHistory: Array<SyncSummary>;
		waitingConflicts: Record<string, unknown>;
	};
	declare readonly i18n: {
		startSync: string;
		startNonInteractiveSync: string;
		stopSync: string;
		pauseAutomaticSync: string;
		resumeAutomaticSync: string;
		automaticSyncPausedStatus: string;
		syncOverdue: string;
		syncHistory: string;
		syncLog: string;
		historyEmpty: string;
		historyCounts: Snippet<SyncCounts>;
		selectAll: string;
		showProgress: string;
		exportLogsToFile: string;
		exportLogsFailed: string;
		idle: string;
	};

	constructor(
		private readonly ctx: {
			addStatusBarItem: () => HTMLElement;
			setAutomaticSyncPaused: (paused: boolean) => void;
			waitsForUser: () => boolean;
			on: On<Events>;
			translate: Translate<Translations>;
			isIdle: Ref<boolean>;
			dispatch: Dispatch<Events>;
			requestSync: (trigger: string) => Promise<SyncTerminateReason>;
			showProgress: () => void;
			addCommand: (command: Command) => Command;
			addRibbonIcon: AddRibbonIcon;
			getLogs: () => string;
			app: App;
			saveSettings: () => Promise<void>;
		},
	) {
		this.t = ctx.translate;
	}

	readonly start = () => {
		const {
			ctx,
			t,
			setupCommands,
			syncStage,
			cleanupCallbacks,
			sinceLastSyncText,
			settings,
			progressText,
			walkProgress,
			executionProgress,
			setupStatus,
		} = this;
		const { requestSync, dispatch, isIdle, addRibbonIcon, on } = ctx;
		let totalSyncTasks = 0;
		let completedTasks = 0;
		let updateInterval: number | undefined;
		let currentTrigger = '';
		let stageBefore: SyncStage = 'executing';
		let currentCounts = emptyCounts();
		let noticeTimeout: number | undefined;
		let mobileSyncNotice: Notice | undefined;

		const awaitAnswer = () => {
			stageBefore = syncStage();
			syncStage('awaitingConfirmation');
		};
		// Until the first file is reported, or for good when nothing is left to do.
		const answered = () => syncStage(stageBefore);
		const advance = (current?: TaskInfo) =>
			executionProgress({ completed: ++completedTasks, current, total: totalSyncTasks });

		setupCommands();
		setupStatus();
		this.paused(settings.automaticSyncPaused);

		cleanupCallbacks.push(
			on('automaticSyncPausedChanged', (paused) => {
				this.paused(paused);
				this.overdue(false);
			}),
			on('syncStarted', ({ trigger }) => {
				currentTrigger = trigger;
				currentCounts = emptyCounts();
				syncStage('walkingRemote');
				this.overdue(false);
				window.clearInterval(updateInterval);
				sinceLastSyncText('');
				// Opening a note syncs it quietly; a notice for each would be noise.
				if (settings.noticeStatusOnMobile && Platform.isMobile && trigger !== 'fileOpen') {
					window.clearTimeout(noticeTimeout);
					mobileSyncNotice ??= new Notice(progressText(), 0);
				}
			}),
			...QUESTIONS.map((question) => on(question, awaitAnswer)),
			...ANSWERS.map((answer) => on(answer, answered)),
			on('executionStarted', (tasks) => {
				currentCounts = countTasks(tasks.map((task) => task.name));
				totalSyncTasks = tasks.length;
				completedTasks = 0;
				executionProgress({ completed: 0, total: totalSyncTasks });
				syncStage('executing');
			}),
			on('engineFollowed', () => syncStage('walkingRemote')),
			on('taskFailed', () => void currentCounts.failed++),
			on('remoteWalkProgress', (progress) => walkProgress(progress)),
			on('conflictHeld', () => {
				currentCounts.conflicts--;
				advance();
			}),
			on('taskCompleted', advance),
			on('syncTerminated', (reason) => {
				// Files that wait for a choice are not in sync yet.
				const waits = Object.keys(settings.waitingConflicts).length > 0;
				const result = reason.result === 'noop' && waits ? 'completed' : reason.result;
				if (mobileSyncNotice)
					noticeTimeout = window.setTimeout(() => {
						mobileSyncNotice?.hide();
						mobileSyncNotice = undefined;
					}, MOBILE_SYNC_NOTICE_HIDE_DELAY);
				// Not syncs for Last sync or the history: a preview only showed a plan, and an
				// opened note that was already in sync changed nothing.
				const quiet =
					currentTrigger === 'preview' ||
					(currentTrigger === 'fileOpen' && reason.result === 'noop');
				if (!quiet) {
					this.lastSyncTime = Date.now();
					const ended = {
						at: this.lastSyncTime,
						...(reason.result === 'failed' ? { error: reason.error } : {}),
						result,
					};
					this.settings.lastSync = {
						...ended,
						...(this.settings.skipState.skipped.length
							? { skipped: this.settings.skipState.skipped.length }
							: {}),
					};
					addToHistory(settings.syncHistory, {
						...ended,
						counts: currentCounts,
						trigger: currentTrigger,
					});
					void ctx.saveSettings();
				}
				const setUpdateInterval = () =>
					(updateInterval = window.setInterval(() => {
						const sinceNow = Date.now() - this.lastSyncTime;
						const time = formatTime(sinceNow).replace(' ', '');
						sinceLastSyncText(` ${time} ago`);
						this.overdue(!ctx.waitsForUser() && isOverdue(settings, sinceNow));
					}, 60_000));
				if (result === 'cancelled') syncStage('cancelled');
				else if (result === 'completed' || result === 'noop') {
					syncStage(result === 'completed' ? 'completed' : 'completedNoop');
					setUpdateInterval();
				} else if (reason.result === 'failed') {
					this.lastFailure = reason.error;
					syncStage('failed');
				}
				walkProgress({ completed: 0, total: 1 });
				executionProgress({ completed: 0, total: 0 });
			}),
			progressText.subscribe((text) => mobileSyncNotice?.setMessage(text)),
			() => {
				window.clearInterval(updateInterval);
				window.clearTimeout(noticeTimeout);
				mobileSyncNotice = undefined;
			},
		);
		const startIcon = addRibbonIcon('refresh-cw', t('startSync'), () => {
			if (isIdle()) void requestSync('manual');
		});
		startIcon.addClass('smart-sync-ribbon-action');
		const stopIcon = addRibbonIcon('square', t('stopSync'), () => dispatch('syncCanceled'));
		cleanupCallbacks.push(
			isIdle.subscribe(
				(idle) => {
					const svgIcon = startIcon.firstElementChild;
					if (!svgIcon) return;
					if (idle) {
						startIcon.removeAttribute('aria-disabled');
						svgIcon.removeClass('smart-sync-spin');
						stopIcon.hide();
					} else {
						startIcon.setAttr('aria-disabled', 'true');
						svgIcon.addClass('smart-sync-spin');
						stopIcon.show();
					}
				},
				{ immediate: true },
			),
		);
	};

	private readonly setupStatus = () => {
		const { ctx } = this;
		const bar = mountStatusBar(ctx.addStatusBarItem(), {
			idle: ctx.isIdle,
			idleText: this.t('idle'),
			onClick: () =>
				openPluginSettings(ctx.app, 'gdrive-smart-sync') || this.showSyncHistory(),
			showText: this.settings.showStatusText,
			text: this.progressText,
		});
		this.cleanupCallbacks.push(bar.cleanup, ctx.on('showStatusTextChanged', bar.showText));
	};

	private readonly setupCommands = () =>
		[
			{
				checkCallback: (checking: boolean) => {
					if (checking) {
						if (!this.ctx.isIdle()) return false;
						return true;
					}
					void this.ctx.requestSync('manual');
				},
				icon: 'refresh-cw',
				id: 'start-sync',
				name: this.t('startSync'),
			},
			{
				checkCallback: (checking: boolean) => {
					if (checking) {
						if (!this.ctx.isIdle()) return false;
						return true;
					}
					void this.ctx.requestSync('nonInteractiveManual');
				},
				icon: 'refresh-ccw-dot',
				id: 'start-non-interactive-sync',
				name: this.t('startNonInteractiveSync'),
			},
			{
				checkCallback: (checking: boolean) => {
					if (checking) {
						if (this.ctx.isIdle()) return false;
						return true;
					}
					this.ctx.dispatch('syncCanceled');
				},
				icon: 'x-circle',
				id: 'stop-sync',
				name: this.t('stopSync'),
			},
			{
				checkCallback: (checking: boolean) => {
					if (checking) {
						if (this.ctx.isIdle()) return false;
						return true;
					}
					this.ctx.showProgress();
				},
				icon: 'activity',
				id: 'show-progress',
				name: this.t('showProgress'),
			},
			{
				checkCallback: (checking: boolean) => {
					if (checking) return !this.settings.automaticSyncPaused;
					this.ctx.setAutomaticSyncPaused(true);
				},
				icon: 'pause',
				id: 'pause-automatic-sync',
				name: this.t('pauseAutomaticSync'),
			},
			{
				checkCallback: (checking: boolean) => {
					if (checking) return this.settings.automaticSyncPaused;
					this.ctx.setAutomaticSyncPaused(false);
				},
				icon: 'play',
				id: 'resume-automatic-sync',
				name: this.t('resumeAutomaticSync'),
			},
			{
				callback: () => this.showSyncHistory(),
				icon: 'history',
				id: 'show-sync-history',
				name: this.t('syncHistory'),
			},
			{
				callback: () => this.showSyncLog(),
				icon: 'scroll-text',
				id: 'show-sync-log',
				name: this.t('syncLog'),
			},
			{
				callback: () =>
					showProblemReport({
						app: this.ctx.app,
						getLogs: this.ctx.getLogs,
						settings: this.settings,
						translate: this.t,
					}),
				icon: 'file-text',
				// The id stays as it was, so hotkeys set for it keep working.
				id: 'copy-problem-report',
				name: this.t('problemReportTitle'),
			},
			{
				callback: () => void this.exportLogs(),
				icon: 'scroll-text',
				id: 'export-logs',
				name: this.t('exportLogsToFile'),
			},
		].forEach((command) => this.ctx.addCommand(command));

	private readonly exportLogs = async () => {
		const { getLogs, app, dispatch, translate } = this.ctx;
		const log = getLogs();
		const timestamp = new Date().toISOString().replaceAll(/[:.]/gu, '-');
		const fileName = `${timestamp}.md`;
		const { exportLogsDirectory } = this.settings;
		const filePath = `${exportLogsDirectory === '/' ? '' : exportLogsDirectory}${fileName}`;
		try {
			await mkdirRecursive(app.vault.adapter, exportLogsDirectory);
			const file = await app.vault.create(filePath, log);
			await app.workspace.getLeaf().openFile(file);
		} catch (error) {
			const message = getMessage(error);
			new Notice(`${translate('exportLogsFailed')}: ${message}`);
			dispatch('errorGeneral', `Export log failed: \`${message}\`.`);
		}
	};

	readonly dispose = () => {
		this.cleanupCallbacks.splice(0).forEach((fn) => fn());
		this.progressText.dispose();
	};

	private readonly showSyncLog = () => {
		const { t } = this;
		new LogModal(this.ctx.app, {
			log: this.ctx.getLogs(),
			selectAll: t('selectAll'),
			title: t('syncLog'),
		}).open();
	};

	private readonly showSyncHistory = () => {
		const { t } = this;
		new HistoryModal(this.ctx.app, {
			history: this.settings.syncHistory,
			showLog: this.showSyncLog,
			texts: {
				describe: (summary) => ({
					detail: [
						t('historyCounts', summary.counts),
						...(summary.error ? [describeError(summary.error, t)] : []),
					].join(' · '),
					heading: `${formatDateTime(summary.at)} · ${t(RESULT_TEXT[summary.result])} · ${summary.trigger}`,
				}),
				empty: t('historyEmpty'),
				showLog: t('syncLog'),
				title: t('syncHistory'),
			},
		}).open();
	};

	root = {
		executionProgress: this.executionProgress,
		exportLogs: this.exportLogs,
		showSyncHistory: this.showSyncHistory,
		showSyncLog: this.showSyncLog,
		syncStage: this.syncStage,
		walkProgress: this.walkProgress,
	};
}

const RESULT_TEXT = {
	cancelled: 'cancelled',
	completed: 'completed',
	failed: 'failed',
	noop: 'completedNoop',
} as const;

async function mkdirRecursive(adapter: DataAdapter, path: string): Promise<void> {
	const parts = path.split('/');
	let currentPath = '';
	for (const part of parts) {
		if (!part) return;
		currentPath = currentPath ? `${currentPath}/${part}` : part;
		if (!(await adapter.exists(currentPath))) await adapter.mkdir(currentPath);
	}
}
