// A note renamed on one device while it was edited on another stays one note.

import type { MemoryFs } from '$/support/memory-fs';
import { memoryFs, memoryRecords } from '$/support/memory-fs';
import { expect, test } from 'bun:test';
import type { BaseTask, TaskFactory, TaskNames, TaskOptions } from '@/sync';
import type { RecordStat, Stat, StatsMap } from '@/types';
import { bidirectionalDecider, taskMap } from '@/sync';
import followRenames from '@/sync/utils/follow-renames';

function setup(synced: Record<string, string>) {
	const local = memoryFs('local', synced);
	const remote = memoryFs('remote', synced);
	const initial: Record<string, RecordStat> = {};
	for (const key of Object.keys(synced))
		initial[key] = {
			isDir: false,
			local: local.files.get(key)?.uid ?? '',
			remote: remote.files.get(key)?.uid ?? '',
		};
	const records = memoryRecords(initial);
	const statsOf = async ({ fs }: MemoryFs): Promise<StatsMap> => {
		const list: Array<Stat> = await fs.list('/', () => 'include');
		return new Map(list.map((stat) => [stat.key, stat]));
	};
	const plan = async () => {
		const [localStats, remoteStats] = await Promise.all([statsOf(local), statsOf(remote)]);
		const taskFactory = ((name: TaskNames, options: TaskOptions) =>
			new taskMap[name]({
				...options,
				localFs: local.fs,
				record: records.store,
				remoteFs: remote.fs,
			} as never)) as TaskFactory;
		const stats = { localStats, records: new Map(records.values), remoteStats };
		const tasks = bidirectionalDecider({
			...stats,
			logger: () => {},
			sameSizeDifferences: new Set(),
			taskFactory,
		} as never);
		return followRenames(tasks, (name) => `translated:${name}`, stats);
	};
	return { local, plan, records, remote };
}

const names = (tasks: Array<BaseTask>) => tasks.map(({ key, name }) => `${name} ${key}`).toSorted();
const run = async (tasks: Array<BaseTask>) => {
	for (const task of tasks) await task.exec(); // oxlint-disable-line no-await-in-loop : as planned
};

test('renamed on Drive and edited here: the edit goes up under the new name', async () => {
	const { local, plan, records, remote } = setup({ 'old.md': 'text' });
	remote.rename('old.md', 'new.md');
	local.put('old.md', 'edited');
	const tasks = await plan();
	expect(names(tasks)).toStrictEqual(['moveLocal new.md']);
	expect(tasks[0].prettyName).toBe('translated:moveLocal');
	await run(tasks);
	for (const side of [local, remote]) {
		expect([...side.files.keys()]).toStrictEqual(['new.md']);
		expect(side.text('new.md')).toBe('edited');
	}
	expect([...records.values.keys()]).toStrictEqual(['new.md']);
	expect(records.values.get('new.md')).toMatchObject({
		remote: remote.files.get('new.md')?.uid ?? '',
	});
	expect(await plan()).toStrictEqual([]);
});

test('renamed here and edited on Drive: the edit comes down under the new name', async () => {
	const { local, plan, records, remote } = setup({ 'old.md': 'text' });
	local.rename('old.md', 'new.md');
	remote.put('old.md', 'edited');
	const tasks = await plan();
	expect(names(tasks)).toStrictEqual(['moveRemote new.md']);
	await run(tasks);
	for (const side of [local, remote]) {
		expect([...side.files.keys()]).toStrictEqual(['new.md']);
		expect(side.text('new.md')).toBe('edited');
	}
	expect([...records.values.keys()]).toStrictEqual(['new.md']);
	expect(await plan()).toStrictEqual([]);
});

test('a copy is not a rename', async () => {
	const { local, plan, remote } = setup({ 'old.md': 'text' });
	const entry = remote.files.get('old.md');
	if (entry) remote.files.set('copy.md', { ...entry });
	local.put('old.md', 'edited');
	expect(names(await plan())).toStrictEqual(['download copy.md', 'upload old.md']);
});

test('two new files with the same content are not guessed at', async () => {
	const { local, plan, remote } = setup({ 'old.md': 'text' });
	const entry = remote.files.get('old.md');
	remote.files.clear();
	if (entry) for (const key of ['x.md', 'y.md']) remote.files.set(key, { ...entry });
	local.put('old.md', 'edited');
	expect(names(await plan())).toStrictEqual(['download x.md', 'download y.md', 'upload old.md']);
});
