export type { Binary } from '@/shared/binary';

export type MaybePromise<T> = Promise<T> | T;
export type TogglableValue<T = number> = { enabled: boolean; value: T };

export type FileStat = {
	isDir: false;
	key: string;
	mtime: number;
	size: number;
	// Etag or other kinds of string whose equality signifies the file is unchanged
	uid: string;
	/** The remote's MD5 of the content as lowercase hex, when it reports one. */
	md5?: string;
	/** Further files that the remote has under the same path. */
	twins?: Array<Twin>;
	/** There is no such file. It only carries what was there, as twins. */
	isGone?: true;
};
/** A file with the same path as another, made when two devices create one at the same time. */
export type Twin = {
	uid: string;
	/** Deletes it. When it was this device's version of the file, `onClaimed` runs first. */
	discard: (onClaimed?: () => Promise<void>) => Promise<void>;
};
export type FolderStat = {
	isDir: true;
	key: string;
};
export type Stat = FileStat | FolderStat;
export type RecordStat = { isDir: false; local: string; remote: string } | { isDir: true };
export type StatsMap = Map<string, Stat>;
export type RecordStatsMap = Map<string, RecordStat>;

export type GlobMatchRule = {
	expr: string;
	caseSensitive: boolean;
};

export type Progress<T = string> = {
	total: number;
	completed: number;
	current?: T;
	/** What is being done, when it is not listing the remote. */
	label?: string;
};
/** An item found while listing one side. */
export type ListProgress = Required<Omit<Progress, 'label'>>;
