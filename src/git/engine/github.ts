// Minimal GitHub REST client built on Obsidian's requestUrl, which works on desktop and
// mobile and is not subject to CORS. No git binary, no isomorphic-git.

import { arrayBufferToBase64, requestUrl } from "obsidian";
import type { RequestUrlResponse } from "obsidian";
import { webBase } from "./auth.ts";
import { NotFastForward, RemoteError } from "./remote.ts";
import { codedRemoteError, SyncError } from "./errors.ts";
import type { CommitRequest, CommitResult, Relation, Remote, TreeEntry } from "./remote.ts";
import { gitBlobSha, pool, sleep } from "./util.ts";

export interface GitHubConfig {
	token: string;
	apiBase: string;
	owner: string;
	repo: string;
	/** Called once after a 401 with the token that failed (e.g. to refresh a sign-in token); true = retry. */
	onUnauthorized?: (failedToken: string) => Promise<boolean>;
}

export interface NewTreeEntry {
	path: string;
	mode: string;
	type: "blob";
	sha?: string | null;
	content?: string;
}

export class GitHubError extends RemoteError {}

/**
 * Parses GitHub's `github-authentication-token-expiration` header ("2026-11-01 12:00:00 -0700" or
 * "... UTC"). Done by hand because Safari/iOS's Date.parse rejects that format.
 */
export function parseTokenExpiry(v: string | undefined): number | null {
	const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)\s*(?:(UTC|Z)|([+-])(\d\d):?(\d\d))?/i.exec((v ?? "").trim());
	if (!m) return null;
	const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
	const offset = m[8] ? (m[8] === "-" ? -1 : 1) * (+m[9] * 60 + +m[10]) * 60_000 : 0;
	return utc - offset;
}

// Text up to this size is sent inline in tree requests (saves one API call per file).
const INLINE_MAX = 400 * 1024;
const TREE_CHUNK_BYTES = 3 * 1024 * 1024;
const TREE_CHUNK_ENTRIES = 400;
const UPLOAD_BATCH = 8;

function header(res: RequestUrlResponse, name: string): string | undefined {
	const h = res.headers ?? {};
	const key = Object.keys(h).find((k) => k.toLowerCase() === name);
	return key ? h[key] : undefined;
}

// Shapes of the GitHub REST responses this client reads (only the fields used).
interface GhRepo { private: boolean; default_branch: string; html_url: string; size: number }
interface GhRef { object: { sha: string } }
interface GhSha { sha: string }
interface GhCommit { tree: { sha: string } }
interface GhTree { tree: TreeEntry[]; truncated: boolean }

