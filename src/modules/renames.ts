import type { App, EventRef, TAbstractFile } from 'obsidian';
import { TFile } from 'obsidian';
import type { KnownRenames } from '@/sync/utils/known-renames';
import { addRename } from '@/sync/utils/known-renames';

/**
 * Remembers what the user renames until the next sync. Without it, a note renamed and also
 * edited looks like a new note next to a deleted one.
 */
export default class Renames {
	private isSaving = false;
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
					void this.save();
				}),
			);
			registerEvent(
				app.vault.on('delete', ({ path }) => {
					// What is written under that name later is another file.
					if (!(path in this.settings.renames)) return;
					delete this.settings.renames[path];
					void this.save();
				}),
			);
		});
	};

	/**
	 * Obsidian may close right after a rename, so this never waits. A renamed folder reports every
	 * file in it; those that come in during a save go together in the next.
	 */
	private readonly save = async () => {
		this.isUnsaved = true;
		if (this.isSaving) return;
		this.isSaving = true;
		try {
			while (this.isUnsaved) {
				this.isUnsaved = false;
				// oxlint-disable-next-line no-await-in-loop : one save after the other.
				await this.ctx.saveSettings();
			}
		} finally {
			this.isSaving = false;
		}
	};
}
