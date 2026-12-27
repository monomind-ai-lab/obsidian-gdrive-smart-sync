const HIRAGANA_KATAKANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN_RE = /\p{Script=Han}/u;
const PROBES: Array<[RegExp, string]> = [
	[/\p{Script=Thai}/u, 'th'],
	[/\p{Script=Lao}/u, 'lo'],
	[/\p{Script=Khmer}/u, 'km'],
	[/\p{Script=Myanmar}/u, 'my'],
	[/\p{Script=Tibetan}/u, 'bo'],
];
const SPACED_PATTERN =
	/[\p{L}\p{N}\p{M}]+(?:['’\u02BC\-–][\p{L}\p{N}\p{M}]+)*|[^\p{L}\p{N}\p{M}\s]+|\s+/gu;

const segmenterCache = new Map<string, Intl.Segmenter>();
function getSegmenter(locale: string): Intl.Segmenter {
	let segmenter = segmenterCache.get(locale);
	if (!segmenter) {
		segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
		segmenterCache.set(locale, segmenter);
	}
	return segmenter;
}

function detectScript(text: string): { locale: string; noSpace: boolean } {
	if (HIRAGANA_KATAKANA_RE.test(text)) return { locale: 'ja', noSpace: true };
	for (const [re, locale] of PROBES) if (re.test(text)) return { locale, noSpace: true };
	if (HAN_RE.test(text)) return { locale: 'zh', noSpace: true };
	return { locale: 'en', noSpace: false };
}

/** A word, or a run of punctuation, with the white space after it. */
export type Word = { word: string; space: string };

/**
 * Splits a text into words, also for languages that write without spaces. Joined again they
 * give the same text. An indent stays with its first word, because it means something.
 */
export default function splitWords(text: string): Array<Word> {
	const { locale, noSpace } = detectScript(text);
	const pieces = noSpace
		? Array.from(getSegmenter(locale).segment(text), ({ segment }) => segment)
		: (text.match(SPACED_PATTERN) ?? []);
	const words: Array<Word> = [];
	let indent = '';
	for (const piece of pieces) {
		const last = words.at(-1);
		if (piece.trim()) {
			words.push({ space: '', word: indent + piece });
			indent = '';
		} else if (last) last.space += piece;
		else indent += piece;
	}
	if (indent) words.push({ space: '', word: indent });
	return words;
}
