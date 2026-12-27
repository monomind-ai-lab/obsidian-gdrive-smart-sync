// What the plugin tells the Git engine: which files sync, and the name a commit gives a device.

import testDesk from '$/support/desk';
import ObsidianMock from '$/support/obsidian-mock';
import { afterEach, expect, test } from 'bun:test';
import type { HostOptions } from '@/git/host';
import { createHost, deviceName } from '@/git/host';

const platform = { ...ObsidianMock.Platform };
afterEach(() => void Object.assign(ObsidianMock.Platform, platform));

test('a commit names the kind of device, never its own name', () => {
	const on = (flags: Partial<typeof platform>) => {
		Object.assign(ObsidianMock.Platform, platform, flags);
		return deviceName();
	};
	expect(on({})).toBe('Linux');
	expect(on({ isMacOS: true })).toBe('macOS');
	expect(on({ isWin: true })).toBe('Windows');
	expect(on({ isAndroidApp: true })).toBe('Android');
	expect(on({ isIosApp: true })).toBe('iPhone');
	expect(on({ isIosApp: true, isTablet: true })).toBe('iPad');
});

const host = (
	options: { backup?: boolean; shared?: boolean; logs?: string; maxSize?: number } = {},
) =>
	createHost({
		app: { vault: { configDir: '.obsidian' } },
		backup: options.backup ?? false,
		branch: 'main',
		desk: testDesk().desk,
		repository: { host: 'github', name: 'notes', origin: 'https://github.com', owner: 'me' },
		rules: {
			exclusionRules: [{ expr: 'Private/**', options: { caseSensitive: false } }],
			exportLogsDirectory: options.logs ?? 'Logs/',
			inclusionRules: [],
			maxFileSize: { enabled: options.maxSize !== undefined, value: options.maxSize ?? 0 },
		},
		settings: { conflicts: 'keep-both' },
		shared: options.shared ?? false,
	} as unknown as HostOptions);

test("follows the plugin's own file rules and leaves its files out", () => {
	const { accepts } = host();
	expect(accepts?.('Note.md')).toBe(true);
	expect(accepts?.('Private/Diary.md')).toBe(false);
	expect(accepts?.('Logs/today.md')).toBe(false);
	expect(accepts?.('Logs from work.md')).toBe(true);
	expect(accepts?.('Backups/Smart Sync settings 2026-12-26.json')).toBe(false);
	expect(host({ logs: '' }).accepts?.('Note.md')).toBe(true);
	// Another scope means another comparison.
	expect(host().acceptsSignature?.()).not.toBe(host({ logs: 'Other/' }).acceptsSignature?.());
});

test('a copy beside Google Drive never asks about deletions, and no file over 50 MB goes to a repository', () => {
	expect(host().settings).toMatchObject({
		conflictStrategy: 'keep-both',
		deleteGuardEnabled: true,
		maxFileSizeMB: 50,
	});
	expect(host({ maxSize: 1024 ** 2 }).settings.maxFileSizeMB).toBe(1);
	expect(host({ maxSize: 1024 ** 3 }).settings.maxFileSizeMB).toBe(50);
	const backup = host({ backup: true });
	expect(backup.backupMirror).toBe(true);
	expect(backup.settings.deleteGuardEnabled).toBe(true);
	const copy = host({ backup: true, shared: true });
	expect(copy.settings.deleteGuardEnabled).toBe(false);
	expect([backup.shared, copy.shared]).toEqual([false, true]);
});
