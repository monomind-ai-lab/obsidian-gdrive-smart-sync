// Turning the engine's plan and report into the tasks the dialogs, history and log show.

import { expect, test } from 'bun:test';
import type { Decision } from '@/git/engine/plan.ts';
import type { SyncReport } from '@/git/engine/sync.ts';
import { reportedChanges, toFailedInfo, toInfo, toPlannedChanges } from '@/git/plan-tasks';

const translate = (name: string) => `The ${name}`;
const sha = 'a'.repeat(40);

test('every kind of decision becomes one line, and a move is one line', () => {
	const decisions = [
		{ kind: 'upload', path: 'up.md', sha },
		{ kind: 'upload', path: 'new.md', renamedFrom: 'old.md', sha },
		{ kind: 'delete-remote', path: 'old.md', renamedTo: 'new.md' },
		{ kind: 'delete-remote', path: 'gone.md' },
		{ kind: 'download', path: 'down.md', sha },
		{ kind: 'delete-local', path: 'left.md' },
		{ from: 'a.md', kind: 'move-local', path: 'b.md', sha },
		{ base: sha, kind: 'conflict', local: sha, path: 'both.md', remote: sha },
		{ from: 'c.md', kind: 'rename-merge', path: 'd.md' },
	] as unknown as Array<Decision>;
	const planned = toPlannedChanges(decisions, translate);
	expect(planned.map((change) => [change.name as string, ...change.paths()])).toEqual([
		['upload', 'up.md'],
		['moveRemote', 'new.md', 'old.md'],
		['removeRemote', 'gone.md'],
		['download', 'down.md'],
		['removeLocal', 'left.md'],
		['moveLocal', 'b.md', 'a.md'],
		['resolveConflict', 'both.md'],
		['resolveConflict', 'd.md', 'c.md'],
	]);
	expect(planned[0].prettyName).toBe('The upload');
	expect(planned[0].exec()).toBeUndefined();
});

test('a report becomes one task per file, with failures apart', () => {
	const report = {
		conflictCopies: ['copy.md'],
		deletedLocal: ['left.md'],
		deletedRemote: ['gone.md'],
		downloaded: ['down.md'],
		failures: [
			{ decision: { kind: 'upload', path: 'up.md', sha }, error: 'Too large' },
			{ decision: { kind: 'delete-remote', path: 'x.md', renamedTo: 'y.md' }, error: 'No' },
		],
		merged: ['both.md'],
		renamed: ['a.md → b.md', 'c.md → d.md (with edits from Phone)', 'e.md → both.md'],
		uploaded: ['up.md', 'both.md', 'fine.md'],
	} as unknown as SyncReport;
	const { failures, tasks } = reportedChanges(report, translate);
	expect(tasks.map(({ key, name }) => `${name} ${key}`)).toEqual([
		'resolveConflict both.md',
		'resolveConflict copy.md',
		'moveRemote b.md',
		'moveRemote d.md',
		'download down.md',
		'removeLocal left.md',
		'upload fine.md',
		'removeRemote gone.md',
	]);
	expect(failures).toHaveLength(1);
	expect(toFailedInfo(failures[0].task, failures[0].error)).toEqual({
		error: 'Too large',
		isDir: false,
		key: 'up.md',
		name: 'upload',
		prettyName: 'The upload',
	});
	expect(toInfo(tasks[0])).toMatchObject({ key: 'both.md' });
});
