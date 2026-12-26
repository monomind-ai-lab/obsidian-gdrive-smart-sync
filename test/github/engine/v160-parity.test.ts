import { test } from "bun:test";
import assert from "node:assert/strict";
import { isAutomaticTrigger, renderCommitTemplate, templateFor } from "@/github/engine/commit-template.ts";
import { FakeGitHub, device } from "./fakes.ts";

// ---------------- 7. commit messages ----------------

const vars = (over: Partial<Parameters<typeof renderCommitTemplate>[1]> = {}) => ({
	device: "Mac",
	summary: "1 added",
	count: 1,
	files: ["a.md"],
	trigger: "manual",
	date: new Date(2026, 9, 13, 9, 5, 7),
	...over,
});

test("commit template: automatic syncs use their own template when set", () => {
	assert.equal(isAutomaticTrigger("manual"), false);
	assert.equal(isAutomaticTrigger("close"), false, "Sync and close is started by the user");
	assert.equal(isAutomaticTrigger("interval"), true);
	assert.equal(templateFor("{{device}}: {{summary}}", "", "interval"), "{{device}}: {{summary}}", "empty = same template");
	assert.equal(templateFor("{{device}}: {{summary}}", "auto: {{summary}}", "interval"), "auto: {{summary}}");
	assert.equal(templateFor("{{device}}: {{summary}}", "auto: {{summary}}", "manual"), "{{device}}: {{summary}}");
	assert.equal(templateFor("  ", "", "manual"), "{{device}}: {{summary}}", "blank falls back to the default");
});

test("sync: the commit message follows the template, trigger and a typed message", async () => {
	const gh = new FakeGitHub();
	const a = device("A", gh, { commitTemplate: "{{device}} {{trigger}}: {{files}}", commitTemplateAuto: "auto {{count}}" });
	let ctx: { trigger?: string; message?: string | null } = { trigger: "manual" };
	a.host.commitContext = () => ctx;
	a.fs.put("one.md", "1\n");
	a.fs.put("two.md", "2\n");
	await a.sync();
	const subject = () => gh.commits.get(gh.refs.get("main")!)!.message.split("\n")[0];
	assert.equal(subject(), "A manual: one.md, two.md");
	ctx = { trigger: "interval" };
	a.fs.put("one.md", "1b\n");
	await a.sync();
	assert.equal(subject(), "auto 1", "automatic template");
	ctx = { trigger: "manual", message: "Weekly review\nline two" };
	a.fs.put("two.md", "2b\n");
	await a.sync();
	assert.equal(subject(), "Weekly review line two", "the typed message replaces the template (one line)");
	assert.match(gh.commits.get(gh.refs.get("main")!)!.message, /- two\.md/, "the file list is still there");
});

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
