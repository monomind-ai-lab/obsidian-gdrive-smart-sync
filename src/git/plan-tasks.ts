import type { FailedTaskInfo, TaskInfo } from '@/modules/sync';
import type { BaseTaskOptions, TaskNames } from '@/sync/tasks/interface';
import { BaseTask } from '@/sync/tasks/interface';
import type { Decision } from './engine/plan.ts';
import type { SyncReport } from './engine/sync.ts';

type Translate = (name: TaskNames) => string;
type Change = { name: TaskNames; key: string; oldKey?: string };

/** One line of a plan. The engine makes every change itself, so running it does nothing. */
export class PlannedChange extends BaseTask {
	declare readonly options: BaseTaskOptions & { key: string; oldKey?: string };

	constructor({ name, ...options }: Change, translate: Translate) {
		super(options as BaseTaskOptions & { key: string }, name);
		this.prettyName = translate(name);
	}

	// oxlint-disable-next-line class-methods-use-this no-empty-function : nothing is left to do.
	exec() {}

	/** Every path the change touches: a move also leaves its old one. */
	readonly paths = () => [this.key, this.options.oldKey].filter((path) => path !== undefined);
}

function toChange(decision: Decision): Change | undefined {
	const { kind, path } = decision;
	switch (kind) {
		case 'upload': {
			return decision.renamedFrom
				? { key: path, name: 'moveRemote', oldKey: decision.renamedFrom }
				: { key: path, name: 'upload' };
		}
		case 'download': {
			return { key: path, name: 'download' };
		}
		case 'delete-local': {
			return { key: path, name: 'removeLocal' };
		}
		case 'delete-remote': {
			// The other half of a move, which the upload stands for.
			return decision.renamedTo ? undefined : { key: path, name: 'removeRemote' };
		}
		case 'move-local': {
			return { key: path, name: 'moveLocal', oldKey: decision.from };
		}
		case 'conflict': {
			return { key: path, name: 'resolveConflict' };
		}
		case 'adopt-remote-edit':
		case 'rename-merge': {
			return { key: path, name: 'resolveConflict', oldKey: decision.from };
		}
	}
}

/** The engine's plan as tasks, for the review and preview dialogs. */
export const toPlannedChanges = (decisions: Array<Decision>, translate: Translate) =>
	decisions
		.map(toChange)
		.filter((change) => change !== undefined)
		.map((change) => new PlannedChange(change, translate));

/** What a sync did, as the task events the progress, history and log are built from. */
export function reportedChanges(report: SyncReport, translate: Translate) {
	const changes = new Map<string, Change>();
	const add = (name: TaskNames, keys: Array<string>) => {
		for (const key of keys) if (!changes.has(key)) changes.set(key, { key, name });
	};
	add('resolveConflict', [...report.merged, ...report.conflictCopies]);
	for (const line of report.renamed) {
		const [oldKey, target] = line.split(' → ');
		const key = target.replace(/ \((?:with edits from|renamed and edited on) [^)]*\)$/u, '');
		if (!changes.has(key)) changes.set(key, { key, name: 'moveRemote', oldKey });
	}
	add('download', report.downloaded);
	add('removeLocal', report.deletedLocal);
	add('upload', report.uploaded);
	add('removeRemote', report.deletedRemote);
	const failures = report.failures.flatMap(({ decision, error }) => {
		changes.delete(decision.path);
		const change = toChange(decision);
		return change ? [{ error, task: new PlannedChange(change, translate) }] : [];
	});

	const tasks = [...changes.values()].map((change) => new PlannedChange(change, translate));
	return { failures, tasks };
}

export const toInfo = ({ key, name, prettyName }: PlannedChange): TaskInfo => ({
	isDir: false,
	key,
	name,
	prettyName,
});

export const toFailedInfo = (task: PlannedChange, error: string): FailedTaskInfo => ({
	...toInfo(task),
	error,
});
