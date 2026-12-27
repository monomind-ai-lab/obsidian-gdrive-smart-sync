// Gitea / Forgejo (including Codeberg) via API v1. Commits use the ChangeFiles endpoint
// (POST /repos/{owner}/{repo}/contents), which writes many files in one atomic commit.

import type { PastCommit } from "./history.ts";
import { b64decode, b64encode, compareByWalking, header, httpRequest, lengthMatches, obsidianTransport } from "./http.ts";
import type { HttpResponse, Transport } from "./http.ts";
import { NotFastForward } from "./remote.ts";
import { SyncError } from "./errors.ts";
import type { BlobHint, CommitRequest, CommitResult, Relation, Remote, TreeEntry } from "./remote.ts";
import { gitBlobSha } from "./util.ts";

export interface HostConfig {
	token: string;
	apiBase: string;
	owner: string;
	repo: string;
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

// Shapes of the Gitea API responses this client reads (only the fields used).
interface GtUser { login?: string; username?: string }
interface GtRepo { private?: boolean; default_branch?: string; html_url: string; size?: number; name: string; updated_at: string; owner?: GtUser }
interface GtBranch { name?: string; commit?: { id?: string } }
interface GtCommit { sha: string; commit?: { tree?: { sha: string }; message?: string; author?: { name?: string; date?: string } }; tree?: { sha: string }; created?: string; parents?: { sha: string }[]; files?: { filename: string; status: string; previous_filename?: string }[] }
interface GtTree { tree?: TreeEntry[]; truncated?: boolean }
interface GtBlob { content?: string | null; size?: number }
interface GtTag { name: string; id?: string; commit?: { sha: string } }
interface GtChangeFiles { commit?: { sha: string; parents?: { sha: string }[] }; sha?: string; parents?: { sha: string }[] }
// Keep each ChangeFiles request comfortably under typical proxy body limits.
const BATCH_BYTES = 8 * 1024 * 1024;

export class Gitea implements Remote {
	readonly kind = "gitea" as const;
	readonly label = "Gitea";
	private cfg: () => HostConfig;
	private transport: Transport;

	constructor(cfg: () => HostConfig, transport: Transport = obsidianTransport) {
		this.cfg = cfg;
		this.transport = transport;
	}

