// What the clients of the Git hosts do when a host refuses, limits or loses a request.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { withFetch } from "./request-url.ts";
import { Bitbucket } from "@/git/engine/bitbucket.ts";
import { Codec } from "@/git/engine/codec.ts";
import { localizeError } from "@/git/engine/errors.ts";
import { Gitea } from "@/git/engine/gitea.ts";
import { GitHub } from "@/git/engine/github.ts";
import { GitLab } from "@/git/engine/gitlab.ts";
import { sameOrigin } from "@/git/engine/http.ts";
import type { HttpRequest, HttpResponse, Transport } from "@/git/engine/http.ts";
import { LfsLayer } from "@/git/engine/lfs.ts";
import { NotFastForward, RemoteError } from "@/git/engine/remote.ts";
import type { Remote } from "@/git/engine/remote.ts";

const te = new TextEncoder();
const bytes = (s: string) => te.encode(s).buffer as ArrayBuffer;
const answer = (status: number, json: unknown = null, headers: Record<string, string> = {}): HttpResponse => ({ status, json, arrayBuffer: bytes(JSON.stringify(json)), headers });
const cfg = (apiBase: string, token = "t") => () => ({ token, apiBase, owner: "me", repo: "notes" });

const makers: Record<string, (transport: Transport, token?: string) => Remote> = {
	GitLab: (t, token) => new GitLab(cfg("https://gitlab.test/api/v4", token), t),
	Gitea: (t, token) => new Gitea(cfg("https://gitea.test/api/v1", token), t),
	Bitbucket: (t, token) => new Bitbucket(cfg("https://api.bitbucket.org/2.0", token), null, t),
};

for (const [name, make] of Object.entries(makers)) {
	test(`${name}: no token, a refused token, a missing repository`, async () => {
		let sent = 0;
		const refused = make(async () => (sent++, answer(401)));
		await assert.rejects(make(refused as never, "").getRepo(), /token/i);
		assert.equal(sent, 0, "nothing is sent without a token");
		const e = await refused.getRepo().catch((x: unknown) => x);
		assert.ok(e instanceof RemoteError && e.status === 401);
		assert.match(localizeError(e, name), /token/i);
		assert.equal(await make(async () => answer(404)).getRepo(), null);
	});

	test(`${name}: a rate limit is waited out, a long one is explained`, async () => {
		let n = 0;
		const once = make(async () => (n++ ? answer(200, { default_branch: "trunk", mainbranch: { name: "trunk" } }) : answer(429, null, { "Retry-After": "1" })));
		assert.equal((await once.getRepo())?.default_branch, "trunk");
		await assert.rejects(make(async () => answer(429, null, { "Retry-After": "3600" })).getRepo(), (e) => e instanceof RemoteError && e.status === 429);
	});

	test(`${name}: refs are made for branches and tags, and git addresses name the repository`, async () => {
		const sent: HttpRequest[] = [];
		const remote = make(async (req) => (sent.push(req), answer(201, {})));
		await remote.createRef("refs/heads/vault", "abc");
		await remote.createRef("refs/tags/v1", "abc");
		assert.match(sent[0].url, /branches/);
		assert.match(sent[1].url, /tags/);
		assert.ok(sent.every((r) => r.method === "POST"));
		assert.match(remote.gitUrl(), /^https:\/\/[a-z.]+\/me\/notes\.git$/);
		assert.match(remote.authHeader(), /^Basic /);
	});
}

/** Commits one edit through a client whose write answers `write`; reads describe an empty head. */
function commit(name: string, write: HttpResponse) {
	const remote = makers[name](async (req) => (req.method === "GET" ? answer(200, { tree: [], values: [], target: { hash: "p" }, commit: { id: "p", tree: { sha: "t" } } }) : write));
	return remote.commit({
		branch: "main",
		parent: "p",
		parentTree: "p",
		message: "m",
		upserts: [{ path: "a.md", mode: "100644", load: async () => bytes("a") }],
		deletes: [],
	});
}

test("a commit refused because the branch moved is told apart from other refusals", async () => {
	const moved = (e: unknown) => e instanceof NotFastForward;
	const refused = (e: unknown) => e instanceof Error && !moved(e);
	await assert.rejects(commit("Gitea", answer(409)), moved);
	await assert.rejects(commit("Gitea", answer(422, { message: "sha does not match" })), moved);
	await assert.rejects(commit("Gitea", answer(422, { message: "branch is protected" })), refused);
	await assert.rejects(commit("Gitea", answer(201, {})), refused);
	await assert.rejects(commit("Bitbucket", answer(409)), moved);
	await assert.rejects(commit("Bitbucket", answer(400, { error: { message: "parent is not the tip" } })), moved);
	await assert.rejects(commit("Bitbucket", answer(400, { error: { message: "file name not allowed" } })), refused);
	await assert.rejects(commit("GitLab", answer(400, { message: "You are not allowed to push" })), refused);
});

