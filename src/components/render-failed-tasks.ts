import { setTooltip } from 'obsidian';
import type { FailedTaskInfo } from '@/modules/sync';
import constructTaskIcon from './construct-task-icon';

function renderFailedTaskRow(
	itemEl: HTMLDivElement,
	{ name, key, error, prettyName, isDir }: FailedTaskInfo,
	describe: (error: string) => string,
) {
	const row = itemEl.createDiv();
	const main = row.createDiv('smart-sync-failed-task');
	const icon = main.createSpan('smart-sync-failed-task-icon');
	constructTaskIcon(icon, name, isDir);
	setTooltip(icon, prettyName);

	main.createSpan({ cls: 'smart-sync-failed-task-type', text: prettyName });
	main.createSpan({ cls: 'smart-sync-failed-task-path', text: key });
	row.createDiv({ cls: 'smart-sync-failed-task-error', text: describe(error) });
}

export default function renderFailedTasks(
	detailContainer: HTMLDivElement,
	failedTasks: Array<FailedTaskInfo>,
	describe: (error: string) => string = (error) => error,
): void {
	detailContainer.empty();
	const tasksContainer = detailContainer.createDiv('smart-sync-failed-tasks');
	detailContainer.show();
	failedTasks.forEach((task) => renderFailedTaskRow(tasksContainer, task, describe));
}
