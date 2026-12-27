import { ProgressBarComponent } from 'obsidian';

export default function renderProgress(container: HTMLElement, extraClass?: string) {
	const progressSection = container.createDiv(`smart-sync-progress ${extraClass ?? ''}`);
	const progressTextContainer = progressSection.createDiv('smart-sync-progress-text');
	const left = progressTextContainer.createDiv('smart-sync-progress-current');
	const right = progressTextContainer.createDiv('smart-sync-progress-count');
	const barEl = progressSection.createDiv('smart-sync-progress-bar');
	const bar = new ProgressBarComponent(barEl);
	return { bar, barEl, left, right };
}
