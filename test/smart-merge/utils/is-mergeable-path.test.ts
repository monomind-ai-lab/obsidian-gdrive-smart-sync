import { expect, test } from 'bun:test';
import isMergeablePath, { hasBaseText } from '@/smart-merge/utils/is-mergeable-path';

test('mergeable path detection should accept markdown extensions', () => {
	expect(isMergeablePath(' note.md ')).toBe(true);
	expect(isMergeablePath('folder/NOTE.MARKDOWN')).toBe(true);
	expect(isMergeablePath('folder/note.txt')).toBe(false);
});

test('a canvas has a text to remember, but not one to merge word by word', () => {
	expect(isMergeablePath('board.canvas')).toBe(false);
	expect(hasBaseText('board.canvas')).toBe(true);
	expect(hasBaseText('note.md')).toBe(true);
	expect(hasBaseText('image.png')).toBe(false);
});