function safeJson(res: RequestUrlResponse): { message?: string } | null {
	try {
		return res.json as { message?: string };
	} catch {
		return null;
	}
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export class GitHub implements Remote {
	readonly kind = "github" as const;
	readonly label = "GitHub";
	private cfg: () => GitHubConfig;
	private expiry: { token: string; at: number | null } | null = null;
	/** Waits between retries; replaceable in tests so they don't really sleep. */
	delay: (ms: number) => Promise<void> = sleep;
	constructor(cfg: () => GitHubConfig) {
		this.cfg = cfg;
	}

	tokenExpiresAt(): number | null {
		const e = this.expiry;
		return e && e.token === this.cfg().token ? e.at : null;
	}

	gitUrl(): string {
		const c = this.cfg();
		return `${webBase(c.apiBase)}/${c.owner}/${c.repo}.git`;
	}

	authHeader(): string {
		return `Basic ${btoa(`x-access-token:${this.cfg().token}`)}`;
	}

	/**
	 * One atomic commit: blobs → chained trees (bounded memory, bounded request size) → commit →
	 * fast-forward-only ref update.
	 */
	async commit(req: CommitRequest): Promise<CommitResult> {
		let tree = req.parentTree;
		let chunk: NewTreeEntry[] = [];
		let chunkBytes = 0;
		const blobShas = new Map<string, string>();
		const flush = async () => {
			if (!chunk.length) return;
			tree = await this.createTree(tree, chunk);
			chunk = [];
			chunkBytes = 0;
		};
		const ups = req.upserts;
		for (let i = 0; i < ups.length; i += UPLOAD_BATCH) {
			req.progress?.(Math.min(i + UPLOAD_BATCH, ups.length), ups.length);
			// Low concurrency for writes: GitHub's secondary rate limit punishes parallel content creation.
			await pool(ups.slice(i, i + UPLOAD_BATCH), 2, async (u) => {
				if (u.sha) {
					chunk.push({ path: u.path, mode: u.mode, type: "blob", sha: u.sha });
					chunkBytes += 100;
					return;
				}
				const data = await u.load();
				const text = data.byteLength <= INLINE_MAX ? (u.text?.(data) ?? null) : null;
				if (text !== null) {
					chunk.push({ path: u.path, mode: u.mode, type: "blob", content: text });
					chunkBytes += data.byteLength;
				} else {
					const sha = await this.createBlob(arrayBufferToBase64(data));
					blobShas.set(u.path, sha);
					chunk.push({ path: u.path, mode: u.mode, type: "blob", sha });
					chunkBytes += 100;
				}
			});
			if (chunkBytes >= TREE_CHUNK_BYTES || chunk.length >= TREE_CHUNK_ENTRIES) await flush();
		}
		for (const p of req.deletes) {
			chunk.push({ path: p, mode: "100644", type: "blob", sha: null });
			if (chunk.length >= TREE_CHUNK_ENTRIES) await flush();
		}
		await flush();
		const sha = await this.createCommit(req.message, tree, [req.parent], req.author);
		// The PATCH below only refuses non-fast-forwards. If the branch was force-pushed back to an older
		// commit while we were uploading (a rollback), our commit would still fast-forward from there and
		// silently undo it. Only move the branch from exactly the commit we built on.
		if ((await this.getRef(req.branch)) !== req.parent) throw new NotFastForward();
		if (!(await this.updateRef(req.branch, sha))) throw new NotFastForward();
		return { sha, fastForward: true, blobShas };
	}

	private get repoPath(): string {
		const c = this.cfg();
		return `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
	}

	async request(
		method: string,
		path: string,
		body?: unknown,
		opts: { accept?: string; okStatuses?: number[] } = {},
	): Promise<RequestUrlResponse> {
		let c = this.cfg();
		if (!c.token) throw codedRemoteError((m, st, i) => new GitHubError(m, st, i), "noToken", 401, "GitHub");
		const url = (c.apiBase || "https://api.github.com").replace(/\/+$/, "") + path;
		let lastErr: unknown;
		let reauthed = false;
		let secondaryWaited = false;
		// Blobs, trees and commits are content-addressed and moving a branch to the same commit changes
		// nothing, so those are safe to repeat. Other writes (a new branch, the first file, a repository,
		// a pull request) may have been applied when the answer was lost: repeating them fails and reads
		// as "the branch moved", so they aren't repeated after a server or network error.
		const once = !/^(GET|HEAD)$/i.test(method) && !(/^POST$/i.test(method) && /\/git\/(blobs|trees|commits)$/.test(path)) && !(/^PATCH$/i.test(method) && /\/git\/refs\//.test(path));

		for (let attempt = 0; attempt < 4; attempt++) {
			let res: RequestUrlResponse;
			try {
				res = await requestUrl({
					url,
					method,
					headers: {
						Authorization: `Bearer ${c.token}`,
						Accept: opts.accept ?? "application/vnd.github+json",
						"X-GitHub-Api-Version": "2022-11-28",
						// GitHub marks responses cacheable for 60s and Obsidian's HTTP layer honours that.
						// A stale branch head would look like remote deletions, so always revalidate.
						"Cache-Control": "no-cache",
						Pragma: "no-cache",
					},
					contentType: body !== undefined ? "application/json" : undefined,
					body: body !== undefined ? JSON.stringify(body) : undefined,
					throw: false,
				});
			} catch (e) {
				// Network failure (offline, DNS, TLS). Retry with backoff.
				lastErr = e;
				if (once) break;
				// No point waiting after the last attempt: report the failure right away.
				if (attempt < 3) await this.delay(1000 * 2 ** attempt);
				continue;
			}

			if (res.status < 300 || opts.okStatuses?.includes(res.status)) {
				if (res.status < 300) {
					// Not every endpoint sends the header: keep what we learned for this token.
					const at = parseTokenExpiry(header(res, "github-authentication-token-expiration"));
					if (at !== null || this.expiry?.token !== c.token) this.expiry = { token: c.token, at };
				}
				return res;
			}

			const data = safeJson(res);
			const msg = data?.message ?? `HTTP ${res.status}`;

			if (res.status === 403 || res.status === 429) {
				const retryAfter = Number(header(res, "retry-after"));
				const remaining = header(res, "x-ratelimit-remaining");
				const reset = Number(header(res, "x-ratelimit-reset"));
				let waitMs = 0;
				if (retryAfter) waitMs = retryAfter * 1000;
				else if (remaining === "0" && reset) waitMs = reset * 1000 - Date.now() + 1000;
				if (waitMs > 0 && waitMs <= 60_000 && attempt < 3) {
					await this.delay(waitMs);
					continue;
				}
				if (waitMs > 0) {
					throw codedRemoteError((m, st, i) => new GitHubError(m, st, i), "rateLimitMin", res.status, "GitHub", { min: Math.ceil(waitMs / 60000) });
				}
				// Secondary rate limits often come without Retry-After; GitHub asks clients to wait at
				// least a minute. Do that once, then give up with a readable message.
				if (/secondary rate limit/i.test(msg)) {
					if (!secondaryWaited && attempt < 3) {
						secondaryWaited = true;
						await this.delay(60_000);
						continue;
					}
					throw codedRemoteError((m, st, i) => new GitHubError(m, st, i), "secondaryRateLimit", res.status, "GitHub");
				}
			}
			if (res.status >= 500 && attempt < 3) {
				lastErr = new GitHubError(msg, res.status, { host: "GitHub" });
				if (once) break;
				await this.delay(1000 * 2 ** attempt);
				continue;
			}
			if (res.status === 401) {
				if (!reauthed && c.onUnauthorized && (await c.onUnauthorized(c.token))) {
					reauthed = true;
					c = this.cfg();
					attempt--;
					continue;
				}
				throw codedRemoteError((m, st, i) => new GitHubError(m, st, i), "badToken", 401, "GitHub");
			}
			throw new GitHubError(`${msg} (${method} ${path.split("?")[0]})`, res.status, { host: "GitHub" });
		}
		if (lastErr instanceof RemoteError) throw lastErr;
		if (lastErr instanceof Error) throw new GitHubError(lastErr.message, 0, { host: "GitHub" });
		throw codedRemoteError((m, st, i) => new GitHubError(m, st, i), "network", 0, "GitHub");
	}

	private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
		return (await this.request(method, path, body)).json as T;
	}

	// ---- account / repo ----

	async getRepo(): Promise<{ private: boolean; default_branch: string; html_url: string; size: number } | null> {
		const res = await this.request("GET", this.repoPath, undefined, { okStatuses: [404] });
		return res.status === 404 ? null : (res.json as GhRepo);
	}

	// ---- refs / commits / trees / blobs ----

	/** Head commit sha of a branch, or null if the branch (or the whole repo) is empty/missing. */
	async getRef(branch: string): Promise<string | null> {
		const res = await this.request("GET", `${this.repoPath}/git/ref/heads/${encPath(branch)}?_=${Date.now()}`, undefined, {
			okStatuses: [404, 409],
		});
		if (res.status === 404 || res.status === 409) return null;
		return (res.json as GhRef).object.sha;
	}

	async createRef(ref: string, sha: string): Promise<void> {
		await this.json<unknown>("POST", `${this.repoPath}/git/refs`, { ref, sha });
	}

	/** Fast-forward only. Returns false if someone else pushed first. */
	async updateRef(branch: string, sha: string): Promise<boolean> {
		const res = await this.request(
			"PATCH",
			`${this.repoPath}/git/refs/heads/${encPath(branch)}`,
			{ sha, force: false },
			{ okStatuses: [409, 422] },
		);
		if (res.status < 300) return true;
		// Only a non-fast-forward means "another device pushed first"; anything else (e.g. a protected
		// branch) is a real error the user must see, not something to retry.
		const msg = String(safeJson(res)?.message ?? "");
		if (/fast[- ]forward/i.test(msg) || res.status === 409) return false;
		throw new GitHubError(`Could not update branch ${branch}: ${msg || `HTTP ${res.status}`}`, res.status, { host: "GitHub" });
	}

	/**
	 * How `head` relates to `base`: "ahead" (head contains base), "behind" (head is older),
	 * "identical", "diverged" (history rewritten), or "missing" (base commit no longer exists).
	 */
	async compare(base: string, head: string): Promise<Relation> {
		const res = await this.request("GET", `${this.repoPath}/compare/${base}...${head}?per_page=1`, undefined, {
			okStatuses: [404],
		});
		return res.status === 404 ? "missing" : (res.json as { status: Relation }).status;
	}

	async getCommitTree(sha: string): Promise<string> {
		return (await this.json<GhCommit>("GET", `${this.repoPath}/git/commits/${sha}`)).tree.sha;
	}

	async getTree(sha: string, recursive: boolean): Promise<{ tree: TreeEntry[]; truncated: boolean }> {
		return this.json<GhTree>("GET", `${this.repoPath}/git/trees/${sha}${recursive ? "?recursive=1" : ""}`);
	}

	/** Full file list of a tree, walking sub-trees if GitHub truncated the recursive listing. */
	async listTree(sha: string): Promise<TreeEntry[]> {
		const res = await this.getTree(sha, true);
		if (!res.truncated) return res.tree;
		const out: TreeEntry[] = [];
		const walk = async (treeSha: string, prefix: string) => {
			const t = await this.getTree(treeSha, false);
			// A folder too large to list in full: a partial list would make the missing files look
			// deleted in the repository, so stop instead.
			if (t.truncated) throw new SyncError("repoTooLarge", { host: "GitHub" });
			for (const e of t.tree) {
				const p = prefix ? `${prefix}/${e.path}` : e.path;
				if (e.type === "tree") await walk(e.sha, p);
				else out.push({ ...e, path: p });
			}
		};
		await walk(sha, "");
		return out;
	}

	async getBlob(sha: string): Promise<ArrayBuffer> {
		const res = await this.request("GET", `${this.repoPath}/git/blobs/${sha}`, undefined, {
			accept: "application/vnd.github.raw+json",
		});
		return res.arrayBuffer;
	}

	async createBlob(base64: string): Promise<string> {
		return (await this.json<GhSha>("POST", `${this.repoPath}/git/blobs`, { content: base64, encoding: "base64" })).sha;
	}

	async createTree(baseTree: string | null, tree: NewTreeEntry[]): Promise<string> {
		const body: Record<string, unknown> = { tree };
		if (baseTree) body.base_tree = baseTree;
		return (await this.json<GhSha>("POST", `${this.repoPath}/git/trees`, body)).sha;
	}

	async createCommit(message: string, tree: string, parents: string[], author?: { name: string; email: string }): Promise<string> {
		const body: Record<string, unknown> = { message, tree, parents };
		if (author) body.author = { name: author.name, email: author.email, date: new Date().toISOString() };
		return (await this.json<GhSha>("POST", `${this.repoPath}/git/commits`, body)).sha;
	}

	/** Creates the first commit in an empty repo (the Git Data API refuses to work on empty repos). */
	async putFile(path: string, message: string, base64: string, branch: string): Promise<void> {
		await this.json<unknown>("PUT", `${this.repoPath}/contents/${encPath(path)}`, { message, content: base64, branch });
	}

	/** File content at a commit, or null if it did not exist there. */
	/**
	 * A file's bytes at `ref`. The contents endpoint is only asked for the blob sha: its raw (and
	 * base64) content is transcoded when GitHub takes binary data for UTF-16 text (seen with encrypted
	 * files: 60 bytes came back as 90), while the blob endpoint returns the stored bytes exactly.
	 */
	async getFileAt(path: string, ref: string): Promise<ArrayBuffer | null> {
		const res = await this.request("GET", `${this.repoPath}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`, undefined, {
			accept: "application/vnd.github.object+json",
			okStatuses: [404],
		});
		if (res.status === 404) return null;
		const e = res.json as { type?: string; sha?: string } | null;
		if (!e || e.type !== "file" || !e.sha) return null;
		const data = await this.getBlob(e.sha);
		// An older version shown or restored must be the stored bytes exactly.
		if ((await gitBlobSha(data)) !== e.sha.toLowerCase()) throw new SyncError("incompleteDownload", { path, host: "GitHub", bytes: data.byteLength });
		return data;
	}
}
