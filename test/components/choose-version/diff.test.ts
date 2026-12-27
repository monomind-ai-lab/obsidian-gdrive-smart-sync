import { expect, test } from 'bun:test';
import comparePassages from '@/components/choose-version/diff';

const text = (pieces: Array<{ text: string }>) => pieces.map((piece) => piece.text).join('');
const changed = (pieces: Array<{ text: string; changed: boolean }>) =>
	pieces.filter((piece) => piece.changed).map((piece) => piece.text);

test('shows each difference with the lines around it, and marks the words', () => {
	const here = 'one\ntwo\nthree red apples\nfour\nfive\nsix\nseven\nend';
	const there = 'one\ntwo\nthree green apples\nfour\nfive\nsix\nseven\nfin';
	const passages = comparePassages(here, there) ?? [];
	expect(passages.map((passage) => text(passage.here))).toStrictEqual([
		'two\nthree red apples\nfour',
		'seven\nend',
	]);
	expect(passages.map((passage) => changed(passage.here))).toStrictEqual([['red'], ['end']]);
	expect(passages.map((passage) => changed(passage.there))).toStrictEqual([['green'], ['fin']]);
});

test('differences close to each other are one passage', () => {
	const passages = comparePassages('a\nb\nc\nd\ne', 'A\nb\nC\nd\ne') ?? [];
	expect(passages).toHaveLength(1);
	expect(text(passages[0].there)).toBe('A\nb\nC\nd');
	expect(changed(passages[0].there)).toStrictEqual(['A', 'C']);
});

test('lines that only one version has leave the lines around them on the other side', () => {
	const [passage] = comparePassages('a\nnew\nb', 'a\r\nb') ?? [];
	expect(text(passage.here)).toBe('a\nnew\nb');
	expect(text(passage.there)).toBe('a\nb');
	expect(changed(passage.there)).toStrictEqual([]);
});

test('texts that take too long to compare are marked whole, or not compared', () => {
	const words = (word: string) => `${word} `.repeat(2000);
	const [passage] = comparePassages(words('a'), words('b')) ?? [];
	expect(passage.here).toHaveLength(1);
	expect(passage.here[0].changed).toBe(true);
	expect(comparePassages('\n'.repeat(15_000), '\n'.repeat(15_000))).toBeUndefined();
	expect(comparePassages('same', 'same')).toStrictEqual([]);
});

test('empty lines around a difference are not shown', () => {
	const [passage] = comparePassages('top\n\nhere\n\nend', 'top\n\nthere\n\nend') ?? [];
	expect(text(passage.here)).toBe('here');
	expect(text(passage.there)).toBe('there');
});