test("Gitea: how two commits relate, by their history", async () => {
	const history: Record<string, string[]> = { c: ["c", "b", "a"], a: ["a"], x: ["x"] };
	const remote = makers.Gitea(async (req) => {
		const url = new URL(req.url);
		const sha = url.searchParams.get("sha") ?? url.pathname.split("/").pop()!;
		if (!history[sha]) return answer(404);
		if (!url.pathname.endsWith("/commits")) return answer(200, { sha });
		return answer(200, Number(url.searchParams.get("page") ?? 1) === 1 ? history[sha].map((id) => ({ sha: id })) : []);
	});
	assert.equal(await remote.compare("a", "a"), "identical");
	assert.equal(await remote.compare("a", "c"), "ahead");
	assert.equal(await remote.compare("c", "a"), "behind");
	assert.equal(await remote.compare("x", "c"), "diverged");
	assert.equal(await remote.compare("gone", "c"), "missing");
});

test("GitLab: how two commits relate, by their merge base", async () => {
	const compare = (res: HttpResponse) => makers.GitLab(async () => res).compare("base", "head");
	assert.equal(await makers.GitLab(async () => answer(500)).compare("a", "a"), "identical");
	assert.equal(await compare(answer(200, { id: "base" })), "ahead");
	assert.equal(await compare(answer(200, { id: "head" })), "behind");
	assert.equal(await compare(answer(200, { id: "older" })), "diverged");
	assert.equal(await compare(answer(404)), "missing");
});

test("Bitbucket: how two commits relate, by their merge base", async () => {
	const compare = (mergeBase: HttpResponse, exists = 200) =>
		makers.Bitbucket(async (req) => {
			if (req.url.includes("/merge-base/")) return mergeBase;
			if (req.url.includes("/commits/")) return answer(200, { values: [{ hash: req.url.includes("/commits/head") ? "head" : "base" }] });
			return answer(exists, {});
		}).compare("base", "head");
	assert.equal(await compare(answer(200, { hash: "base" })), "ahead");
	assert.equal(await compare(answer(200, { hash: "head" })), "behind");
	assert.equal(await compare(answer(200, { hash: "older" })), "diverged");
	assert.equal(await compare(answer(404), 404), "missing");
	assert.equal(await compare(answer(404)), "diverged");
});

// ---- GitHub ----

const gh = (token = "t") => Object.assign(new GitHub(cfg("https://api.github.com", token)), { delay: async () => {} });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });

test("GitHub: waits out a short rate limit and explains a long one", async () => {
	let n = 0;
	const limited = (headers: Record<string, string>) => json({ message: "API rate limit exceeded" }, 403, headers);
	await withFetch(
		() => (n++ ? json({ private: true, default_branch: "main" }) : limited({ "retry-after": "2" })),
		async () => assert.equal((await gh().getRepo())?.default_branch, "main"),
	);
	const reset = String(Math.floor(Date.now() / 1000) + 1800);
	await withFetch(
		() => limited({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }),
		async () => {
			const e = await gh().getRepo().catch((x: unknown) => x);
			assert.match(localizeError(e, "GitHub"), /3[01] min/);
		},
	);
});

test("GitHub: server errors are retried for reads and sent once for writes", async () => {
	let n = 0;
	await withFetch(
		() => (n++, new Response("<html>", { status: 502 })),
		async () => {
			await assert.rejects(gh().getRepo(), (e) => e instanceof RemoteError && e.status === 502);
			assert.equal(n, 4);
			n = 0;
			await assert.rejects(gh().putFile("a.md", "m", "YQ==", "main"));
			assert.equal(n, 1);
		},
	);
	await assert.rejects(gh("").getRepo(), /token/i);
});

test("GitHub: a protected branch is an error, a moved one is not", async () => {
	const update = async (status: number, message: string) => {
		let result: unknown;
		await withFetch(
			() => json({ message }, status),
			async () => void (result = await gh().updateRef("main", "abc").catch((e: unknown) => e)),
		);
		return result;
	};
	assert.equal(await update(200, ""), true);
	assert.equal(await update(422, "Update is not a fast forward"), false);
	assert.equal(await update(409, "conflict"), false);
	assert.match(String(await update(422, "Changes must be made through a pull request")), /pull request/);
});

