// Files the vault refuses to make, move or delete the usual way.
import { test } from "bun:test";
import assert from "node:assert/strict";
import { VaultIO } from "@/git/engine/io.ts";
import { FakeFS } from "./fakes.ts";

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

function setup() {
	const fs = new FakeFS();
	const app = fs.app();
	return { app, fs, io: new VaultIO(app) };
}

test("a file on disk that Obsidian has not indexed yet is still written, with its folder", async () => {
	const { app, fs, io } = setup();
	app.vault.createBinary = async () => Promise.reject(new Error("File already exists"));
	app.vault.createFolder = async () => Promise.reject(new Error("Folder already exists"));
	await io.write("New/Note.md", bytes("text"));
	assert.equal(fs.text("New/Note.md"), "text");
	assert.ok(fs.dirs.has("New"));
	await io.makeFolder("Empty");
	assert.ok(fs.dirs.has("Empty"));
});

test("an empty folder is removed, one that gained a file is not", async () => {
	const { app, fs, io } = setup();
	fs.dirs.add("Empty").add("Used").add("Unindexed");
	fs.put("Used/Note.md", "text");
	await io.removeEmptyFolder("Empty");
	await io.removeEmptyFolder("Used");
	await io.removeEmptyFolder("Missing");
	const byPath = app.vault.getAbstractFileByPath;
	app.vault.getAbstractFileByPath = (p: string) => (p === "Unindexed" ? null : byPath(p));
	await io.removeEmptyFolder("Unindexed");
	assert.deepEqual([...fs.dirs], ["Used"]);
	assert.equal(fs.text("Used/Note.md"), "text");
});

test("a rename by letter case that fails puts the file or folder back", async () => {
	const { app, fs, io } = setup();
	fs.put("note.md", "text");
	fs.put("folder/a.md", "a");
	const rename = app.vault.rename;
	app.vault.rename = async (f: { path: string }, to: string) => (/^(Note\.md|Folder)$/.test(to) ? Promise.reject(new Error("in use")) : rename(f, to));
	await assert.rejects(io.rename("note.md", "Note.md"), /in use/);
	await assert.rejects(io.renameFolderCase("folder", "Folder"), /in use/);
	assert.deepEqual([...fs.files.keys()].sort(), ["folder/a.md", "note.md"]);
});

test("content that exists nowhere else goes to the vault's trash when the system trash fails", async () => {
	const { app, fs, io } = setup();
	fs.put("note.md", "text");
	app.vault.adapter.trashSystem = async () => Promise.reject(new Error("no trash"));
	await io.removeRecoverable("note.md");
	assert.deepEqual(fs.trash, ["note.md"]);
});
