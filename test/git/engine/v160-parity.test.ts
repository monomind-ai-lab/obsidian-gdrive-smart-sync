import { test } from "bun:test";
import assert from "node:assert/strict";
import { FakeGitHub, device } from "./fakes.ts";

// ---------------- 13b. sync: false in frontmatter ----------------

test("sync: notes with sync: false are never uploaded, and their repository copy stays", async () => {
	const gh = new FakeGitHub();
	const a = device("A", gh);
	const b = device("B", gh);
	const out = new Set<string>();
	const unknown = new Set<string>();
	a.host.frontmatterScope = () => ({ out, unknown });
	a.fs.put("public.md", "p\n");
	a.fs.put("private.md", "---\nsync: false\n---\nsecret\n");
	out.add("private.md");
	await a.sync();
	assert.ok(gh.headFiles().has("public.md"));
	assert.ok(!gh.headFiles().has("private.md"), "never uploaded");

	// Already in the repository (synced before it was marked): it stays there, and local edits stay local.
	a.fs.put("diary.md", "v1\n");
	await a.sync();
	assert.equal(gh.headFiles().get("diary.md"), "v1\n");
	await b.sync();
	out.add("diary.md");
	a.fs.put("diary.md", "---\nsync: false\n---\nv2 private\n");
	await a.sync();
	assert.equal(gh.headFiles().get("diary.md"), "v1\n", "not uploaded");
	a.fs.files.delete("diary.md");
	await a.sync();
	assert.equal(gh.headFiles().get("diary.md"), "v1\n", "not deleted from the repository");
	// Other devices that don't mark it keep syncing it normally.
	b.fs.put("diary.md", "v1 edited on B\n");
	await b.sync();
	assert.equal(gh.headFiles().get("diary.md"), "v1 edited on B\n");
	assert.equal(a.fs.text("diary.md"), undefined, "not downloaded to A while marked");

	// Frontmatter not read yet: the note waits instead of being uploaded.
	a.fs.put("new.md", "---\nsync: false\n---\nnot indexed yet\n");
	unknown.add("new.md");
	await a.sync();
	assert.ok(!gh.headFiles().has("new.md"), "waits for the frontmatter");
	unknown.delete("new.md");
	out.add("new.md");
	await a.sync();
	assert.ok(!gh.headFiles().has("new.md"), "then left out for good");
});
