// Combines two versions of a text file. Used by both syncs, so a note merges the same way
// whether the other edit came through Google Drive or through a Git host.

import { merge3 } from '@/git/engine/merge.ts';
import { mergeFrontmatter, smartMerge, splitFrontmatter } from '@/git/engine/smartmerge.ts';
import type { MergeParams } from './utils/merge';
import isMergeablePath from './utils/is-mergeable-path';
import merge from './utils/merge';

/**
 * One text with both edits, or two that differ only where the edits clash: `a` with this
 * side's words there, `b` with the other's. `merged` is false when nothing could be combined.
 */
export type Combined =
	| { text: string; merged?: undefined }
	| { a: string; b: string; merged: boolean };

/** Properties that other plugins set on every edit, so they differ whenever both sides changed. */
const STAMP_KEY =
	/^(?:(?:date|time|last)[-_ ]?)?(?:updated|modified|edited|mtime)(?:[-_ ]?(?:at|on|date|time))?$/iu;
const STAMP_LINE = /^(?<key>[^\s:#-][^:]*):[ \t]+(?<value>\S.*?)[ \t]*$/u;

const labels = { local: '', remote: '' };
const unix = (text: string) => text.replaceAll('\r\n', '\n');

/** The "last modified" lines of some properties, by key, with the time each one holds. */
function stamps(properties: string) {
	const found = new Map<string, { line: string; time: number }>();
	for (const line of properties.split(/\r?\n/u)) {
		const { key = '', value = '' } = STAMP_LINE.exec(line)?.groups ?? {};
		if (!STAMP_KEY.test(key.trim())) continue;
		const bare = value.replaceAll(/["']/gu, '');
		const time = /^\d{4}-\d{2}-\d{2}/u.test(bare) ? Date.parse(bare) : Number(bare);
		if (Number.isFinite(time)) found.set(key.trim(), { line, time });
	}
	return found;
}

/** Gives both sides the later of two "last modified" times, so they no longer clash. */
function alignStamps(a: string, b: string) {
	const inB = stamps(b);
	for (const [key, mine] of stamps(a)) {
		const other = inB.get(key);
		if (!other || other.line === mine.line) continue;
		const { line } = mine.time >= other.time ? mine : other;
		a = a.replace(mine.line, () => line);
		b = b.replace(other.line, () => line);
	}
	return { a, b };
}

/** Properties are merged by name; mixing the words of two values would make up a third. */
function combineProperties(o: string, a: string, b: string): Combined {
	const aligned = alignStamps(a, b);
	const byName = mergeFrontmatter(o, aligned.a, aligned.b);
	if (byName !== null) return { text: byName };
	const byLine = merge3(o, aligned.a, aligned.b, labels);
	return byLine?.clean ? { text: byLine.text } : { ...aligned, merged: false };
}

function combineMarkdown({ a, b, o }: MergeParams): Combined {
	const [docA, docB, docO] = [a, b, o].map((text) => splitFrontmatter(text));
	const properties = combineProperties(docO.fm ?? '', docA.fm ?? '', docB.fm ?? '');
	const texts = { a: docA.body, b: docB.body, o: docO.body };
	const bodyA = merge(texts, 'a');
	const eol = a.includes('\r\n') ? '\r\n' : '\n';
	const join = (fm: string, body: string) =>
		fm.trim() ? `---${eol}${fm}---${eol}${body}` : body;
	if ('text' in properties && !bodyA.clashes) return { text: join(properties.text, bodyA.text) };
	const fm = 'text' in properties ? { a: properties.text, b: properties.text } : properties;
	return {
		a: join(fm.a, bodyA.text),
		b: join(fm.b, merge(texts, 'b').text),
		merged: true,
	};
}

/** `o` is the version both edits started from; without it nothing can be told apart. */
export default function combine(
	path: string,
	{ a, b, o }: Omit<MergeParams, 'o'> & { o?: string },
): Combined {
	// The same text with other line endings is the same text.
	if (unix(a) === unix(b)) return { text: b };
	if (o === undefined) return { a, b, merged: false };
	if (a === o) return { text: b };
	if (b === o) return { text: a };
	// Half of an emptied note helps nobody, and a failed write also leaves one.
	if (!a.trim() || !b.trim()) return { a, b, merged: false };
	if (isMergeablePath(path)) return combineMarkdown({ a, b, o });
	const merged = smartMerge(path, o, a, b) ?? merge3(o, a, b, labels);
	return merged?.clean ? { text: merged.text } : { a, b, merged: false };
}