	private get base() {
		return this.cfg().apiBase.replace(/\/+$/, "");
	}
	private get repoPath() {
		const c = this.cfg();
		return `/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
	}

	gitUrl(): string {
		const c = this.cfg();
		return `${this.base.replace(/\/api\/v1$/i, "")}/${c.owner}/${c.repo}.git`;
	}
	authHeader(): string {
		return `Basic ${btoa(`oauth2:${this.cfg().token}`)}`;
	}

	async request(method: string, path: string, body?: unknown, opts: { accept?: string; okStatuses?: number[] } = {}): Promise<HttpResponse> {
		const c = this.cfg();
		if (!c.token) throw new SyncError("noToken", { host: this.label });
		return httpRequest(
			this.transport,
			{
				url: this.base + path,
				method,
				headers: { Authorization: `token ${c.token}`, Accept: opts.accept ?? "application/json" },
				body: body !== undefined ? JSON.stringify(body) : undefined,
				contentType: body !== undefined ? "application/json" : undefined,
			},
			{ okStatuses: opts.okStatuses, hostLabel: this.label },
		);
	}
	private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
		return (await this.request(method, path, body)).json as T;
	}

	async getRepo() {
		const res = await this.request("GET", this.repoPath, undefined, { okStatuses: [404] });
		if (res.status === 404) return null;
		const r = res.json as GtRepo;
		return { private: !!r.private, default_branch: r.default_branch || "main", html_url: r.html_url, size: r.size ?? 0 };
	}

	async getRef(branch: string): Promise<string | null> {
		const res = await this.request("GET", `${this.repoPath}/branches/${encPath(branch)}?_=${Date.now()}`, undefined, { okStatuses: [404, 409] });
		return res.status < 300 ? ((res.json as GtBranch).commit?.id ?? null) : null;
	}
	async createRef(ref: string, sha: string): Promise<void> {
		if (ref.startsWith("refs/tags/")) await this.json<unknown>("POST", `${this.repoPath}/tags`, { tag_name: ref.slice(10), target: sha });
		else await this.json<unknown>("POST", `${this.repoPath}/branches`, { new_branch_name: ref.replace(/^refs\/heads\//, ""), old_ref_name: sha });
	}
	async getCommitTree(sha: string): Promise<string> {
		const c = await this.json<GtCommit>("GET", `${this.repoPath}/git/commits/${sha}?stat=false&files=false`);
		const tree = c.commit?.tree?.sha ?? c.tree?.sha;
		if (!tree) throw new SyncError("commitNoTree", { sha });
		return tree;
	}
	async listTree(treeSha: string): Promise<TreeEntry[]> {
		const out: TreeEntry[] = [];
		for (let page = 1; page < 1000; page++) {
			const t = await this.json<GtTree>("GET", `${this.repoPath}/git/trees/${treeSha}?recursive=true&per_page=1000&page=${page}`);
			for (const e of t.tree ?? []) out.push({ path: e.path, mode: e.mode, type: e.type, sha: e.sha, size: e.size });
			if (!t.truncated || !(t.tree ?? []).length) return out;
		}
		// Stopping here would return a partial listing, and the missing files would look deleted.
		throw new SyncError("repoTooLarge", { host: this.label });
	}
	/**
	 * Blob content. Above the server's blob size limit (DEFAULT_MAX_BLOB_SIZE, 10 MiB by default)
	 * /git/blobs returns no content; then the file is read through /raw/{path} when the caller says
	 * where the blob lives, and checked against `sha`. Never returns empty bytes for a non-empty blob.
	 */
	async getBlob(sha: string, hint?: BlobHint): Promise<ArrayBuffer> {
		const b = await this.json<GtBlob>("GET", `${this.repoPath}/git/blobs/${sha}`);
		const size = typeof b.size === "number" ? b.size : null;
		if (typeof b.content === "string" && (b.content !== "" || !size)) {
			const data = b64decode(b.content);
			if (size === null || data.byteLength === size) return data;
		}
		if (!hint) throw new SyncError("blobTooLarge", { host: this.label });
		const data = await this.getFileAt(hint.path, hint.ref);
		if (!data || (await gitBlobSha(data)) !== sha) throw new SyncError("blobTooLargeMismatch", { host: this.label });
		return data;
	}
	async putFile(path: string, message: string, base64: string, branch: string): Promise<void> {
		await this.json<unknown>("POST", `${this.repoPath}/contents/${encPath(path)}`, { content: base64, message, branch, new_branch: branch });
	}

	/**
	 * ChangeFiles needs to know which files already exist (update vs create) and their blob shas
	 * (optimistic locking). Large changes are split into several commits.
	 */
	async commit(req: CommitRequest): Promise<CommitResult> {
		const head = await this.getRef(req.branch);
		if (head !== req.parent) throw new NotFastForward();
		const existing = req.existing ?? new Map((await this.listTree(req.parentTree)).filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));

		type Op = { operation: "create" | "update" | "delete"; path: string; content?: string; sha?: string };
		let parent = req.parent;
		let fastForward = true;
		let part = 0;
		const send = async (files: Op[], last: boolean) => {
			if (!files.length) return;
			part++;
			const [subject, ...rest] = req.message.split("\n");
			const message = part > 1 || !last ? `${subject} (part ${part})\n${rest.join("\n")}` : req.message;
			const author = req.author ? { author: { name: req.author.name, email: req.author.email } } : {};
			const res = await this.request("POST", `${this.repoPath}/contents`, { branch: req.branch, message, files, ...author }, { okStatuses: [409, 422] });
			if (res.status === 409) throw new NotFastForward();
			if (res.status === 422) {
				const m = String((res.json as { message?: string } | null)?.message ?? "");
				// sha mismatch = someone changed the file meanwhile; other 422s are real errors.
				if (/sha|does not match|already exists|not exist/i.test(m)) throw new NotFastForward();
				throw new SyncError("commitRefused", { host: this.label, detail: m || "HTTP 422" });
			}
			const body = res.json as GtChangeFiles;
			const c = body.commit ?? { sha: body.sha ?? "", parents: body.parents };
			const parents = (c.parents ?? []).map((x) => x.sha);
			if (parents.length && parents[0] !== parent) fastForward = false;
			if (!c.sha) throw new SyncError("commitNotCreated", { host: this.label });
			parent = c.sha;
		};

		// Send each batch as soon as it is full, so memory stays bounded on phones.
		let batch: Op[] = [];
		let bytes = 0;
		let done = 0;
		for (const u of req.upserts) {
			const data = await u.load();
			if (bytes + data.byteLength > BATCH_BYTES && batch.length) {
				await send(batch, false);
				batch = [];
				bytes = 0;
			}
			const prev = existing.get(u.path);
			batch.push(prev ? { operation: "update", path: u.path, content: b64encode(data), sha: prev } : { operation: "create", path: u.path, content: b64encode(data) });
			bytes += data.byteLength;
			req.progress?.(++done, req.upserts.length);
		}
		for (const p of req.deletes) {
			const prev = existing.get(p);
			if (prev) batch.push({ operation: "delete", path: p, sha: prev });
		}
		await send(batch, true);
		return { sha: parent, fastForward };
	}

	async compare(base: string, head: string): Promise<Relation> {
		const exists = await this.request("GET", `${this.repoPath}/git/commits/${base}?stat=false&files=false`, undefined, { okStatuses: [404, 422] });
		if (exists.status >= 300) return "missing";
		// Gitea may return fewer than `limit` items per page (MAX_RESPONSE_ITEMS), so rely on X-HasMore
		// when the server sends it and otherwise on an empty page.
		return compareByWalking((sha, page) => this.commitPage(sha, page), base, head);
	}

	/** One page of the commits `head` contains, newest first. */
	private async commitPage(head: string, page: number): Promise<{ shas: string[]; more?: boolean; commits: GtCommit[] }> {
		const res = await this.request("GET", `${this.repoPath}/commits?sha=${head}&limit=50&page=${page}&stat=false&files=false&verification=false`);
		const hasMore = header(res, "x-hasmore");
		const commits = (res.json as GtCommit[] | null) ?? [];
		return { shas: commits.map((c) => c.sha), more: hasMore === undefined ? undefined : hasMore === "true", commits };
	}

	async history(head: string, count: number): Promise<PastCommit[]> {
		const out: PastCommit[] = [];
		for (let page = 1; out.length < count; page++) {
			const { commits, more } = await this.commitPage(head, page);
			for (const c of commits) out.push({ sha: c.sha, tree: c.commit?.tree?.sha ?? c.sha, message: c.commit?.message ?? "", parent: c.parents?.[0]?.sha });
			if (!commits.length || more === false) break;
		}
		return out.slice(0, count);
	}

	async versionsAt(tree: string, paths: ReadonlySet<string>): Promise<Map<string, string>> {
		return new Map((await this.listTree(tree)).filter((e) => e.type === "blob" && paths.has(e.path)).map((e) => [e.path, e.sha]));
	}

	async getFileAt(path: string, ref: string): Promise<ArrayBuffer | null> {
		const res = await this.request("GET", `${this.repoPath}/raw/${encPath(path)}?ref=${encodeURIComponent(ref)}`, undefined, { accept: "*/*", okStatuses: [404] });
		if (res.status === 404) return null;
		// An older version shown or restored must be complete (a proxy may cut a body short).
		if (!lengthMatches(res)) throw new SyncError("incompleteDownload", { path, host: this.label, bytes: res.arrayBuffer.byteLength });
		return res.arrayBuffer;
	}
}
