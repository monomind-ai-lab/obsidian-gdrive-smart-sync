// The parts of GitHub's REST API that a sync uses, in memory, answering fetch requests.

import { gitBlobSha } from '@/git/engine/util.ts';

type Files = Map<string, string>;
type Commit = { tree: string; parents: Array<string>; message: string; author?: unknown };
type TreeItem = { path: string; mode: string; sha?: string | null; content?: string };

type Body = Partial<{
	base_tree: string;
	branch: string;
	content: string;
	ref: string;
	sha: string;
	tree: Array<TreeItem>;
}>;

const json = (body: unknown, status = 200) => Response.json(body, { status });
const missing = () => json({ message: 'Not Found' }, 404);

export default class GitHubServer {
	readonly blobs = new Map<string, Uint8Array<ArrayBuffer>>();
	readonly trees = new Map<string, Files>();
	readonly commits = new Map<string, Commit>();
	readonly branches = new Map<string, string>();
	readonly requests: Array<{ method: string; url: string; authorization: string }> = [];
	isPrivate = true;
	/** Answers instead of the server, for faults. */
	fault?: (method: string, path: string) => Response | undefined;
	private count = 0;

	constructor(
		readonly repository = 'me/notes',
		readonly api = 'https://api.github.com',
	) {}

	private readonly id = () => String(++this.count).padStart(40, 'c');

	private readonly addBlob = async (data: Uint8Array<ArrayBuffer>) => {
		const sha = await gitBlobSha(data.buffer);
		this.blobs.set(sha, data);
		return sha;
	};

	private readonly addTree = (files: Files) => {
		const sha = this.id();
		this.trees.set(sha, files);
		return sha;
	};

	private readonly headFiles = (branch: string) => {
		const commit = this.commits.get(this.branches.get(branch) ?? '');
		return new Map(commit && this.trees.get(commit.tree));
	};

	/** Text of every file at the head of a branch, by path. */
	readonly files = (branch = 'main') =>
		Object.fromEntries(
			[...this.headFiles(branch)]
				.map(([path, sha]) => [path, new TextDecoder().decode(this.blobs.get(sha))])
				.toSorted(([a], [b]) => (a < b ? -1 : 1)),
		) as Record<string, string>;

	/** Commits files as someone would on the website; undefined deletes one. */
	readonly push = async (changes: Record<string, string | undefined>, branch = 'main') => {
		const files = this.headFiles(branch);
		for (const [path, text] of Object.entries(changes))
			if (text === undefined) files.delete(path);
			else files.set(path, await this.addBlob(new TextEncoder().encode(text)));
		const parent = this.branches.get(branch);
		const sha = this.id();
		this.commits.set(sha, {
			message: 'On the website',
			parents: parent ? [parent] : [],
			tree: this.addTree(files),
		});
		this.branches.set(branch, sha);
	};

	private readonly contains = (head: string, base: string): boolean =>
		head === base ||
		Boolean(this.commits.get(head)?.parents.some((parent) => this.contains(parent, base)));

	readonly handle = async (url: string, init: RequestInit): Promise<Response> => {
		const { pathname } = new URL(url);
		const method = init.method ?? 'GET';
		const headers = new Headers(init.headers);
		this.requests.push({ authorization: headers.get('authorization') ?? '', method, url });
		const root = `${new URL(this.api).pathname.replace(/\/$/u, '')}/repos/${this.repository}`;
		if (!url.startsWith(this.api) || !pathname.startsWith(root)) return missing();
		const path = decodeURIComponent(pathname.slice(root.length));
		const fault = this.fault?.(method, path);
		if (fault) return fault;
		const body = (init.body ? JSON.parse(init.body as string) : {}) as Body;
		return method === 'GET' ? this.read(path, new URL(url)) : this.write(method, path, body);
	};

	private readonly read = (path: string, url: URL): Response => {
		if (path === '')
			return json({ default_branch: 'main', private: this.isPrivate, size: this.blobs.size });
		if (path === '/commits') {
			const shas = [url.searchParams.get('sha') ?? ''];
			for (const sha of shas) shas.push(...(this.commits.get(sha)?.parents ?? []));
			return json(
				shas.map((sha) => {
					const { message, parents, tree } = this.commits.get(sha) ?? {};
					return {
						commit: { message, tree: { sha: tree } },
						parents: parents?.map((parent) => ({ sha: parent })),
						sha,
					};
				}),
			);
		}
		const { id = '', kind } =
			/^\/(?<kind>git\/ref\/heads|git\/commits|git\/trees|git\/blobs|compare|contents)\/(?<id>.+)$/u.exec(
				path,
			)?.groups ?? {};
		if (kind === 'git/ref/heads') {
			const sha = this.branches.get(id);
			return sha ? json({ object: { sha } }) : missing();
		}
		if (kind === 'git/commits') {
			const commit = this.commits.get(id);
			return commit ? json({ tree: { sha: commit.tree } }) : missing();
		}
		if (kind === 'git/trees') {
			const tree = [...(this.trees.get(id) ?? [])].map(([name, sha]) => ({
				mode: '100644',
				path: name,
				sha,
				size: this.blobs.get(sha)?.byteLength,
				type: 'blob',
			}));
			return json({ tree, truncated: false });
		}
		if (kind === 'git/blobs') {
			const data = this.blobs.get(id);
			return data ? new Response(data) : missing();
		}
		if (kind === 'compare') {
			const [base, head] = id.split('...');
			if (!this.commits.has(base)) return missing();
			if (base === head) return json({ status: 'identical' });
			if (this.contains(head, base)) return json({ status: 'ahead' });
			return json({ status: this.contains(base, head) ? 'behind' : 'diverged' });
		}
		const ref = url.searchParams.get('ref') ?? '';
		const sha = this.trees.get(this.commits.get(ref)?.tree ?? '')?.get(id);
		return sha ? json({ sha, type: 'file' }) : missing();
	};

	private readonly write = async (
		method: string,
		path: string,
		body: Body,
	): Promise<Response> => {
		if (path === '/git/blobs') {
			const { content = '' } = body;
			const data = Uint8Array.from(atob(content), (char) => char.codePointAt(0) ?? 0);
			return json({ sha: await this.addBlob(data) }, 201);
		}
		if (path === '/git/trees') {
			const { base_tree: base = '', tree = [] } = body;
			const files = new Map(this.trees.get(base));
			for (const { content, path: name, sha } of tree)
				if (content !== undefined)
					files.set(name, await this.addBlob(new TextEncoder().encode(content)));
				else if (sha) files.set(name, sha);
				else files.delete(name);
			return json({ sha: this.addTree(files) }, 201);
		}
		if (path === '/git/commits') {
			const sha = this.id();
			this.commits.set(sha, body as unknown as Commit);
			return json({ sha }, 201);
		}
		if (path.startsWith('/contents/')) {
			const { branch, content = '' } = body;
			await this.push({ [path.slice('/contents/'.length)]: atob(content) }, branch);
			return json({}, 201);
		}
		const { ref, sha = '' } = body;
		if (method === 'POST' && ref) {
			this.branches.set(ref.replace('refs/heads/', ''), sha);
			return json({}, 201);
		}
		const branch = path.replace('/git/refs/heads/', '');
		if (!this.contains(sha, this.branches.get(branch) ?? ''))
			return json({ message: 'Update is not a fast forward' }, 422);
		this.branches.set(branch, sha);
		return json({});
	};
}
