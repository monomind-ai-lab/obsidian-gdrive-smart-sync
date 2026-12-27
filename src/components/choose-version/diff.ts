import Onp from '@/smart-merge/diff3/onp';

export type Piece = { text: string; changed: boolean };
/** One place where the versions differ, with the lines around it. */
export type Passage = { here: Array<Piece>; there: Array<Piece> };

/** Lines shown before and after a difference, so it can be found in the note. */
const CONTEXT = 1;
/** Comparing takes longer the more differs; past these sizes it could freeze a phone. */
const MAX_LINES = 20_000;
const MAX_WORDS = 3000;

type Range = [start: number, length: number];
const cut = <T>(items: Array<T>, [start, length]: Range) => items.slice(start, start + length);

/** Marks the words that differ, since a whole paragraph is often a single line. */
function compareWords(here: string, there: string): Passage {
	const a = here.match(/\s+|\S+/gu) ?? [];
	const b = there.match(/\s+|\S+/gu) ?? [];
	if (!a.length || !b.length || a.length + b.length > MAX_WORDS)
		return { here: [{ changed: true, text: here }], there: [{ changed: true, text: there }] };
	const passage: Passage = { here: [], there: [] };
	let atA = 0;
	let atB = 0;
	const add = (pieces: Array<Piece>, words: Array<string>, changed: boolean) => {
		if (words.length) pieces.push({ changed, text: words.join('') });
	};
	for (const { file1, file2 } of new Onp(a, b).compose()) {
		add(passage.here, a.slice(atA, file1[0]), false);
		add(passage.there, b.slice(atB, file2[0]), false);
		add(passage.here, cut(a, file1), true);
		add(passage.there, cut(b, file2), true);
		atA = file1[0] + file1[1];
		atB = file2[0] + file2[1];
	}
	add(passage.here, a.slice(atA), false);
	add(passage.there, b.slice(atB), false);
	return passage;
}

/** The passages where two texts differ; undefined when they are too long to compare. */
export default function comparePassages(here: string, there: string): Array<Passage> | undefined {
	const [a, b] = [here, there].map((text) => text.replaceAll('\r\n', '\n').split('\n'));
	if (a.length + b.length > MAX_LINES) return;
	const joined: Array<{ here: Range; there: Range }> = [];
	for (const { file1, file2 } of new Onp(a, b).compose()) {
		const last = joined.at(-1);
		// Differences whose surroundings touch are read as one.
		if (last && file1[0] - (last.here[0] + last.here[1]) <= CONTEXT * 2) {
			last.here[1] = file1[0] + file1[1] - last.here[0];
			last.there[1] = file2[0] + file2[1] - last.there[0];
		} else joined.push({ here: [...file1], there: [...file2] });
	}
	return joined.map((range) => {
		const lines = (all: Array<string>, start: number, end: number) =>
			all.slice(Math.max(0, start), end).join('\n');
		const [start, length] = range.here;
		const before = lines(a, start - CONTEXT, start);
		const after = lines(a, start + length, start + length + CONTEXT);
		const passage = compareWords(cut(a, range.here).join('\n'), cut(b, range.there).join('\n'));
		const surround = (pieces: Array<Piece>, isEmpty: boolean) => [
			...(before.trim() ? [{ changed: false, text: `${before}\n` }] : []),
			...(isEmpty ? [] : pieces),
			...(after.trim() ? [{ changed: false, text: isEmpty ? after : `\n${after}` }] : []),
		];
		return {
			here: surround(passage.here, range.here[1] === 0),
			there: surround(passage.there, range.there[1] === 0),
		};
	});
}
