import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { Snippet, Translate } from '@/modules/i18n';
import type {
	ConflictAnswer,
	ConflictChoice,
	ConflictQuestion,
	ConflictSide,
} from '@/sync/conflict-desk';
import { basename } from '@/shared/path';
import formatDateTime from '@/utils/format-date';
import { formatFileSize } from '@/utils/unit-converter';
import type { Passage, Piece } from './diff';
import comparePassages from './diff';

export type ChooseVersionTranslations = {
	chooseVersion: Snippet<string>;
	chooseVersionIntro: string;
	chooseVersionMerged: string;
	chooseVersionNoText: string;
	versionHere: string;
	versionThere: string;
	versionEmpty: string;
	keepHere: string;
	keepThere: Snippet<string>;
	keepBothFiles: string;
	decideLater: string;
	chooseForAll: string;
};

/** Pictures the app itself can draw, with the type a browser needs for them. */
const IMAGE_TYPES: Record<string, string> = {
	avif: 'image/avif',
	bmp: 'image/bmp',
	gif: 'image/gif',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg',
	png: 'image/png',
	svg: 'image/svg+xml',
	webp: 'image/webp',
};

function toText(data: ConflictSide['data']) {
	if (!data) return;
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
		return text.includes('\0') ? undefined : text;
	} catch {
		// Not text.
	}
}

/** Shows two versions of a file next to each other. Closing it decides nothing. */
export default class ChooseVersionModal extends Modal {
	private answered = false;
	private forAll = false;
	private readonly urls: Array<string> = [];

	constructor(
		app: App,
		private readonly options: {
			question: ConflictQuestion & { more: boolean };
			translate: Translate<ChooseVersionTranslations>;
			onAnswer: (answer: ConflictAnswer) => void;
		},
	) {
		super(app);
	}

	onOpen() {
		const { question, translate: t } = this.options;
		const { here, key, merged, more, service = t('versionThere'), there } = question;
		this.setTitle(t('chooseVersion', basename(key)));
		this.modalEl.addClass('smart-sync-choose-version');
		this.contentEl.createEl('p', { cls: 'smart-sync-version-path', text: key });
		this.contentEl.createEl('p', { text: t('chooseVersionIntro') });
		if (merged) this.contentEl.createEl('p', { text: t('chooseVersionMerged') });

		const versions = this.contentEl.createDiv('smart-sync-versions');
		const row = (render: (side: 'here' | 'there', cell: HTMLElement) => void) => {
			const rowEl = versions.createDiv('smart-sync-version-row');
			for (const side of ['here', 'there'] as const)
				render(side, rowEl.createDiv(`smart-sync-version is-${side}`));
		};
		const names = { here: t('versionHere'), there: service };
		row((side, cell) => {
			const { mtime, size } = question[side];
			cell.createDiv({ cls: 'smart-sync-version-name', text: names[side] });
			cell.createDiv({
				cls: 'smart-sync-version-detail',
				text: [mtime && formatDateTime(mtime), formatFileSize(size)]
					.filter(Boolean)
					.join(' · '),
			});
			this.renderImage(cell, question[side]);
		});
		const passages = this.compare(here, there);
		for (const passage of passages ?? [])
			row((side, cell) => {
				// Shown on phones, where the two versions are below each other.
				cell.createDiv({ cls: 'smart-sync-version-label', text: names[side] });
				renderPieces(cell, passage[side], t('versionEmpty'));
			});
		if (!passages && !this.imageType())
			this.contentEl.createEl('p', { text: t('chooseVersionNoText') });

		if (more)
			new Setting(this.contentEl)
				.setName(t('chooseForAll'))
				.addToggle((toggle) =>
					toggle.setValue(false).onChange((value) => (this.forAll = value)),
				);
		const buttons = new Setting(this.contentEl);
		buttons.settingEl.addClass('smart-sync-version-buttons');
		const add = (choice: ConflictChoice, text: string) =>
			buttons.addButton((button) =>
				button.setButtonText(text).onClick(() => this.answer(choice)),
			);
		add('here', t('keepHere'));
		add('there', t('keepThere', service));
		add('both', t('keepBothFiles'));
		add('later', t('decideLater'));
	}

	onClose() {
		for (const url of this.urls.splice(0)) URL.revokeObjectURL(url);
		this.contentEl.empty();
		this.answer('later');
	}

	private readonly answer = (choice: ConflictChoice) => {
		if (this.answered) return;
		this.answered = true;
		this.close();
		this.options.onAnswer({ choice, forAll: this.forAll });
	};

	private readonly imageType = () =>
		IMAGE_TYPES[this.options.question.key.split('.').at(-1)?.toLowerCase() ?? ''];

	private readonly renderImage = (cell: HTMLElement, { data }: ConflictSide) => {
		const type = this.imageType();
		if (!type || !data) return;
		const url = URL.createObjectURL(new Blob([data], { type }));
		this.urls.push(url);
		cell.createEl('img', { attr: { alt: '', src: url } });
	};

	/** The differences in words; undefined for pictures, canvases and other files. */
	private readonly compare = (
		here: ConflictSide,
		there: ConflictSide,
	): Array<Passage> | undefined => {
		// A canvas is text too, but its lines say nothing to its reader.
		if (this.imageType() || /\.canvas$/iu.test(this.options.question.key)) return;
		const [a, b] = [toText(here.data), toText(there.data)];
		if (a !== undefined && b !== undefined) return comparePassages(a, b);
	};
}

function renderPieces(cell: HTMLElement, pieces: Array<Piece>, empty: string) {
	const text = cell.createDiv('smart-sync-version-text');
	if (pieces.every((piece) => !piece.text.trim()))
		text.createSpan({ cls: 'smart-sync-version-empty', text: empty });
	else
		for (const piece of pieces)
			text.createSpan({ cls: piece.changed ? 'is-changed' : '', text: piece.text });
}
