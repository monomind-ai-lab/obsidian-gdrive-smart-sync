import type { App } from 'obsidian';
import type { ConflictDesk, ConflictSide } from '@/sync/conflict-desk';
import { textToUint8Array, toUint8Array } from '@/shared/binary';
import combine from '@/smart-merge/combine';
import type { ConflictChoice, ConflictInfo } from './engine/types.ts';

const ENGINE_CHOICES = {
	both: 'keep-both',
	here: 'local',
	later: 'later',
	there: 'remote',
} as const;

/**
 * Answers the engine about a file changed on both sides: both edits combined when they do not
 * clash, or else what the user chooses.
 */
export default function answerConflicts(app: App, desk: ConflictDesk, service: string) {
	// The engine starts over when the repository changed meanwhile, and asks again.
	const answers = new Map<string, ConflictChoice>();
	const answer = async (info: ConflictInfo): Promise<ConflictChoice> => {
		const { baseText, localData, localText, path, remoteData, remoteText, version } = info;
		const combined =
			localText !== null && remoteText !== null
				? combine(path, { a: localText, b: remoteText, o: baseText })
				: undefined;
		if (combined && 'text' in combined) return { custom: combined.text };
		const merged = combined?.merged ? combined : undefined;
		const side = (data: ArrayBuffer, text?: string): ConflictSide => ({
			data: text === undefined ? toUint8Array(data) : textToUint8Array(text),
			size: data.byteLength,
		});
		const stat = await app.vault.adapter.stat(path);
		const choice = await desk.choose(
			{
				here: { ...side(localData, merged?.a), mtime: stat?.mtime },
				key: path,
				merged: Boolean(merged),
				service,
				there: side(remoteData, merged?.b),
			},
			version,
		);
		if (merged && choice === 'here') return { custom: merged.a };
		if (merged && choice === 'there') return { custom: merged.b };
		return ENGINE_CHOICES[choice];
	};
	return async (info: ConflictInfo): Promise<ConflictChoice> => {
		const id = `${info.path} ${info.version}`;
		const known = answers.get(id) ?? (await answer(info));
		answers.set(id, known);
		return known;
	};
}
