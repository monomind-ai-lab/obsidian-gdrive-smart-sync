import type { DriveFile, DriveFileList } from './api';
import { DRIVE_API, FILE_FIELDS, FOLDER_MIME, buildUrl } from './api';

export type Json = (url: string) => Promise<unknown>;
/** How many of the folders found so far were listed. */
export type ScanProgress = (listed: number, found: number) => void;

const PAGE_SIZE = 1000;
/** Folders asked for in one request. */
const FOLDERS_PER_QUERY = 50;
const CONCURRENT_QUERIES = 5;

async function listChildren(json: Json, folders: Array<string>): Promise<Array<DriveFile>> {
	const found: Array<DriveFile> = [];
	const parents = folders.map((id) => `'${id}' in parents`).join(' or ');
	let pageToken: string | undefined;
	do {
		const query: Record<string, string> = {
			fields: `nextPageToken,files(${FILE_FIELDS})`,
			pageSize: String(PAGE_SIZE),
			q: `${folders.length > 1 ? `(${parents})` : parents} and trashed = false`,
		};
		if (pageToken) query.pageToken = pageToken;
		const page = (await json(buildUrl(DRIVE_API, '/files', query))) as DriveFileList;
		found.push(...(page.files ?? []));
		pageToken = page.nextPageToken;
	} while (pageToken);
	if (found.length || folders.length === 1) return found;
	// Drive sometimes answers a query for several folders with nothing though they have
	// files (issuetracker.google.com/issues/149522397). Believed, that would read as
	// everything in them being deleted, so each folder is asked for alone.
	for (const folder of folders) found.push(...(await listChildren(json, [folder])));
	return found;
}

/**
 * Adds everything inside `folders` to `files`, one level of folders after another. Only these
 * folders are read: the rest of the account's Drive can be many times larger than the vault.
 */
export async function addContents(
	json: Json,
	files: Map<string, DriveFile>,
	folders: Array<string>,
	onProgress?: ScanProgress,
): Promise<void> {
	const queue = [...folders];
	let listed = 0;
	while (queue.length) {
		const batches: Array<Array<string>> = [];
		while (queue.length && batches.length < CONCURRENT_QUERIES)
			batches.push(queue.splice(0, FOLDERS_PER_QUERY));
		const pages = await Promise.all(batches.map((batch) => listChildren(json, batch)));
		for (const file of pages.flat()) {
			if (file.mimeType === FOLDER_MIME && !files.has(file.id)) queue.push(file.id);
			files.set(file.id, file);
		}
		listed += batches.flat().length;
		onProgress?.(listed, listed + queue.length);
	}
}
