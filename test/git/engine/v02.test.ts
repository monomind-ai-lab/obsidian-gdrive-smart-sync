import { test } from "bun:test";
import assert from "node:assert/strict";

import { FakeGitHub, device } from "./fakes.ts";

// ---------- pure ----------

// ---------- engine ----------

function pair(overrides = {}) {
	const gh = new FakeGitHub();
	return { gh, a: device("A", gh, overrides), b: device("B", gh, overrides) };
}

test("deferred files are left alone on both sides and synced later", async () => {
	const { gh, a } = pair();
	a.fs.put("keep.md", "k\n");
	await a.sync();
	a.fs.put("later.md", "not yet\n");
	a.fs.put("now.md", "now\n");
	const r = await a.engine.run("sync", { defer: new Set(["later.md"]) });
	assert.deepEqual(r.uploaded, ["now.md"]);
	assert.ok(!gh.headFiles().has("later.md"));
	const r2 = await a.sync();
	assert.deepEqual(r2.uploaded, ["later.md"]);
});

test("line-ending-only edits are not uploaded", async () => {
	const { gh, a } = pair();
	a.fs.put("n.md", "one\ntwo\n");
	await a.sync();
	const before = gh.commits.size;
	a.fs.put("n.md", "one\r\ntwo\r\n");
	const r = await a.sync();
	assert.equal(r.uploaded.length, 0);
	assert.equal(gh.commits.size, before);
	// A real edit is still uploaded.
	a.fs.put("n.md", "one\r\ntwo changed\r\n");
	assert.deepEqual((await a.sync()).uploaded, ["n.md"]);
});

test("line-ending-only edits are uploaded when the option is off", async () => {
	const { a } = pair({ ignoreLineEndingChanges: false });
	a.fs.put("n.md", "one\n");
	await a.sync();
	a.fs.put("n.md", "one\r\n");
	assert.deepEqual((await a.sync()).uploaded, ["n.md"]);
});

test("ask conflict: change-by-change result is written and uploaded", async () => {
	const { gh, a, b } = pair({ conflictStrategy: "ask" });
	a.fs.put("c.md", "t\nx\n");
	await a.sync();
	await b.sync();
	a.fs.put("c.md", "t\nfrom A\n");
	b.fs.put("c.md", "t\nfrom B\n");
	await a.sync();
	b.host.askConflict = async () => ({ custom: "t\nfrom B\nfrom A\n" });
	const r = await b.sync();
	assert.deepEqual(r.merged, ["c.md"]);
	assert.equal(b.fs.text("c.md"), "t\nfrom B\nfrom A\n");
	assert.equal(gh.headFiles().get("c.md"), "t\nfrom B\nfrom A\n");
});

test("incremental scan: config dir is only re-read when due", async () => {
	const gh = new FakeGitHub();
	const a = device("A", gh, { syncConfigDir: true });
	let full = true;
	const paths = new Set<string>();
	a.host.localChanges = () => ({ full, paths: new Set(paths) });
	a.host.markLocalChangesSynced = (c) => {
		if (c.full) full = false;
		for (const p of c.paths) paths.delete(p);
	};
	a.fs.put(".obsidian/app.json", "{}");
	a.fs.put("n.md", "1\n");
	await a.sync();
	assert.ok(gh.headFiles().has(".obsidian/app.json"));

	a.fs.put(".obsidian/app.json", '{"changed":1}');
	await a.sync();
	assert.equal(gh.headFiles().get(".obsidian/app.json"), "{}", "not re-read yet (within 5 min)");

	a.host.state.lastConfigScan = 0;
	await a.sync();
	assert.equal(gh.headFiles().get(".obsidian/app.json"), '{"changed":1}');
});

test("incremental scan: a flagged path is re-hashed even if mtime and size match", async () => {
	const gh = new FakeGitHub();
	const a = device("A", gh);
	let full = true;
	const paths = new Set<string>();
	a.host.localChanges = () => ({ full, paths: new Set(paths) });
	a.host.markLocalChangesSynced = (c) => {
		if (c.full) full = false;
		for (const p of c.paths) paths.delete(p);
	};
	a.fs.put("n.md", "aaaa\n");
	await a.sync();
	const f = a.fs.files.get("n.md")!;
	a.fs.files.set("n.md", { data: new TextEncoder().encode("bbbb\n"), mtime: f.mtime }); // same size + mtime
	assert.equal((await a.sync()).upToDate, true, "unflagged: trusted cache");
	paths.add("n.md");
	assert.deepEqual((await a.sync()).uploaded, ["n.md"]);
	assert.equal(gh.headFiles().get("n.md"), "bbbb\n");
});
