import type { DiffHunk } from '../diff3/onp';
import type { Word } from './words';
import Onp from '../diff3/onp';
import splitWords from './words';

export type MergeParams = {
	a: string;
	b: string;
	o: string;
};
/** Which side's text to take where both changed the same words. */
export type Preference = 'a' | 'b';

type Span = { start: number; end: number };
type Change = { side: Preference; o: Span; text: Span; added: Array<string> };
/** A part of the original with what each side made of it; `clash` when both changed it. */
type Part = { a: Span; b: Span; o: Span; from: Preference | 'both' | 'clash' };

const toChange =
	(side: Preference, items: Array<string>) =>
	({ file1: [start, length], file2: [at, added] }: DiffHunk): Change => ({
		added: items.slice(at, at + added),
		o: { end: start + length, start },
		side,
		text: { end: at + added, start: at },
	});

const isInsertion = ({ o }: Change) => o.start === o.end;
const isDeletion = ({ text }: Change) => text.start === text.end;
const isWord = (text: string) => /[\p{L}\p{N}]/u.test(text);
/** "B" became "A 2" on one side and "B 2" on the other: with both, it would read "A 2 2". */
const repeats = (x: Change, y: Change) =>
	x.added.some((text) => isWord(text) && y.added.includes(text));

/** Whether two changes are about the same place, and not just next to each other. */
function meets(group: Array<Change>, next: Change, isWords: boolean) {
	const end = Math.max(...group.map(({ o }) => o.end));
	if (next.o.start < end) return true;
	return (
		next.o.start === end &&
		group.some(
			(change) =>
				change.side !== next.side &&
				change.o.end === end &&
				((isInsertion(change) && isInsertion(next)) ||
					// Words added to words that the other side removed say nothing alone.
					(isWords &&
						((isInsertion(change) && isDeletion(next)) ||
							(isDeletion(change) && isInsertion(next)) ||
							repeats(change, next)))),
		)
	);
}

/** Compares both sides with the original, and pairs up what they changed. */
function* compare(
	{ a, b, o }: Record<'a' | 'b' | 'o', Array<string>>,
	isWords = false,
): Generator<Part> {
	const changes = [
		...new Onp(o, a).compose().map(toChange('a', a)),
		...new Onp(o, b).compose().map(toChange('b', b)),
	].toSorted((x, y) => x.o.start - y.o.start || x.o.end - y.o.end);
	const at = { a: 0, b: 0, o: 0 };
	const next = (length: { a: number; b: number; o: number }, from: Part['from']): Part => {
		const span = (side: 'a' | 'b' | 'o') => ({
			end: (at[side] += length[side]),
			start: at[side] - length[side],
		});
		return { a: span('a'), b: span('b'), from, o: span('o') };
	};
	while (changes.length) {
		const group = changes.splice(0, 1);
		while (changes.length && meets(group, changes[0], isWords))
			group.push(...changes.splice(0, 1));
		const { start } = group[0].o;
		const end = Math.max(...group.map((change) => change.o.end));
		const same = start - at.o;
		if (same) yield next({ a: same, b: same, o: same }, 'both');
		/** How long this part is on one side, with the words around its changes. */
		const lengthOf = (side: Preference) =>
			group
				.filter((change) => change.side === side)
				.reduce(
					(sum, { o: from, text }) =>
						sum + text.end - text.start - (from.end - from.start),
					end - start,
				);
		const sides = new Set(group.map(({ side }) => side));
		yield next(
			{ a: lengthOf('a'), b: lengthOf('b'), o: end - start },
			sides.size === 2 ? 'clash' : group[0].side,
		);
	}
	const rest = o.length - at.o;
	if (rest) yield next({ a: rest, b: rest, o: rest }, 'both');
}

const cut = <T>(items: Array<T>, { start, end }: Span) => items.slice(start, end);
const isBlank = (text: string) => !text.trim();

/** White space between two words. A difference in it alone is never worth a question. */
function judgeSpace(a: string, o: string, b: string) {
	if (o === b) return a;
	if (o === a) return b;
	return a.length >= b.length ? a : b;
}

type Merged = { clashes: number; text: string };

