// Trouble in the middle of a sync: the vault keeps every note.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { compileGlobs } from "@/git/engine/glob.ts";
import { merge3 } from "@/git/engine/merge.ts";
import { asText } from "@/git/engine/util.ts";
import { FakeGitHub, device } from "./fakes.ts";

function pair() {
	const gh = new FakeGitHub();
	return { gh, a: device("A", gh), b: device("B", gh) };
}
const names = (d: ReturnType<typeof device>) => [...d.fs.files.keys()].sort();

test("a branch that vanished stops the sync; it is not taken for an empty vault", async () => {
	const { gh, a } = pair();
	a.fs.put("one.md", "1\n");
	a.fs.put("two.md", "2\n");
	await a.sync();
	gh.refs.delete("main");
	await assert.rejects(a.sync(), /branch/i);
	assert.deepEqual(names(a), ["one.md", "two.md"]);
	assert.deepEqual(a.fs.trash, []);
});

test("a folder that can't be renamed as a whole is renamed file by file", async () => {
	const { a, b } = pair();
	a.fs.put("Notes/a.md", "a\n");
	a.fs.put("Notes/b.md", "b\n");
	await a.sync();
	await b.sync();
	for (const n of ["a", "b"]) {
		a.fs.files.set(`notes/${n}.md`, a.fs.files.get(`Notes/${n}.md`)!);
		a.fs.files.delete(`Notes/${n}.md`);
	}
	await a.sync();
	const adapter = b.host.app.vault.adapter as any;
	const rename = adapter.rename;
	adapter.rename = async (from: string, to: string) => (from === "Notes" ? Promise.reject(new Error("folder in use")) : rename(from, to));
	const r = await b.sync();
	assert.deepEqual(r.errors, []);
	assert.deepEqual(names(b), ["notes/a.md", "notes/b.md"]);
	assert.equal(b.fs.text("notes/a.md"), "a\n");
});

test("a note that can't be renamed keeps its name and is tried again", async () => {
	const { a, b } = pair();
	a.fs.put("note.md", "text\n");
	await a.sync();
	await b.sync();
	a.fs.files.set("Note.md", a.fs.files.get("note.md")!);
	a.fs.files.delete("note.md");
	await a.sync();
	const vault = b.host.app.vault as any;
	const rename = vault.rename;
	vault.rename = async () => Promise.reject(new Error("in use"));
	const r = await b.sync();
	assert.equal(r.skipped.length, 1);
	assert.deepEqual(names(b), ["note.md"]);
	vault.rename = rename;
	await b.sync();
	assert.deepEqual(names(b), ["Note.md"]);
	assert.deepEqual(names(a), ["Note.md"]);
});

test("merging text: moved blocks, invalid text and text too long to compare", () => {
	const labels = { local: "here", remote: "there" };
	const merged = merge3("a\nb\nc\nd\ne\nf\n", "a\nx\nb\nc\nd\ne\nf\n", "a\nb\nc\nd\nf\ny\n", labels);
	assert.equal(merged?.clean, true);
	assert.equal(merged?.text, "a\nx\nb\nc\nd\nf\ny\n");
	const long = (tag: string) => Array.from({ length: 9000 }, (_, i) => `${tag}${i}`).join("\n");
	assert.equal(merge3(long("a"), long("b"), long("c"), labels)?.clean ?? false, false);
	assert.equal(asText("a.md", new Uint8Array([0xff, 0xfe, 0x41]).buffer), null);
	assert.equal(asText("a.md", new Uint8Array([0x41, 0]).buffer), null);
});

test("ignore patterns: ** in the middle, ? and characters with a meaning elsewhere", () => {
	const hit = compileGlobs(["a/**/z.md", "logs/**", "n?te.md", "Team [Acme]/", "\\#tag.md", "a+b(1).md"]);
	for (const p of ["a/z.md", "a/b/c/z.md", "logs/x/y.md", "note.md", "Team [Acme]/x.md", "#tag.md", "a+b(1).md"]) assert.equal(hit(p), true, p);
	for (const p of ["a/z.txt", "n/te.md", "Team A/x.md", "aab1.md"]) assert.equal(hit(p), false, p);
});
