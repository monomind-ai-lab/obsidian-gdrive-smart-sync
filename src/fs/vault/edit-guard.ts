import type { Stat } from '@/types';

/** The user changed a file after the sync looked at it, so the sync left it alone. */
export class EditedMeanwhileError extends Error {
	override readonly name = 'EditedMeanwhileError';
	constructor(key: string) {
		super(`"${key}" was edited while the sync ran, so the next sync takes it.`);
	}
}

/**
 * Remembers every file as the sync saw it. What a sync decided is only right for that version:
 * replacing or deleting a file that was edited since would lose the edit.
 */
export default class EditGuard {
	private listedAt?: number;
	private readonly seen = new Map<string, string>();
	/** Files this sync wrote itself. */
	private readonly own = new Set<string>();

	constructor(private readonly stat: (key: string) => Promise<Stat>) {}

	start() {
		this.listedAt = Date.now();
		this.seen.clear();
		this.own.clear();
	}

	saw(stat: Stat) {
		if (!stat.isDir) this.seen.set(stat.key, stat.uid);
	}

	wrote(key: string) {
		this.own.add(key);
	}

	moved(oldKey: string) {
		this.seen.delete(oldKey);
	}

	/** Throws when the file is no longer the one that was listed. */
	async check(key: string) {
		if (this.listedAt === undefined || this.own.has(key)) return;
		const seen = this.seen.get(key);
		const now = await this.stat(key).catch(() => {});
		// A name can be listed in another accent form than it is asked for, so a file that was not
		// listed only counts as new when it is.
		const isEdited =
			seen === undefined
				? now?.isDir === false && now.mtime >= this.listedAt
				: now?.isDir !== false || now.uid !== seen;
		if (isEdited) throw new EditedMeanwhileError(key);
	}
}
