import { expect, test } from 'bun:test';
import type { DriveFile } from '@/gdrive/api';
import { FOLDER_MIME } from '@/gdrive/api';
import { addContents } from '@/gdrive/tree';

const folder = (id: string, parent: string): DriveFile => ({
	id,
	mimeType: FOLDER_MIME,
	name: id,
	parents: [parent],
});
const note = (id: string, parent: string): DriveFile => ({
	id,
	mimeType: 'text/markdown',
	name: `${id}.md`,
	parents: [parent],
});

/** Answers queries by parent, as Drive does; `empty` can make it answer with nothing. */
function drive(all: Array<DriveFile>, empty: (parents: Array<string>) => boolean = () => false) {
	const asked: Array<Array<string>> = [];
	const json = (url: string) => {
		const query = new URL(url).searchParams.get('q') ?? '';
		const parents = [...query.matchAll(/'(?<id>[^']+)' in parents/gu)].map(
			({ groups }) => groups?.id ?? '',
		);
		asked.push(parents);
		const files = empty(parents)
			? []
			: all.filter((file) => parents.includes(file.parents?.[0] ?? ''));
		return Promise.resolve({ files });
	};
	return { asked, json };
}

async function list(json: (url: string) => Promise<unknown>, root = 'vault') {
	const files = new Map<string, DriveFile>();
	const progress: Array<string> = [];
	await addContents(json, files, [root], {
		onProgress: (listed, found) => progress.push(`${listed}/${found}`),
	});
	return { ids: [...files.keys()].toSorted(), progress };
}

test('only the given folder is read, however much else is on Drive', async () => {
	const elsewhere = Array.from({ length: 5000 }, (_, index) => note(`other-${index}`, 'photos'));
	const { asked, json } = drive([
		...elsewhere,
		folder('photos', 'top'),
		note('a', 'vault'),
		folder('work', 'vault'),
		folder('trips', 'vault'),
		note('b', 'work'),
		folder('deep', 'trips'),
		note('c', 'deep'),
	]);
	const { ids, progress } = await list(json);
	expect(ids).toStrictEqual(['a', 'b', 'c', 'deep', 'trips', 'work']);
	expect(asked).toStrictEqual([['vault'], ['work', 'trips'], ['deep']]);
	expect(progress).toStrictEqual(['1/3', '3/4', '4/4']);
});

test('many folders share requests', async () => {
	const folders = Array.from({ length: 320 }, (_, index) => folder(`f${index}`, 'vault'));
	const notes = folders.map(({ id }) => note(`in-${id}`, id));
	const { asked, json } = drive([...folders, ...notes]);
	expect((await list(json)).ids).toHaveLength(640);
	expect(asked.map((parents) => parents.length)).toStrictEqual([1, 50, 50, 50, 50, 50, 50, 20]);
});

test('an empty answer for several folders is not believed: each is asked for alone', async () => {
	const { asked, json } = drive(
		[folder('x', 'vault'), folder('y', 'vault'), note('a', 'x'), note('b', 'y')],
		(parents) => parents.length > 1,
	);
	expect((await list(json)).ids).toStrictEqual(['a', 'b', 'x', 'y']);
	expect(asked).toStrictEqual([['vault'], ['x', 'y'], ['x'], ['y']]);
});

test('an empty folder is asked for once', async () => {
	const { asked, json } = drive([]);
	expect((await list(json)).ids).toStrictEqual([]);
	expect(asked).toHaveLength(1);
});
