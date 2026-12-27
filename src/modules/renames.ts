import type { App, EventRef, TAbstractFile } from 'obsidian';
import { TFile } from 'obsidian';
import type { KnownRenames } from '@/sync/utils/known-renames';
import { addRename } from '@/sync/utils/known-renames';

/** A renamed folder reports every file in it: the first is saved at once, the others together. */
const SAVE_DELAY = 1000;

/**
 * Remembers what the user renames until the next sync. Without it, a note renamed and also
 * edited looks like a new note next to a deleted one.
 */
export default class Renames {
	private saveTimer?: number;
	private isUnsaved = false;

	constructor(
		private readonly ctx: {
			app: App;
			registerEvent: (ref: EventRef) => void;
			saveSettings: () => Promise<void>;
			usesRemoteFs: () => boolean;
		},
	) {}

	declare readonly settings: { renames: KnownRenames };

	readonly start = () => {
		const { app, registerEvent, usesRemoteFs } = this.ctx;
		app.workspace.onLayoutReady(() => {
			registerEvent(
				app.vault.on('rename', (file: TAbstractFile, oldPath: string) => {
					if (!(file instanceof TFile) || !usesRemoteFs()) return;
					addRename(this.settings.renames, oldPath, file.path);
					this.save();
				}),
			);
			registerEvent(
				app.vault.on('delete', ({ path }) => {
					// What is written under that name later is another file.
					if (!(path in this.settings.renames)) return;
					delete this.settings.renames[path];
					this.save();
				}),
			);
		});
	};

	readonly dispose = () => {
		if (this.saveTimer === undefined) return;
		window.clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		if (this.isUnsaved) void this.ctx.saveSettings();
	};

	// Obsidian may close right after a rename, so waiting to save would lose it.
	private readonly save = () => {
		if (this.saveTimer !== undefined) {
			this.isUnsaved = true;
			return;
		}
		this.isUnsaved = false;
		void this.ctx.saveSettings();
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = undefined;
			if (this.isUnsaved) this.save();
		}, SAVE_DELAY);
	};
}
