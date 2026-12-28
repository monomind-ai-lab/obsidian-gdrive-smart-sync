import type { App } from 'obsidian';
import { apiVersion, Platform, setIcon } from 'obsidian';
import type { Translate } from '@/modules/i18n';
import type { CallableOrObjectTree } from '@/modules/setting';
import { TextModal } from '@/components/selectable-text';
import { VERSION } from '@/modules/event-bus';
import { releaseNotesUrl } from '@/modules/whats-new';
import type { HelpItem } from './help-list';
import { asHelpRow, HelpListModal } from './help-list';
import { ABOUT, CREDIT, HELP, HELP_LINK, HELP_LINK_CLASS, PAGE } from './layout';
import { buildReport } from './problem-report';
import { s } from './utils';

const GUIDE_URL = 'https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync#readme';
const ISSUES_URL = 'https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync/issues/new';
const REPO_URL = 'https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync';
// Little stars that fly out of the star link; global.css places each one.
const BURST_STARS = 6;
const SPARKLE = 'M12 0l2.6 9.4L24 12l-9.4 2.6L12 24l-2.6-9.4L0 12l9.4-2.6z';

/** The plugin's own name, which stays the same in every language. */
const PLUGIN_NAME = 'Smart Sync for Google Drive';

export type SupportSettingTranslations = {
	helpAndSupport: string;
	helpAndSupportDescription: string;
	help: string;
	reportBug: string;
	requestFeature: string;
	starOnGithub: string;
	starOnGithubDescription: string;
	pluginVersion: (version: string) => string;
	whatsNew: string;
	problemReport: string;
	problemReportTitle: string;
	guideTitle: string;
	bugTitle: string;
	featureTitle: string;
	problemReportHint: string;
	selectAll: string;
	about: string;
	builtOn: string;
	builtOnDescription: string;
	creditDescription: string;
};

function platformName() {
	if (Platform.isIosApp) return 'iOS';
	if (Platform.isAndroidApp) return 'Android';
	if (Platform.isMacOS) return 'macOS';
	if (Platform.isWin) return 'Windows';
	if (Platform.isLinux) return 'Linux';
	return 'unknown';
}

/** Shows a problem report (versions, settings without secrets, recent log) to paste into a Bug. */
export function showProblemReport(ctx: {
	app: App;
	settings: object;
	getLogs: () => string;
	translate: Translate<SupportSettingTranslations>;
}) {
	new TextModal(ctx.app, {
		hint: ctx.translate('problemReportHint'),
		selectAll: ctx.translate('selectAll'),
		text: buildReport({
			log: ctx.getLogs(),
			obsidian: apiVersion,
			platform: platformName(),
			plugin: VERSION,
			settings: ctx.settings as never,
		}),
		title: ctx.translate('problemReportTitle'),
	}).open();
}

export type ReportKind = 'bug' | 'request';

/**
 * Opens the GitHub issue form for a bug or a request with the versions filled in. Nothing
 * is sent from here: the browser opens the form, and the report is whatever the user
 * writes and submits. The field names match the ids in .github/ISSUE_TEMPLATE/.
 */
export function reportUrl(kind: ReportKind = 'bug'): string {
	const params = new URLSearchParams({
		obsidian: apiVersion,
		platform: platformName(),
		plugin: VERSION,
		template: `${kind}.yml`,
	});
	return `${ISSUES_URL}?${params.toString()}`;
}