/** Merges a passage that both sides changed, word by word. */
function mergeWords({ a, b, o }: MergeParams, prefer: Preference): Merged {
	const words = { a: splitWords(a), b: splitWords(b), o: splitWords(o) };
	const keys = (side: 'a' | 'b' | 'o') => words[side].map(({ word }) => word);
	let clashes = 0;
	const result: Array<Word> = [];
	const take = (side: Preference, span: Span) => {
		// The space before a changed word comes from the side that changed it.
		const [before, last] = [words[side][span.start - 1], result.at(-1)];
		if (last && before) last.space = before.space;
		// Both sides began the line with a word of their own.
		else if (last && span.end > span.start) last.space ||= ' ';
		for (const { space, word } of cut(words[side], span)) result.push({ space, word });
	};
	for (const part of compare({ a: keys('a'), b: keys('b'), o: keys('o') }, true))
		if (part.from === 'both')
			for (let index = 0; index < part.o.end - part.o.start; index++) {
				const [mine, original, theirs] = (['a', 'o', 'b'] as const).map(
					(side) => words[side][part[side].start + index],
				);
				const space = judgeSpace(mine.space, original.space, theirs.space);
				result.push({ space, word: original.word });
			}
		else if (part.from === 'clash') {
			const [mine, theirs] = [cut(words.a, part.a), cut(words.b, part.b)];
			const same =
				mine.map(({ word }) => word).join(' ') === theirs.map(({ word }) => word).join(' ');
			// Also words that both added in one place: with both, the sentence makes no sense.
			if (!same) clashes += 1;
			take(prefer, part[prefer]);
		} else take(part.from, part[part.from]);

	return { clashes, text: result.map(({ space, word }) => word + space).join('') };
}

const FENCE = /^\s*(?:```|~~~|\$\$)/u;

/** Combines two edits of a text by line, and by word where both changed the same lines. */
export default function merge({ a, o, b }: MergeParams, prefer: Preference): Merged {
	const lines = { a: a.split('\n'), b: b.split('\n'), o: o.split('\n') };
	const result: Array<string> = [];
	let clashes = 0;
	let inCode = false;
	const add = (added: Array<string>) => {
		for (const line of added) if (FENCE.test(line)) inCode = !inCode;
		result.push(...added);
	};
	for (const part of compare(lines)) {
		const mine = cut(lines.a, part.a);
		const theirs = cut(lines.b, part.b);
		const original = cut(lines.o, part.o);
		const preferred = prefer === 'a' ? mine : theirs;
		if (part.from !== 'clash') {
			add(part.from === 'b' ? theirs : mine);
			continue;
		}
		if (mine.join('\n').trim() === theirs.join('\n').trim()) {
			add(mine.length >= theirs.length ? mine : theirs);
			continue;
		}
		if (original.every(isBlank)) {
			if (mine.every(isBlank)) add(theirs);
			else if (theirs.every(isBlank)) add(mine);
			else add(joinAdditions(mine, theirs));
			continue;
		}
		const isCode = inCode || [...mine, ...theirs].some((line) => FENCE.test(line));
		if (isCode || mine.every(isBlank) || theirs.every(isBlank)) {
			// Words merged into a line of code can break it, and a removed line has none.
			clashes += 1;
			add(preferred);
			continue;
		}
		const paired = mine.length === original.length && theirs.length === original.length;
		const passages = paired
			? original.map((line, index) => ({ a: mine[index], b: theirs[index], o: line }))
			: [{ a: mine.join('\n'), b: theirs.join('\n'), o: original.join('\n') }];
		const merged = passages.map((passage) => mergeWords(passage, prefer));
		for (const passage of merged) clashes += passage.clashes;
		add(merged.flatMap(({ text }) => text.split('\n')));
	}
	return { clashes, text: result.join('\n') };
}

/** Both sides added lines in one place, such as the end of a daily note: all of them stay. */
function joinAdditions(mine: Array<string>, theirs: Array<string>) {
	let start = 0;
	while (start < mine.length && start < theirs.length && mine[start] === theirs[start]) start++;
	let end = 0;
	const most = Math.min(mine.length, theirs.length) - start;
	while (end < most && mine.at(-1 - end) === theirs.at(-1 - end)) end++;
	const tail = mine.slice(mine.length - end);
	return [
		...mine.slice(0, mine.length - end),
		// An empty line that ended both additions also goes between them.
		...tail.slice(0, 1).filter(isBlank),
		...theirs.slice(start, theirs.length - end),
		...tail,
	];
}
