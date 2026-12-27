/** Markdown, which is merged word by word. */
export default function isMergeablePath(path: string): boolean {
	path = path.trim().toLowerCase();
	return path.endsWith('.md') || path.endsWith('.markdown');
}

/** Files whose last synced text is kept, so that two later edits can be combined. */
export const hasBaseText = (path: string) =>
	isMergeablePath(path) || path.trim().toLowerCase().endsWith('.canvas');
