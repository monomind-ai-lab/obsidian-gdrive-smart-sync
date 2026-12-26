import { test } from "bun:test";
import assert from "node:assert/strict";
import { withFetch } from "./request-url.ts";
import { Bitbucket } from "@/git/engine/bitbucket.ts";
import { GitHub } from "@/git/engine/github.ts";
import { GitLab } from "@/git/engine/gitlab.ts";
import { Gitea } from "@/git/engine/gitea.ts";
import type { CommitRequest, Remote } from "@/git/engine/remote.ts";
import { FakeRepo, bitbucketTransport, giteaTransport, gitlabTransport } from "./fakehosts.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const SHA = "0123456789abcdef0123456789abcdef01234567";
const PATH = "Notes/My file #1 ü.md";
const PATH_ENC = "Notes/My%20file%20%231%20%C3%BC.md";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const gh = (apiBase = "https://api.github.com") => new GitHub(() => ({ token: "t", apiBase, owner: "o", repo: "r" }));

const cfg = (apiBase: string, owner = "me", repo = "vault") => () => ({ token: "t", apiBase, owner, repo });
const gitea = (repo: FakeRepo, apiBase = "https://gitea.test/api/v1") => new Gitea(cfg(apiBase), giteaTransport(repo));
const gitlab = (repo: FakeRepo, apiBase = "https://gitlab.test/api/v4") => new GitLab(cfg(apiBase), gitlabTransport(repo));
const bitbucket = (repo: FakeRepo) => new Bitbucket(cfg("https://bb.test/2.0"), null, bitbucketTransport(repo).transport);

async function repoWithBranches(n: number): Promise<FakeRepo> {
	const repo = new FakeRepo();
	const head = await repo.apply("main", "init", [{ op: "create", path: "a.md", content: b64("a") }]);
	for (let i = 0; i < n; i++) repo.branches.set(`b${i}`, head);
	return repo;
}

// ---- listBranches ----



// ---- webUrl ----





// ---- createPullRequest ----



// ---- commit author ----

async function commitWith(remote: Remote, repo: FakeRepo, author?: { name: string; email: string }) {
	const parent = repo.head()!;
	const parentTree = await remote.getCommitTree(parent);
	const req: CommitRequest = { branch: "main", parent, parentTree, message: "m", upserts: [{ path: "n.md", mode: "100644", load: async () => enc(String(Math.random())) }], deletes: [] };
	if (author) req.author = author;
	await remote.commit(req);
}

test("commit author: Gitea, GitLab and Bitbucket send it only when set", async () => {
	const who = { name: "Fadi Q", email: "f@example.com" };
	const cases: [string, (r: FakeRepo) => Remote, unknown][] = [
		["gitea", gitea, { name: "Fadi Q", email: "f@example.com" }],
		["gitlab", gitlab, { name: "Fadi Q", email: "f@example.com" }],
		["bitbucket", bitbucket, "Fadi Q <f@example.com>"],
	];
	for (const [name, make, expected] of cases) {
		const repo = await repoWithBranches(0);
		const remote = make(repo);
		await commitWith(remote, repo, who);
		assert.deepEqual(repo.lastAuthor, expected, name);
		await commitWith(remote, repo);
		assert.equal(repo.lastAuthor, undefined, `${name}: no author without req.author`);
	}
});

test("commit author: GitHub createCommit carries author with a date", async () => {
	const commits: Record<string, unknown>[] = [];
	await withFetch(
		(url, init) => {
			const u = new URL(url);
			if (u.pathname.endsWith("/git/trees")) return json({ sha: "tree2" }, 201);
			if (u.pathname.endsWith("/git/commits")) {
				commits.push(JSON.parse(String(init.body)));
				return json({ sha: "c2" }, 201);
			}
			if (u.pathname.includes("/git/refs/heads/")) return json({ object: { sha: "c2" } });
			if (u.pathname.includes("/git/ref/heads/")) return json({ object: { sha: "c1" } });
			return json({ message: "no route" }, 404);
		},
		async () => {
			const req: CommitRequest = { branch: "main", parent: "c1", parentTree: "t1", message: "m", upserts: [{ path: "a.md", mode: "100644", load: async () => enc("x"), text: () => "x" }], deletes: [] };
			await gh().commit({ ...req, author: { name: "Fadi", email: "f@example.com" } });
			await gh().commit(req);
		},
	);
	const a = commits[0].author as { name: string; email: string; date: string };
	assert.equal(a.name, "Fadi");
	assert.equal(a.email, "f@example.com");
	assert.ok(!Number.isNaN(Date.parse(a.date)));
	assert.equal(commits[1].author, undefined);
	assert.deepEqual(commits[1], { message: "m", tree: "tree2", parents: ["c1"] });
});
