// What the user renames is remembered until the next sync, and saved with the settings.

import { fakeApp } from '$/support/plugin-harness';
import { expect, test } from 'bun:test';
import { TFile, TFolder } from 'obsidian';
import Renames from '@/modules/renames';

function setup(usesRemoteFs = true) {
	const { app } = fakeApp();
	const handlers = new Map<string, (...args: Array<unknown>) => void>();
	app.vault.on = ((name: string, handler: () => void) => {
		handlers.set(name, handler);
		return {};
	}) as never;
	app.workspace.onLayoutReady = ((callback: () => void) => callback()) as never;
	let saves = 0;
	const module = new Renames({
		app: app as never,
		registerEvent: () => {},
		saveSettings: () => Promise.resolve(void saves++),
		usesRemoteFs: () => usesRemoteFs,
	});
	const renames: Record<string, string> = {};
	Object.assign(module, { settings: { renames } });
	module.start();
	const file = (path: string, type: new () => object = TFile) =>
		Object.assign(Object.create(type.prototype as object) as object, { path });
	return {
		file,
		module,
		remove: (path: string) => handlers.get('delete')?.(file(path)),
		rename: (from: string, to: string, type?: new () => object) =>
			handlers.get('rename')?.(file(to, type), from),
		renames,
		saves: () => saves,
	};
}

test('the synced name is kept through several renames, and back again is no rename', () => {
	const { module, rename, renames, saves } = setup();
	rename('a.md', 'b.md');
	rename('b.md', 'c/b.md');
	expect(renames).toStrictEqual({ 'c/b.md': 'a.md' });
	rename('c/b.md', 'a.md');
	expect(renames).toStrictEqual({});
	// The first at once, as Obsidian may close; the rest together.
	expect(saves()).toBe(1);
	module.dispose();
	expect(saves()).toBe(2);
	module.dispose();
	expect(saves()).toBe(2);
});

test('a deleted file is forgotten, and folders only count by their files', () => {
	const { module, remove, rename, renames } = setup();
	rename('a.md', 'b.md');
	remove('other.md');
	expect(renames).toStrictEqual({ 'b.md': 'a.md' });
	remove('b.md');
	rename('dir', 'folder', TFolder);
	expect(renames).toStrictEqual({});
	module.dispose();
});

test('without Google Drive nothing is remembered', () => {
	const { rename, renames } = setup(false);
	rename('a.md', 'b.md');
	expect(renames).toStrictEqual({});
});
