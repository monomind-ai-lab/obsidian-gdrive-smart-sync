// What the sync engine needs from a git host. Implemented for GitHub (Git Data API), Gitea/Forgejo
// (ChangeFiles API), GitLab (Commits API) and Bitbucket. Paths here are repository paths (after any codec).

import type { PastCommit } from "./history.ts";
import { RemoteError, SyncError } from "./errors.ts";

export interface TreeEntry {
	path: string;
	mode: string;
	type: "blob" | "tree" | "commit";
	sha: string;
	size?: number;
}

/** Where a blob can be found: a repository path at a commit (or branch). */
export interface BlobHint {
	path: string;
	ref: string;
}

/** A file to write in a commit. `sha` reuses an existing blob; otherwise `load` provides the bytes. */
export interface Upsert {
	path: string;
	mode: string;
	sha?: string;
	load: () => Promise<ArrayBuffer>;
	/** UTF-8 text form, when the host may send it inline (plain text files only). */
	text?: (bytes: ArrayBuffer) => string | null;
}

export interface CommitRequest {
	branch: string;
	parent: string;
	parentTree: string;
	message: string;
	upserts: Upsert[];
	deletes: string[];
	/** Repository path → blob sha at `parent`, when the caller already knows it (saves a tree listing). */
	existing?: Map<string, string>;
	/** Called as upload batches complete. */
	progress?: (done: number, total: number) => void;
	/** Commit author (the host's default identity when absent). */
	author?: { name: string; email: string };
}

export interface CommitResult {
	sha: string;
	/** False when the host committed on top of a newer head (it merged non-conflicting changes). */
	fastForward: boolean;
	/** Blob shas the host stored, by path, when known. */
	blobShas?: Map<string, string>;
}

export type Relation = "ahead" | "behind" | "identical" | "diverged" | "missing";

export class NotFastForward extends SyncError {
	constructor() {
		super("branchMoved");
	}
}

export { RemoteError };

export interface Remote {
	readonly kind: "github" | "gitea" | "gitlab" | "bitbucket";
	readonly label: string;

	getRepo(): Promise<{ private: boolean; default_branch: string; html_url: string; size: number } | null>;

	/** Head commit of a branch, or null if it (or the whole repo) is empty. */
	getRef(branch: string): Promise<string | null>;
	createRef(ref: string, sha: string): Promise<void>;
	getCommitTree(sha: string): Promise<string>;
	/** Full file list of a tree. */
	listTree(treeSha: string): Promise<TreeEntry[]>;
	/**
	 * Blob content by sha. `hint` (optional) says where the blob lives (repository path at commit
	 * `ref`); hosts whose blob endpoint has a size cap (Gitea) use it to fetch large files another way,
	 * and throw a clear error without it rather than return empty bytes.
	 */
	getBlob(sha: string, hint?: BlobHint): Promise<ArrayBuffer>;
	/** First commit in an empty repository. */
	putFile(path: string, message: string, base64: string, branch: string): Promise<void>;
	/** Atomic multi-file commit on top of `parent`. Throws NotFastForward if the host refuses. */
	commit(req: CommitRequest): Promise<CommitResult>;
	compare(base: string, head: string): Promise<Relation>;
	/** The newest `count` (at most 100) commits `head` contains, itself first, see `PastCommit`. */
	history(head: string, count: number): Promise<PastCommit[]>;
	/** The versions of `paths` in an older tree. Paths it doesn't have are left out. */
	versionsAt(tree: string, paths: ReadonlySet<string>): Promise<Map<string, string>>;

	getFileAt(path: string, ref: string): Promise<ArrayBuffer | null>;
	/** Raw HTTP access for host-specific extras (e.g. Git LFS). */
	request(method: string, path: string, body?: unknown, opts?: { accept?: string; okStatuses?: number[] }): Promise<{ status: number; json: unknown; arrayBuffer: ArrayBuffer; headers: Record<string, string> }>;
	/** HTTPS clone URL base of the repo (used by Git LFS). */
	gitUrl(): string;
	authHeader(): string;
}
