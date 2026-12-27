import type { SettingSpy as Row } from '$/support/modal-spies';
import { ModalSpy, SettingSpy, button, resetSpies, settings } from '$/support/modal-spies';
import ObsidianMock from '$/support/obsidian-mock';
import translateWith from '$/support/translate';
import { beforeEach, expect, mock, test } from 'bun:test';
import type { ConflictAnswer, ConflictQuestion } from '@/sync/conflict-desk';
import en from '@/en';
import { textToUint8Array } from '@/shared/binary';

void mock.module('obsidian', () => ({ ...ObsidianMock, Modal: ModalSpy, Setting: SettingSpy }));
const { default: ChooseVersionModal } = await import('@/components/choose-version');

beforeEach(resetSpies);

type Question = ConflictQuestion & { more: boolean };
const side = (text: string, mtime?: number) => ({
	data: textToUint8Array(text),
	mtime,
	size: text.length,
});

function show(question: Partial<Question> = {}) {
	const answers: Array<ConflictAnswer> = [];
	const modal = new ChooseVersionModal({} as never, {
		onAnswer: (answer) => answers.push(answer),
		question: {
			here: side('one\nred\nend', Date.UTC(2026, 11, 27)),
			key: 'Folder/Note.md',
			merged: false,
			more: false,
			there: side('one\nblue\nend'),
			...question,
		},
		translate: translateWith(en),
	});
	modal.open();
	const { contentEl, title } = modal as unknown as ModalSpy;
	const all = (selector: string) =>
		[...contentEl.querySelectorAll(selector)].map((el) => el.textContent);
	return { all, answers, contentEl, modal, title };
}

test('shows both versions of a note, named, with their differences marked', () => {
	const { all, title } = show();
	expect(title).toBe('Choose a version of Note.md');
	expect(all('.smart-sync-version-path')).toStrictEqual(['Folder/Note.md']);
	expect(all('.smart-sync-version-name')).toStrictEqual(['This device', 'Google Drive']);
	expect(all('.smart-sync-version-detail')[0]).toContain('2026');
	expect(all('.smart-sync-version-detail')[1]).not.toContain('·');
	expect(all('.smart-sync-version-text')).toStrictEqual(['one\nred\nend', 'one\nblue\nend']);
	expect(all('.is-changed')).toStrictEqual(['red', 'blue']);
	expect(all('p').join(' ')).toContain('replaces the other one');
});

test('says when the edits that do not clash are in both, and when a side has nothing', () => {
	expect(show({ merged: true }).all('p').join(' ')).toContain('already in both versions');
	expect(show().all('p').join(' ')).not.toContain('already in both versions');
	const { all } = show({ here: side('text'), there: side('') });
	expect(all('.smart-sync-version-empty')).toStrictEqual(['Not in this version']);
});

test.each([
	['Keep this device’s', 'here'],
	['Keep GitHub’s', 'there'],
	['Keep both files', 'both'],
	['Decide later', 'later'],
] as const)('%s answers once', async (label, choice) => {
	const { answers, modal } = show({ service: 'GitHub' });
	await button(label).click();
	modal.close();
	expect(answers).toStrictEqual([{ choice, forAll: false }]);
	expect((modal as unknown as ModalSpy).closed).toBe(true);
});

test('closing the window decides nothing', () => {
	const { answers, contentEl, modal } = show();
	modal.close();
	expect(answers).toStrictEqual([{ choice: 'later', forAll: false }]);
	expect(contentEl.childElementCount).toBe(0);
});

test('one answer can go for the rest, when more files wait', async () => {
	show();
	const toggles = () => settings.flatMap((row: Row) => row.toggles);
	expect(toggles()).toHaveLength(0);
	resetSpies();
	const { answers } = show({ more: true });
	toggles()[0](true);
	await button('Keep both files').click();
	expect(answers).toStrictEqual([{ choice: 'both', forAll: true }]);
});

test('pictures are shown, and let go of when the window closes', () => {
	const made: Array<string> = [];
	const revoked: Array<string> = [];
	const { createObjectURL, revokeObjectURL } = URL;
	URL.createObjectURL = (blob) => {
		made.push((blob as Blob).type);
		return `blob:${made.length}`;
	};
	URL.revokeObjectURL = (url) => void revoked.push(url);
	try {
		const { all, contentEl, modal } = show({ key: 'Photo.JPG', there: { size: 9_000_000 } });
		expect(made).toStrictEqual(['image/jpeg']);
		expect(contentEl.querySelector('img')?.getAttribute('src')).toBe('blob:1');
		expect(all('.smart-sync-version-text')).toStrictEqual([]);
		modal.close();
		expect(revoked).toStrictEqual(['blob:1']);
	} finally {
		Object.assign(URL, { createObjectURL, revokeObjectURL });
	}
});

test('a canvas, a PDF and a file too large to load show their dates and sizes only', () => {
	const binary = { data: new Uint8Array([0xff, 0xfe, 0]), size: 3 };
	for (const question of [
		{ key: 'Board.canvas' },
		{ here: binary, key: 'Paper.pdf', there: binary },
		{ here: side('a\0b'), key: 'data' },
		{ here: { size: 9_000_000 }, key: 'Long.md' },
	]) {
		const { all } = show(question);
		expect(all('.smart-sync-version-text')).toStrictEqual([]);
		expect(all('.smart-sync-version-detail')).toHaveLength(2);
		expect(all('p').at(-1)).toContain('can’t be compared');
	}
});