export default function supportSettings({
	app,
	translate,
	settings,
	getLogs,
}: {
	app: App;
	translate: Translate<SupportSettingTranslations>;
	settings: object;
	getLogs: () => string;
}): CallableOrObjectTree {
	const helpItems = (): Array<HelpItem> => [
		{
			desc: translate('help'),
			icon: 'book-open',
			name: translate('guideTitle'),
			run: () => window.open(GUIDE_URL),
		},
		{
			desc: translate('reportBug'),
			icon: 'bug',
			name: translate('bugTitle'),
			run: () => window.open(reportUrl('bug')),
		},
		{
			desc: translate('requestFeature'),
			icon: 'lightbulb',
			name: translate('featureTitle'),
			run: () => window.open(reportUrl('request')),
		},
		{
			desc: translate('problemReport'),
			icon: 'file-text',
			name: translate('problemReportTitle'),
			run: () => showProblemReport({ app, getLogs, settings, translate }),
		},
	];
	// oxlint-disable-next-line eslint/sort-keys -- Rows are listed in screen order.
	return {
		// The help page under Advanced: the same items, one per row.
		[HELP_LINK]: {
			[PAGE.help]: Object.fromEntries(
				// Texts are read when the page renders, after the translations are in.
				[0, 1, 2, 3].map((index) => [
					1000 + index,
					s(() => {
						const item = helpItems()[index];
						return {
							desc: item.desc,
							name: item.name,
							render: (setting) => asHelpRow(setting.settingEl, item),
							search: false,
						};
					}),
				]),
			),
		},
		[CREDIT]: s(
			(self) => ({
				heading: translate('about'),
				items: Object.values(self).map((node) => node(node)) as never,
				type: 'group',
			}),
			{
				1000: s(() => ({
					desc: translate('builtOnDescription'),
					name: translate('builtOn'),
					search: false,
				})),
				// NOTICE asks every copy to keep this row.
				2000: s(() => ({
					desc: translate('creditDescription'),
					name: PLUGIN_NAME,
					search: false,
				})),
			},
		),
		[HELP]: s(
			(self) => ({
				items: Object.values(self).map((node) => node(node)) as never,
				type: 'group',
			}),
			{
				1000: s(() => ({
					desc: translate('helpAndSupportDescription'),
					name: translate('helpAndSupport'),
					render: (setting) => {
						const items = helpItems();
						for (const { icon, desc, run } of items)
							setting.addExtraButton((button) =>
								button.setIcon(icon).setTooltip(desc).onClick(run),
							);
						// The title and description open the help page, through its hidden entry:
						// Obsidian has no call to open a settings page. Without it, a window.
						const openList = () => {
							const entry =
								setting.settingEl.ownerDocument.querySelector<HTMLElement>(
									`.${HELP_LINK_CLASS} .setting-item`,
								);
							if (entry) entry.click();
							else
								new HelpListModal(app, {
									items,
									title: translate('helpAndSupport'),
								}).open();
						};
						const info = setting.infoEl;
						info.addClass('smart-sync-clickable');
						info.setAttr('role', 'button');
						info.setAttr('tabindex', '0');
						info.addEventListener('click', openList);
						info.addEventListener('keydown', (event) => {
							if (event.key === 'Enter' || event.key === ' ') {
								event.preventDefault();
								openList();
							}
						});
					},
					search: false,
				})),
			},
		),
		[ABOUT]: s(
			(self) => ({
				items: Object.values(self).map((node) => node(node)) as never,
				type: 'group',
			}),
			{
				1000: s(() => ({
					name: translate('starOnGithub'),
					render: (setting) => {
						setting.settingEl.addClass('smart-sync-about');
						const el = setting.controlEl;
						// Only a link: nothing is asked of GitHub, so no star count either.
						const star = el.createEl('a', {
							attr: {
								'aria-label': translate('starOnGithubDescription'),
								href: REPO_URL,
								rel: 'noopener',
							},
							cls: 'smart-sync-star-button',
						});
						const starIcon = star.createSpan('smart-sync-star-icon');
						setIcon(starIcon, 'star');
						const burst = starIcon.createSpan({
							attr: { 'aria-hidden': 'true' },
							cls: 'smart-sync-star-burst',
						});
						for (let i = 0; i < BURST_STARS; i++)
							burst
								.createSvg('svg', { attr: { viewBox: '0 0 24 24' } })
								.createSvg('path', { attr: { d: SPARKLE } });
						star.createSpan({ text: translate('starOnGithub') });
						const version = el.createDiv({
							cls: 'smart-sync-about-version',
							text: `${translate('pluginVersion', VERSION)} · `,
						});
						version.createEl('a', {
							attr: { href: releaseNotesUrl(), rel: 'noopener' },
							text: translate('whatsNew'),
						});
					},
					search: false,
				})),
			},
		),
	};
}
