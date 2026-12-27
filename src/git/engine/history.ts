// Finds what a device last had in common with the repository when it has no record of it: on its first
// sync, after its records were cleared, or when another sync tool brought the file in.
import type { Remote } from "./remote.ts";
import { pool } from "./util.ts";

/** How many commits are looked through. An older version is treated as unknown. */
const MAX_COMMITS = 100;

/**
 * Which of these files are here exactly as they were in an earlier commit, so that only the repository
 * changed them since. `wanted` holds the version here by repository path. Commits up to `since`, the
 * last one this device synced with, are left out: going back to a version from before it is an edit.
 */
export async function foundInHistory(remote: Remote, head: string, since: string | null | undefined, wanted: Map<string, string>): Promise<Set<string>> {
	const found = new Set<string>();
	if (!wanted.size || head === since) return found;
	const commits = await remote.history(head, MAX_COMMITS);
	const end = commits.findIndex((c) => c.sha === since);
	const trees = new Set((end < 0 ? commits : commits.slice(0, end)).filter((c) => c.sha !== head).map((c) => c.tree));
	const open = new Set(wanted.keys());
	await pool([...trees], 4, async (tree) => {
		if (!open.size) return;
		for (const [path, sha] of await remote.versionsAt(tree, open)) {
			if (wanted.get(path) !== sha) continue;
			found.add(path);
			open.delete(path);
		}
	});
	return found;
}
