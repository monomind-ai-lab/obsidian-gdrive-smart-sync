import type { Events } from '@';
import type { App, Command } from 'obsidian';
import { Notice } from 'obsidian';
import type { ChooseVersionTranslations } from '@/components/choose-version';
import type { Ref } from '@/shared/reactive';
import type { ConflictAnswer, WaitingConflicts } from '@/sync/conflict-desk';
import ChooseVersionModal from '@/components/choose-version';
import type { Dispatch, On } from './event-bus';
import type { Snippet, Translate } from './i18n';
import type { SyncOptions, SyncTerminateReason } from './sync';
import type { SyncEngineEntry } from './sync-engine';

type ConflictTranslations = ChooseVersionTranslations & {
	choose: string;
	chooseVersions: string;
	chooseVersionsBusy: string;
	chooseVersionsNeedsBidirectional: string;
	chooseVersionsStarted: string;
	filesWaiting: Snippet<number>;
	filesWaitingDescription: string;
	nothingToChoose: string;
};

/** Lets the user choose between versions that could not be combined, and reminds of them. */
export default class Conflicts {
	private readonly cleanup: Array<() => void> = [];
	private modal?: ChooseVersionModal;
	private reminder?: Notice;
	/** Files the user was already reminded of since Obsidian started. */
	private reminded = new Set<string>();

	constructor(
		private readonly ctx: {
			app: App;
			addCommand: (command: Command) => Command;
			dispatch: Dispatch<Events>;
			executeSync: (trigger: string, options?: SyncOptions) => Promise<SyncTerminateReason>;
			getSyncEngine: () => SyncEngineEntry | undefined;
			isIdle: Ref<boolean>;
			on: On<Events>;
			translate: Translate<ConflictTranslations>;
		},
	) {}

	declare readonly settings: { waitingConflicts: WaitingConflicts; decider: string };
	declare readonly events: { conflictChosen: ConflictAnswer };
	declare readonly i18n: ConflictTranslations;

	readonly start = () => {
		const { addCommand, app, dispatch, isIdle, on, translate } = this.ctx;
		let trigger = '';
		this.cleanup.push(
			on('syncStarted', (started) => void ({ trigger } = started)),
			on('requestConflictChoice', (question) => {
				this.modal = new ChooseVersionModal(app, {
					onAnswer: (answer) => {
						this.modal = undefined;
						dispatch('conflictChosen', answer);
					},
					question,
					translate,
				});
				this.modal.open();
			}),
			on('syncTerminated', () => {
				// Still open when the sync was stopped: there is nothing left to answer.
				this.modal?.close();
				if (trigger !== 'preview') this.remind(trigger);
			}),
		);
		addCommand({
			checkCallback: (checking) => {
				if (!this.waiting().length || !isIdle()) return false;
				if (!checking) void this.chooseVersions();
				return true;
			},
			icon: 'git-compare',
			id: 'choose-versions',
			name: translate('chooseVersions'),
		});
		app.workspace.onLayoutReady(() => this.remind('startup'));
	};

	readonly dispose = () => {
		this.cleanup.splice(0).forEach((fn) => fn());
		this.reminder?.hide();
		this.modal?.close();
	};

	private readonly waiting = () => Object.keys(this.settings.waitingConflicts);

	/** A sync that stops at each file that waits. Everything else syncs as usual. */
	private readonly chooseVersions = async () => {
		const { ctx, settings } = this;
		const { executeSync, getSyncEngine, isIdle, translate } = ctx;
		if (!isIdle()) return void new Notice(translate('chooseVersionsBusy'));
		// A copy may only change the vault during a pull, and a manual sync does nothing else.
		const engine = getSyncEngine();
		const isAfter = engine?.role() === 'after';
		const pull =
			(isAfter || Boolean(engine?.isManual?.())) &&
			Object.values(settings.waitingConflicts).some(({ by }) => by === 'engine');
		// A mirror would overwrite what was just chosen.
		if (pull && isAfter && settings.decider !== 'bidirectional')
			return void new Notice(translate('chooseVersionsNeedsBidirectional'), 8000);
		this.reminder?.hide();
		new Notice(translate('chooseVersionsStarted'));
		let asked = false;
		const off = ctx.on('requestConflictChoice', () => void (asked = true));
		const { result } = await executeSync('choose', { choose: true, ...(pull && { pull }) });
		off();
		// Settled meanwhile on another device, or by an edit.
		if (!asked && (result === 'completed' || result === 'noop') && !this.waiting().length)
			new Notice(translate('nothingToChoose'));
	};

	/** A notice that stays until it is tapped: a status bar is not visible on phones. */
	private readonly remind = (trigger: string) => {
		const waiting = this.waiting();
		const isNew = waiting.some((key) => !this.reminded.has(key));
		this.reminded = new Set(waiting);
		if (!waiting.length || trigger === 'choose') return this.reminder?.hide();
		if (!isNew && trigger !== 'manual') return;
		this.reminder?.hide();
		const { translate } = this.ctx;
		const content = createFragment((fragment) => {
			fragment.createDiv({ text: translate('filesWaiting', waiting.length) });
			fragment
				.createEl('button', { cls: 'mod-cta', text: translate('choose') })
				.addEventListener('click', () => void this.chooseVersions());
		});
		this.reminder = new Notice(content, 0);
	};

	readonly root = { chooseVersions: this.chooseVersions };
}
