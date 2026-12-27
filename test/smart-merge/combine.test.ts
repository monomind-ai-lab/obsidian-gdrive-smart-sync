import { expect, test } from 'bun:test';
import combine from '@/smart-merge/combine';

const note = (properties: string, body = 'Text\n') => `---\n${properties}\n---\n${body}`;

test('one-sided and equal edits need no merge', () => {
	expect(combine('a.md', { a: 'x\r\ny', b: 'x\ny' })).toStrictEqual({ text: 'x\ny' });
	expect(combine('a.md', { a: 'o', b: 'new', o: 'o' })).toStrictEqual({ text: 'new' });
	expect(combine('a.md', { a: 'new', b: 'o', o: 'o' })).toStrictEqual({ text: 'new' });
});

test('without a common version nothing can be combined', () => {
	expect(combine('a.md', { a: 'x', b: 'y' })).toStrictEqual({ a: 'x', b: 'y', merged: false });
});

test('properties merge by name, next to a merged text', () => {
	const o = note('tags: a\nstatus: open', 'One\n\nTwo\n');
	const a = note('tags: a\nstatus: done', 'One!\n\nTwo\n');
	const b = note('tags: b\nstatus: open', 'One\n\nTwo!\n');
	expect(combine('a.md', { a, b, o })).toStrictEqual({
		text: note('tags: b\nstatus: done', 'One!\n\nTwo!\n'),
	});
});

test('a "last modified" property takes the later time instead of clashing', () => {
	const at = (time: string, body: string) => note(`title: T\nupdated: ${time}`, body);
	const o = at('2026-12-01T10:00:00', 'One\n\nTwo\n');
	const a = at('2026-12-02T10:00:00', 'One!\n\nTwo\n');
	const b = at('2026-12-03T10:00:00', 'One\n\nTwo!\n');
	const text = at('2026-12-03T10:00:00', 'One!\n\nTwo!\n');
	expect(combine('a.md', { a, b, o })).toStrictEqual({ text });
	expect(combine('a.md', { a: b, b: a, o })).toStrictEqual({ text });

	const unix = (time: number, body: string) => note(`date-modified: ${time}`, body);
	expect(
		combine('a.md', {
			a: unix(30, 'A\n\nb\n'),
			b: unix(20, 'a\n\nB\n'),
			o: unix(1, 'a\n\nb\n'),
		}),
	).toStrictEqual({ text: unix(30, 'A\n\nB\n') });
});

test('a property with two new values clashes whole, and is never mixed', () => {
	const o = note('due: 2026-01-01', 'One\n\nTwo\n');
	const a = note('due: 2026-02-02', 'One!\n\nTwo\n');
	const b = note('due: 2026-03-03', 'One\n\nTwo!\n');
	expect(combine('a.md', { a, b, o })).toStrictEqual({
		a: note('due: 2026-02-02', 'One!\n\nTwo!\n'),
		b: note('due: 2026-03-03', 'One!\n\nTwo!\n'),
		merged: true,
	});
});

test('a canvas merges by its cards, and a clash there leaves both versions whole', () => {
	const canvas = (cards: Record<string, string>) =>
		JSON.stringify({
			edges: [],
			nodes: Object.entries(cards).map(([id, text]) => ({ id, text, type: 'text' })),
		});
	const o = canvas({ a: 'one', b: 'two' });
	const merged = combine('b.canvas', {
		a: canvas({ a: 'one!', b: 'two' }),
		b: canvas({ a: 'one', b: 'two!' }),
		o,
	});
	expect(JSON.parse(('text' in merged && merged.text) as string)).toStrictEqual(
		JSON.parse(canvas({ a: 'one!', b: 'two!' })),
	);
	const [a, b] = [canvas({ a: 'x', b: 'two' }), canvas({ a: 'y', b: 'two' })];
	expect(combine('b.canvas', { a, b, o })).toStrictEqual({ a, b, merged: false });
});

test('other text files merge by line', () => {
	const o = '1\n2\n3\n4\n5\n';
	expect(combine('a.txt', { a: 'A\n2\n3\n4\n5\n', b: '1\n2\n3\n4\nB\n', o })).toStrictEqual({
		text: 'A\n2\n3\n4\nB\n',
	});
});
