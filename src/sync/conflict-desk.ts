import type { Binary } from '@/types';
import type { BaseTask } from './tasks/interface';

/** Who found a conflict: the storage backend's sync, or an engine such as GitHub's. */
type Finder = 'backend' | 'engine';

/**
 * Files changed on both sides that wait for the user, by key. The version tells whether they are
 * still the two versions that were compared. Device-local.
 */
export type WaitingConflicts = Record<string, { by: Finder; strategy: string; version: string }>;

/** One version of a file, as shown to the user. Without data it is too large to show. */
export type ConflictSide = { data?: Binary; mtime?: number; size: number };

export type ConflictQuestion = {
	key: string;
	/** The other side's name, such as GitHub; the storage backend when left out. */
	service?: string;
	here: ConflictSide;
	there: ConflictSide;
	/** Both versions already hold every edit that does not clash. */
	merged: boolean;
};

export type ConflictChoice = 'here' | 'there' | 'both' | 'later';
export type ConflictAnswer = { choice: ConflictChoice; forAll: boolean };

export type ConflictDesk = {
	/** Asks the user, one file at a time, or puts the file aside when nobody is there to ask. */
	choose: (question: ConflictQuestion, version: string) => Promise<ConflictChoice>;
	/** Puts a file aside for the user without asking. */
	hold: (key: string, version: string) => void;
	isHeld: (key: string) => boolean;
	/** Whether the file waited when this sync started. */
	isKnown: (key: string) => boolean;
	/** True for a file already put aside with these two versions, which need not be read again. */
	stillWaits: (key: string, version: string) => boolean;
	/** The tasks without the conflicts that still wait. */
	leaveWaiting: (tasks: Array<BaseTask>) => Array<BaseTask>;
	/** Files the other sync put aside. */
	waitingElsewhere: () => Array<string>;
	/** Saves what waits now; `only` when just that file was looked at. */
	settle: (only?: string) => void;
};

export const conflictVersion = (local: string, remote: string) => `${local} ${remote}`;

/** Drops what waits for a sync that is switched off, and will never look at it again. */
export function forgetOthers(waiting: WaitingConflicts, active: Record<Finder, boolean>) {
	for (const [key, { by }] of Object.entries(waiting)) if (!active[by]) delete waiting[key];
}

export default function createConflictDesk({
	ask,
	by,
	isAsking,
	strategy,
	waiting,
}: {
	ask: (question: ConflictQuestion & { more: boolean }) => Promise<ConflictAnswer>;
	by: Finder;
	/** The user started this sync to choose. Any other sync never stops for a question. */
	isAsking: boolean;
	/** Another strategy may settle what this one could not. */
	strategy: string;
	waiting: WaitingConflicts;
}): ConflictDesk {
	const held = new Map<string, string>();
	const known = new Set(Object.keys(waiting).filter((key) => waiting[key].by === by));
	let turn: Promise<unknown> = Promise.resolve();
	let queued = 0;
	let forAll: ConflictChoice | undefined;

	const hold = (key: string, version: string) => void held.set(key, version);
	const stillWaits = (key: string, version: string) => {
		const saved = waiting[key];
		if (
			isAsking ||
			saved?.by !== by ||
			saved.version !== version ||
			saved.strategy !== strategy
		)
			return false;
		hold(key, version);
		return true;
	};
	const answer = async (question: ConflictQuestion) => {
		known.delete(question.key);
		queued -= 1;
		if (forAll) return forAll;
		const reply = await ask({ ...question, more: queued > 0 || known.size > 0 });
		if (reply.forAll) forAll = reply.choice;
		return reply.choice;
	};

	return {
		choose: async (question, version) => {
			let choice: ConflictChoice = 'later';
			if (isAsking) {
				queued += 1;
				// A cancelled question also cancels the ones behind it.
				const mine = turn.then(() => answer(question));
				turn = mine;
				choice = await mine;
			}
			if (choice === 'later') hold(question.key, version);
			return choice;
		},
		hold,
		isHeld: (key) => held.has(key),
		isKnown: (key) => waiting[key]?.by === by,
		leaveWaiting: (tasks) =>
			tasks.filter(({ key, local, name, remote }) => {
				if (name !== 'resolveConflict' || !local || !remote) return true;
				if (local.isDir || remote.isDir) return true;
				return !stillWaits(key, conflictVersion(local.uid, remote.uid));
			}),
		settle: (only) => {
			for (const [key, saved] of Object.entries(waiting))
				if (saved.by === by && (only === undefined || only === key)) delete waiting[key];
			for (const [key, version] of held) waiting[key] = { by, strategy, version };
		},
		stillWaits,
		waitingElsewhere: () => Object.keys(waiting).filter((key) => waiting[key].by !== by),
	};
}
