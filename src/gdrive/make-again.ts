import type { Fs } from '@/fs';
import { dirname } from '@/shared/path';
import { pipe } from '@/utils/pipe';
import type { DriveFile } from './api';
import type contents from './download';
import type KnownFiles from './known-files';
import { toFileStat } from './api';
import { isMarked } from './known-files';

/**
 * Makes a file again that somebody added to a folder while this device deleted it. The one in the
 * trash stays there: taking its folder out would bring back all that was deleted before it.
 */
export default async function makeAgain(
	fs: Fs,
	{ file: { id }, key }: { file: DriveFile; key: string },
	{
		open,
		known,
		log,
		mark,
	}: {
		open: (id: string) => ReturnType<typeof contents>;
		known: KnownFiles;
		log: (line: string) => void;
		mark: (file: DriveFile) => Promise<void>;
	},
): Promise<void> {
	// Listings run behind: the device that has the file may have sent it again by now.
	const file = await known.look(id);
	if (!file || isMarked(file) || file.explicitlyTrashed) return;
	const stat = toFileStat(key, file);
	// Something else has that name now. The device that has this version sorts that out.
	if (await fs.exists(key)) return;
	const missing: Array<string> = [];
	for (let folder = dirname(key); folder !== '/'; folder = dirname(folder)) {
		// oxlint-disable-next-line no-await-in-loop : from the lowest folder up.
		if (await fs.exists(folder)) break;
		missing.unshift(folder);
	}
	// oxlint-disable-next-line no-await-in-loop : a folder comes after the one it is in.
	for (const folder of missing) await fs.mkdir(folder, false);
	log(`\`${key}\` was added while its folder was deleted here. Making it again.`);
	const { read, stream } = open(id);
	const from = { read, readStream: () => stream(stat.size) } as Partial<Fs> as Fs;
	// Without an answer, it was deleted for good in the meantime.
	if ((await pipe({ from, key, stat, to: fs })) !== undefined) await mark(file);
}
