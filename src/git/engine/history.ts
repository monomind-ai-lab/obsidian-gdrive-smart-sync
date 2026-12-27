// Finds out what a device already knows of the repository's changes, beyond its own records: they lag
// behind while Google Drive brings in other devices' edits, and are missing on a new device.
import type { Remote } from "./remote.ts";

/** How many commits are looked through. An older version is treated as unknown. */
const MAX_COMMITS = 100;
const AT_ONCE = 4;

/**
 * Last line of a commit made from a vault that another storage syncs. What such a commit holds reaches
 * the other devices through that storage, so in the repository it is nothing new to them.
 */
export const SHARED_TRAILER = "Vault: also synced by Google Drive";
const isShared = (message: string) => message.trimEnd().endsWith(`\n${SHARED_TRAILER}`);

/** One commit of a repository. `tree` is what `getCommitTree` answers for it. */
export interface PastCommit {
	sha: string;
	tree: string;
	message: string;
	/** Its first parent, if any. */
	parent?: string;
}

export interface Question {
	/** Repository path, and another spelling of it to look for. */
	path: string;
	alias?: string;
	/** The version here and in the head commit, if any. */
	here?: string;
	there?: string;
}

/** The version both sides had in common; null when the file is not in the repository on purpose. */
export type Answers = Map<string, string | null>;

/**
 * Looks each file up in the commits made since `since`, the last one this device synced with.
 * - The newest version from a vault that Google Drive syncs too is the common version: later ones in the
 *   repository were made there, and what differs here was made here.
 * - It is here exactly as it was in an earlier commit: that is the common version, and only the
 *   repository changed it. A version from before `since` doesn't count: going back to it is an edit.
 * Files without an answer changed on both sides, or are new here.
 */
export async function askHistory(remote: Remote, head: string, since: string | null | undefined, questions: Question[]): Promise<Answers> {
	const answers: Answers = new Map();
	if (!questions.length || head === since) return answers;
	const all = await remote.history(head, MAX_COMMITS);
	const bySha = new Map(all.map((c) => [c.sha, c]));
	const line: PastCommit[] = [];
	for (let c = bySha.get(head); c; c = c.parent ? bySha.get(c.parent) : undefined) {
		line.push(c);
		if (c.sha === since) break;
	}
	// How things were at `since` only tells what the commit after it changed, for the first rule.
	if (line.at(-1)?.sha === since && !line.some((c) => isShared(c.message))) line.pop();
	const open = new Map(questions.map((q) => [q.path, q]));
	const oldest = line.at(-1);
	/** The version of each file in the commit looked at last. */
	const states = new Map(questions.map((q) => [q.path, q.there]));
	for (let i = 1; i < line.length && open.size; i += AT_ONCE) {
		const batch = line.slice(i, i + AT_ONCE);
		const names = new Set([...open.values()].flatMap(({ alias, path }) => (alias ? [path, alias] : [path])));
		const versions = await Promise.all(batch.map((c) => remote.versionsAt(c.tree, names)));
		for (const [j, commit] of batch.entries()) {
			const after = line[i + j - 1];
			for (const [path, q] of open) {
				const then = versions[j].get(path) ?? (q.alias && versions[j].get(q.alias));
				const now = states.get(path);
				if (then === now) continue;
				// So the commit after this one is what gave the file its later state.
				if (isShared(after.message)) {
					answers.set(path, now ?? null);
					open.delete(path);
				} else if (then && then === q.here && commit.sha !== since) {
					answers.set(path, then);
					open.delete(path);
				} else states.set(path, then);
			}
		}
	}
	// What is left was already in the oldest commit, which made it when it has no parent.
	if (oldest && !oldest.parent && isShared(oldest.message)) for (const [path] of open) answers.set(path, states.get(path) ?? null);
	return answers;
}
