import testDesk from '$/support/desk';
import testKit from '$/support/test-kit';
import { expect, test } from 'bun:test';
import type { BaseTask } from '@/sync';
import type { ConflictQuestion } from '@/sync/conflict-desk';
import createConflictDesk, { forgetOthers } from '@/sync/conflict-desk';

const { file, folder } = testKit;

const question = (key: string): ConflictQuestion => ({
	here: { size: 1 },
	key,
	merged: false,
	there: { size: 1 },
});
const saved = (version: string, by: 'backend' | 'engine' = 'backend') => ({
	by,
	strategy: 'smartMerge',
	version,
});

test('without the user, a file is put aside and saved for later', async () => {
	const { asked, desk, waiting } = testDesk({ waiting: { 'old.md': saved('1 1') } });
	expect(await desk.choose(question('new.md'), '1 2')).toBe('later');
	expect(asked).toStrictEqual([]);
	expect(desk.isHeld('new.md')).toBe(true);
	desk.settle();
	expect(waiting).toStrictEqual({ 'new.md': saved('1 2') });
});

test('questions come one at a time, and say whether more follow', async () => {
	const open: Array<() => void> = [];
	const { asked, desk } = testDesk({
		answer: () =>
			new Promise((resolve) => {
				open.push(() => resolve({ choice: 'here', forAll: false }));
			}),
	});
	const first = desk.choose(question('a.md'), 'v');
	const second = desk.choose(question('b.md'), 'v');
	await Bun.sleep(1);
	expect(asked.map(({ key, more }) => [key, more])).toStrictEqual([['a.md', true]]);
	open[0]();
	expect(await first).toBe('here');
	await Bun.sleep(1);
	expect(asked.map(({ key, more }) => [key, more])).toStrictEqual([
		['a.md', true],
		['b.md', false],
	]);
	open[1]();
	expect(await second).toBe('here');
	expect(desk.isHeld('a.md')).toBe(false);
});

test('one answer can go for every file, also those still being read', async () => {
	const { asked, desk } = testDesk({
		answer: () => ({ choice: 'both', forAll: true }),
		waiting: { 'a.md': saved('v'), 'b.md': saved('v') },
	});
	expect(await desk.choose(question('a.md'), 'v')).toBe('both');
	expect(asked[0].more).toBe(true);
	expect(await desk.choose(question('b.md'), 'v')).toBe('both');
	expect(asked).toHaveLength(1);
});

test('a cancelled question also cancels the ones behind it', async () => {
	let count = 0;
	const { desk } = testDesk({
		answer: () => {
			count += 1;
			return Promise.reject(new Error('cancelled'));
		},
	});
	const results = await Promise.allSettled(
		['a.md', 'b.md'].map((key) => desk.choose(question(key), 'v')),
	);
	expect(results.map(({ status }) => status)).toStrictEqual(['rejected', 'rejected']);
	expect(count).toBe(1);
});

const conflict = (key: string, uid = '1') =>
	({
		key,
		local: file(key, { uid }),
		name: 'resolveConflict',
		remote: file(key, { uid }),
	}) as BaseTask;

test('a file that still waits is left out, until a version or the strategy changes', () => {
	const waiting = {
		'edited.md': saved('0 1'),
		'other.md': saved('1 1', 'engine'),
		'same.md': saved('1 1'),
	};
	const tasks = [
		conflict('same.md'),
		conflict('edited.md'),
		conflict('other.md'),
		Object.assign(conflict('dir/'), { local: folder('dir/') }),
		{ key: 'same.md', name: 'upload' } as BaseTask,
	];
	const left = (desk: ReturnType<typeof testDesk>['desk']) =>
		desk.leaveWaiting(tasks).map(({ key, name }) => `${name} ${key}`);
	const { desk } = testDesk({ waiting });
	expect(left(desk)).toStrictEqual([
		'resolveConflict edited.md',
		'resolveConflict other.md',
		'resolveConflict dir/',
		'upload same.md',
	]);
	expect(desk.isHeld('same.md')).toBe(true);
	expect(desk.isKnown('same.md')).toBe(true);
	expect(desk.isKnown('other.md')).toBe(false);
	// Someone who came to choose gets to see all of them.
	const answer = () => ({ choice: 'later', forAll: false }) as const;
	expect(left(testDesk({ answer, waiting }).desk)).toHaveLength(5);
	const changed = createConflictDesk({
		ask: () => Promise.reject(new Error('never asked')),
		by: 'backend',
		isAsking: false,
		strategy: 'keepLocal',
		waiting,
	});
	expect(left(changed)).toHaveLength(5);
});

test('syncing one file leaves what waits elsewhere, and each sync settles its own', () => {
	const waiting = {
		'a.md': saved('v'),
		'b.md': saved('v'),
		'git.md': saved('v', 'engine'),
	};
	testDesk({ waiting }).desk.settle('a.md');
	expect(Object.keys(waiting)).toStrictEqual(['b.md', 'git.md']);
	testDesk({ waiting }).desk.settle();
	expect(Object.keys(waiting)).toStrictEqual(['git.md']);
	forgetOthers(waiting, { backend: true, engine: false });
	expect(waiting).toStrictEqual({} as never);
});
