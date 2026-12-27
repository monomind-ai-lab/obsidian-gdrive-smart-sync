import { DEFAULT_CONFIG_SYNC } from "./scope-config.ts";
import type { ConfigSync } from "./scope-config.ts";

export type ConflictStrategy = "auto" | "markers" | "keep-both" | "ask" | "local" | "remote";

/** The options the engine reads. The GitHub module fills them in for each sync. */
export interface VaultSyncSettings {
	owner: string;
	repo: string;
	branch: string;
	syncConfigDir: boolean;
	/** Which parts of the settings folder sync (when syncConfigDir is on). */
	configSync: ConfigSync;
	/** Sync hidden files and folders at the top of the vault (e.g. .github/, .editorconfig). */
	syncHidden: boolean;
	/** Also hidden files and folders inside normal folders (e.g. Notes/.assets/). Lists every folder on disk. */
	syncHiddenNested: boolean;
	/** Also exclude what the vault's .gitignore lists (and sync the .gitignore itself). */
	useGitignore: boolean;
	excludePatterns: string;
	maxFileSizeMB: number;
	conflictStrategy: ConflictStrategy;
	ignoreLineEndingChanges: boolean;
	fullScanMinutes: number;
	deleteGuardEnabled: boolean;
	deleteGuardMin: number;
	deleteGuardPercent: number;
	/** Commit author (empty = the host's default identity for the token). */
	authorName: string;
	authorEmail: string;
	/** Keep empty folders across devices (stored in .vault-sync/folders.json; off with encryption). */
	keepEmptyFolders: boolean;
}

export const DEFAULT_SETTINGS: VaultSyncSettings = {
	owner: "",
	repo: "",
	branch: "main",
	syncConfigDir: false,
	configSync: DEFAULT_CONFIG_SYNC,
	syncHidden: false,
	syncHiddenNested: false,
	useGitignore: false,
	excludePatterns: [
		"# One pattern per line, gitignore style",
		".trash/",
		".DS_Store",
		"Thumbs.db",
		"{config}/workspace.json",
		"{config}/workspace-mobile.json",
		"{config}/workspaces.json",
		"{config}/cache",
		"{config}/plugins/*/node_modules/",
	].join("\n"),
	maxFileSizeMB: 50,
	conflictStrategy: "auto",
	ignoreLineEndingChanges: true,
	fullScanMinutes: 30,
	deleteGuardEnabled: true,
	deleteGuardMin: 10,
	deleteGuardPercent: 20,
	authorName: "",
	authorEmail: "",
	keepEmptyFolders: true,
};

// Per-device sync state, kept in the plugin folder and never synced.
export interface SyncState {
	version: 1;
	/** Device that wrote this state (guards against state copied in by another sync tool). */
	deviceId?: string;
	repoKey: string;
	head: string | null;
	base: Record<string, string>;
	// h = git blob sha; n = sha of the LF-normalised text (text files with CRLF only).
	cache: Record<string, { m: number; s: number; h: string; n?: string }>;
	// Normalised-text hash of each base version, to recognise line-ending-only edits.
	baseNorm: Record<string, string>;
	lastFullScan: number;
	lastConfigScan: number;
	/** Codec fingerprint the cached hashes were computed with. */
	codecFingerprint: string;
	/** What was in scope at the last sync; when it changes, the next sync compares everything. */
	scopeSig?: string;
	/**
	 * Files moved out of this device's scope (found elsewhere in the vault with the same content):
	 * path → blob sha. Their repository copy is kept, without rescanning on every sync.
	 */
	keptMoved?: Record<string, string>;
	/** Windows: repository names this device can't store, as of the last sync. */
	winSeen?: string[];
	/** Windows: notes kept because they may have been renamed (and edited) into such a name: path → its spot. */
	winKept?: Record<string, string>;
	/** Empty folders as of the last sync (three-way base for .vault-sync/folders.json). */
	baseFolders?: string[];
	/** Remote files this device chose not to download (over its size limit), available on demand. */
	remoteOnly: Record<string, { sha: string; size: number }>;
	lastSync: number;
	lastSnapshot: number;
	dirty: boolean;
}

export const emptyState = (repoKey = ""): SyncState => ({
	version: 1,
	repoKey,
	head: null,
	base: {},
	cache: {},
	baseNorm: {},
	lastFullScan: 0,
	lastConfigScan: 0,
	codecFingerprint: "",
	remoteOnly: {},
	lastSync: 0,
	lastSnapshot: 0,
	dirty: false,
});

export type ConflictChoice = "local" | "remote" | "keep-both" | "markers" | "later" | { custom: string };

export interface ConflictInfo {
	path: string;
	/** Name of the remote side ("GitHub", "GitLab", …). */
	remoteLabel?: string;
	/** Name of the local side (default "This device"). */
	localLabel?: string;
	/** Title override, and whether to offer "merge with markers" (default true). */
	title?: string;
	markers?: boolean;
	localText: string | null;
	remoteText: string | null;
	/** The version both sides started from, when it is known and is text. */
	baseText?: string;
	localData: ArrayBuffer;
	remoteData: ArrayBuffer;
	/** Tells these two versions apart from later ones. */
	version: string;
	localSize: number;
	remoteSize: number;
}

export type DeleteGuardChoice = "proceed" | "skip" | "cancel";

/** Paths edited since the last sync, as reported by vault events. */
export interface LocalChanges {
	full: boolean;
	paths: Set<string>;
}

export interface SyncOptions {
	/** Paths left out of this sync (unchecked in review). They keep their old baseline. */
	defer?: Set<string>;
	/** Sync only these paths ("Sync current file"); everything else keeps its old baseline. */
	only?: Set<string>;
	/** First sync only (no baseline): which side wins when a file differs. Default: keep both. */
	firstSyncPrefer?: "local" | "remote";
	/** Changes only the vault. What it should send (merged files, say) is left for the next push. */
	receiveOnly?: boolean;
}
