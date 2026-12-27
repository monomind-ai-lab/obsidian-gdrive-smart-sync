import type { StoreSync } from '@/shared/key-value-store';
import type { DriveFile } from './api';

/** What this device last did to a file: how Drive described it afterwards, or that it is gone. */
export type OwnChange = { file: DriveFile; isRemoved?: boolean };

/** True when Drive's answer describes the file as it was before what is already known. */
export const isOlder = (file: DriveFile, known: DriveFile | undefined) =>
	Number(file.version) < Number(known?.version);

/**
 * Drive's list of changes runs a few seconds behind. Without this, a sync that soon follows
 * another sees the files as they were before its own uploads, takes that for a change made
 * elsewhere, and reports clashes with itself.
 */
export default class OwnChanges {
	constructor(private readonly store: StoreSync<OwnChange>) {}

	readonly wrote = (file: DriveFile) => {
		// Without all of it the file could not be placed in the folder.
		if (file.id && file.name && file.mimeType && file.parents)
			this.store.set(file.id, { file });
	};

	/** `trashed` is Drive's answer when the file went to the trash, from where it can come back. */
	readonly removed = (id: string, trashed?: DriveFile) => {
		if (trashed && trashed.version === undefined) this.store.delete(id);
		else
			this.store.set(id, {
				file: { id, mimeType: '', name: '', version: trashed?.version },
				isRemoved: true,
			});
	};

	readonly isRemovedHere = (id: string) => this.store.get(id)?.isRemoved === true;

	/** Deleted here, and not restored elsewhere since. */
	readonly isGone = (file: DriveFile) => {
		const own = this.store.get(file.id);
		if (!own?.isRemoved) return false;
		// Without a version, it was deleted for good.
		return own.file.version === undefined || isOlder(file, own.file);
	};

	/** The files of an earlier listing, brought up to date with what was done since. */
	readonly addTo = (files: Array<DriveFile>): Array<DriveFile> => {
		const byId = new Map(files.map((file) => [file.id, file]));
		for (const { file, isRemoved } of this.store.values())
			if (isRemoved) byId.delete(file.id);
			else if (!isOlder(file, byId.get(file.id))) byId.set(file.id, file);
		return [...byId.values()];
	};

	/** Corrects a listing made just now. What it does not have may be deleted elsewhere. */
	readonly correct = (files: Array<DriveFile>): Array<DriveFile> =>
		files
			.filter((file) => !this.isGone(file))
			.map((file) => {
				const own = this.store.get(file.id);
				return own && !own.isRemoved && isOlder(file, own.file) ? own.file : file;
			});

	/** The writes are in the saved listing now. Deletions are not, so those stay known. */
	readonly saved = () => {
		for (const { file, isRemoved } of this.store.values())
			if (!isRemoved) this.store.delete(file.id);
	};
}
