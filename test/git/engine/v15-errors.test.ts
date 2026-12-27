import { test } from "bun:test";
import assert from "node:assert/strict";
import { addSkip, codedRemoteError, localizeError, RemoteError, SyncError } from "@/git/engine/errors.ts";
import type { SkipSink } from "@/git/engine/errors.ts";
import { NotFastForward } from "@/git/engine/remote.ts";
import { GitHubError } from "@/git/engine/github.ts";
import { IncompleteDownload } from "@/git/engine/bitbucket.ts";
import { SyncCancelled } from "@/git/engine/sync.ts";
import { FakeGitHub, device } from "./fakes.ts";

test("SyncError: the text with its parameters", () => {
	const e = new SyncError("repoNotFound", { repo: "me/vault" });
	assert.equal(e.message, "Repository me/vault not found or the token cannot access it.");
	assert.equal(e.code, "repoNotFound");
	assert.equal(localizeError(e), e.message);
	});

test("SyncError subclasses keep their English messages and types", () => {
	const inc = new IncompleteDownload("dir/b.md", 9, 18);
	assert.ok(inc instanceof SyncError && inc instanceof IncompleteDownload);
	assert.equal(inc.message, '"dir/b.md" couldn\'t be downloaded completely from Bitbucket (got 9 of 18 bytes). Try syncing again.');
	assert.equal(new NotFastForward().message, "The branch moved while syncing (another device pushed).");
	const c = new SyncCancelled("guardCancelled");
	assert.ok(c instanceof SyncCancelled && c instanceof SyncError);
	assert.equal(c.message, "Sync cancelled by delete guard.");
	assert.equal(new SyncCancelled().message, "Cancelled.");
});

test("localizeError: RemoteError is explained by its HTTP status, with the host's name", () => {
	const at = (status: number) => localizeError(new RemoteError(`raw ${status} (GET /x)`, status, { host: "GitLab" }));
	assert.equal(at(401), "GitLab token is invalid or expired.");
	assert.match(at(403), /^GitLab refused access \(HTTP 403\)/);
	assert.match(at(404), /^GitLab couldn't find the repository, branch or file \(HTTP 404\)/);
	assert.match(at(409), /^GitLab reported a conflict \(HTTP 409\)/);
	assert.match(at(412), /^GitLab reported a conflict \(HTTP 412\)/);
	assert.match(at(413), /^GitLab refused a file because it is too large/);
	assert.equal(at(429), "GitLab rate limit hit. Try again in a minute.");
	assert.match(at(500), /^GitLab is having problems \(HTTP 500\)/);
	assert.match(at(503), /\(HTTP 503\)/);
	assert.equal(at(0), "Network error talking to GitLab");
	// A status that says nothing specific keeps the host's own message.
	assert.equal(at(422), "raw 422 (GET /x)");
	// Without a host on the error, the caller's host (or a generic name) is used.
	const bare = new RemoteError("x", 401);
	assert.equal(localizeError(bare, "Gitea"), "Gitea token is invalid or expired.");
	assert.equal(localizeError(bare), "the repository host token is invalid or expired.");
});

test("localizeError: coded host errors, network failures and unknown errors", () => {
	const rl = codedRemoteError((m, s, i) => new GitHubError(m, s, i), "rateLimitMin", 403, "GitHub", { min: 7 });
	assert.ok(rl instanceof GitHubError && rl instanceof RemoteError);
	assert.equal(rl.status, 403);
	assert.equal(rl.message, "GitHub rate limit hit. Try again in 7 min.");
	const noTok = codedRemoteError((m, s, i) => new GitHubError(m, s, i), "noToken", 401, "GitHub");
	assert.equal(noTok.message, "No GitHub token set. Add one in the plugin settings.");
	// Transport failures (no HTTP status) read as network errors.
	assert.equal(localizeError(new TypeError("Failed to fetch"), "GitHub"), "Network error talking to GitHub");
	assert.equal(localizeError(new Error("net::ERR_INTERNET_DISCONNECTED"), "GitHub"), "Network error talking to GitHub");
	// Anything else is shown as it is.
	assert.equal(localizeError(new Error("something odd")), "something odd");
	assert.equal(localizeError("plain text"), "plain text");
	assert.equal(localizeError(42), "42");
});



test("skipped paths: lines for the log", () => {
	const sink: SkipSink = { skipped: [] };
	addSkip(sink, "big.bin", "remoteTooLarge", { mb: 5 });
	
	assert.deepEqual(sink.skipped, ["big.bin (remote file larger than 5 MB)"]);
});

test("sync report: skipped entries carry translatable notes that match the English lines", async () => {
	const gh = new FakeGitHub();
	const a = device("A", gh);
	const b = device("B", gh);
	a.fs.put("ok.md", "ok\n");
	await a.sync();
	const tr = gh.trees.get(gh.commits.get(gh.refs.get("main")!)!.tree)!;
	const x = await gh.createBlob(Buffer.from("x").toString("base64"));
	tr.set("notes//double.md", { sha: x, mode: "100644" });
	const r = await b.sync();
	assert.ok(r.skipped.includes("notes//double.md (unsafe path)"));
	assert.equal(r.skipNotes?.length, r.skipped.length);
	assert.deepEqual(r.skipNotes?.find((n) => n.path === "notes//double.md"), { path: "notes//double.md", code: "unsafePath", params: {} });
});