test("GitHub: a long listing is read folder by folder, and never used half", async () => {
	const file = (path: string) => ({ path, type: "blob", mode: "100644", sha: path });
	const answers = (cut: boolean) => (url: string) => {
		if (url.includes("recursive")) return json({ tree: [], truncated: true });
		if (url.includes("/trees/sub")) return json({ tree: [file("b.md")], truncated: cut });
		return json({ tree: [file("a.md"), { path: "Sub", type: "tree", mode: "040000", sha: "sub" }], truncated: false });
	};
	await withFetch(answers(false), async () => assert.deepEqual((await gh().listTree("root")).map((e) => e.path), ["a.md", "Sub/b.md"]));
	await withFetch(answers(true), () => assert.rejects(gh().listTree("root")));
});

test("GitHub: a file at a commit, one that is not there, and a damaged one", async () => {
	const read = async (sha: string, type = "file") => {
		let data: ArrayBuffer | null | Error = null;
		await withFetch(
			(url) => (url.includes("/contents/") ? json({ type, sha }) : new Response("hello\n")),
			async () => void (data = await gh().getFileAt("a.md", "abc").catch((e: Error) => e)),
		);
		return data as ArrayBuffer | null | Error;
	};
	assert.equal(new TextDecoder().decode((await read("ce013625030ba8dba906f756967f9e9ca394464a")) as ArrayBuffer), "hello\n");
	assert.equal(await read("abc", "dir"), null);
	assert.ok((await read("0".repeat(40))) instanceof Error);
	await withFetch(() => json({}, 404), async () => assert.equal(await gh().getFileAt("a.md", "abc"), null));
	assert.equal(gh().gitUrl(), "https://github.com/me/notes.git");
	assert.equal(gh().authHeader(), `Basic ${btoa("x-access-token:t")}`);
});

// ---- shared ----

test("sameOrigin compares scheme, host and port, and refuses what is no address", () => {
	assert.equal(sameOrigin("https://A.test/x", "https://a.test:443/y"), true);
	assert.equal(sameOrigin("http://a.test", "https://a.test"), false);
	assert.equal(sameOrigin("https://a.test.evil", "https://a.test"), false);
	assert.equal(sameOrigin("nowhere", "https://a.test"), false);
});

test("a codec applies its layers in order and undoes them in reverse", async () => {
	const tag = (id: string) => ({
		id,
		transformsContent: true,
		transformsPaths: true,
		encodePath: async (p: string) => `${id}/${p}`,
		decodePath: async (p: string) => (p.startsWith(`${id}/`) ? p.slice(id.length + 1) : null),
		encode: async (_: string, d: ArrayBuffer) => bytes(id + new TextDecoder().decode(d)),
		decode: async (_: string, d: ArrayBuffer) => bytes(new TextDecoder().decode(d).slice(id.length)),
	});
	const codec = new Codec([tag("a"), tag("b")]);
	assert.equal(codec.id, "a+b");
	assert.equal(codec.has("b"), true);
	assert.equal(await codec.encodePath("n.md"), "b/a/n.md");
	assert.equal(await codec.decodePath("b/a/n.md"), "n.md");
	assert.equal(await codec.decodePath("a/n.md"), null);
	const stored = await codec.encode("n.md", bytes("x"));
	assert.equal(new TextDecoder().decode(stored), "bax");
	assert.equal(new TextDecoder().decode(await codec.decode("n.md", stored)), "x");
	assert.equal(await codec.storedSha("n.md", bytes("x")), await new Codec().storedSha("n.md", stored));
});

test("LFS: an upload is confirmed when the host asks for it, and its refusal is shown", async () => {
	const sent: string[] = [];
	const remote = { gitUrl: () => "https://git.test/me/notes.git", authHeader: () => "Basic x", label: "GitHub" } as Remote;
	const layer = (object: unknown) =>
		new LfsLayer(remote, 0, async (req) => {
			sent.push(`${req.method} ${req.url}`);
			return answer(200, { objects: [object] });
		}, ["*.png"]);
	const actions = { upload: { href: "https://store.test/put" }, verify: { href: "https://git.test/verify" } };
	await layer({ actions }).encode("a.png", bytes("image"));
	assert.deepEqual(sent, ["POST https://git.test/me/notes.git/info/lfs/objects/batch", "PUT https://store.test/put", "POST https://git.test/verify"]);
	await assert.rejects(layer({ error: { code: 507, message: "Out of storage" } }).encode("a.png", bytes("image")), /Out of storage/);
	assert.deepEqual(layer({}).trackedPatterns, ["*.png"]);
});
