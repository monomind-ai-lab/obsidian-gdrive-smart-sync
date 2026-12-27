import type { Fragment, Translate } from '@/modules/i18n';
import type { CallableOrObjectTree } from '@/modules/setting';
import { addLabel, s } from '@/settings/utils';
import type { SetupStepKey } from './client-setup';
import { SETUP_PROBLEMS, SETUP_STEPS, SHARED_STEPS } from './client-setup';

export type SetupPageTranslations = {
	setupPage: string;
	setupPageDescription: string;
	setupSteps: Fragment;
	openConsole: string;
	guide: string;
	guideLabelDescription: string;
	signInWithGoogle: string;
	stepSignInDescription: string;
	stepFolder: string;
	stepFolderDescription: string;
	sharedHeading: string;
	problemsHeading: string;
} & Record<SetupStepKey, string> &
	Record<`${SetupStepKey}Description`, string>;

/**
 * The one-time Google Cloud steps, on a page of their own: someone who already has a
 * client and a token never needs them, and on a phone they pushed the fields far down.
 */
export default function setupPage(
	translate: Translate<SetupPageTranslations>,
	visible: () => boolean,
	signIn: () => void,
) {
	/** One row for each step, with a button to its Console page if it has one. */
	const steps = (list: ReadonlyArray<{ key: SetupStepKey; url?: string }>, isNumbered = true) =>
		Object.fromEntries(
			list.map(({ key, url }, index) => [
				200 + index,
				s(() => ({
					desc: translate(`${key}Description`),
					name: isNumbered ? `${index + 1}. ${translate(key)}` : translate(key),
					render: (setting) => {
						if (!url) return;
						setting.addButton((button) =>
							button
								.setButtonText(translate('openConsole'))
								.onClick(() => window.open(url)),
						);
					},
					search: false,
				})),
			]),
		);
	const group = (rows: CallableOrObjectTree, heading?: 'sharedHeading' | 'problemsHeading') =>
		s(
			(self) => ({
				heading: heading && translate(heading),
				items: Object.values(self).map((node) => node(node)) as never,
				type: 'group',
			}),
			rows,
		);
	return s(
		(self) => ({
			desc: translate('setupPageDescription'),
			items: Object.values(self).map((node) => node(node)),
			labels: [{ text: translate('guide'), tooltip: translate('guideLabelDescription') }],
			name: translate('setupPage'),
			type: 'page',
			visible,
		}),
		{
			100: group({
				100: s(() => ({
					desc: translate('setupSteps'),
					name: 'dummy',
					render: (setting) => setting.settingEl.addClass('smart-sync-setting-tip'),
					search: false,
				})),
				...steps(SETUP_STEPS),
				// The client is ready, so sign in with it.
				300: s(() => ({
					desc: translate('stepSignInDescription'),
					name: `${SETUP_STEPS.length + 1}. ${translate('signInWithGoogle')}`,
					render: (setting) => {
						setting.addButton((button) =>
							button
								.setButtonText(translate('signInWithGoogle'))
								.setCta()
								.onClick(signIn),
						);
					},
					search: false,
				})),
				400: s(() => ({
					desc: translate('stepFolderDescription'),
					name: `${SETUP_STEPS.length + 2}. ${translate('stepFolder')}`,
					search: false,
				})),
			}),
			200: group(steps(SHARED_STEPS), 'sharedHeading'),
			300: group(steps(SETUP_PROBLEMS, false), 'problemsHeading'),
		},
	);
}

/**
 * Draws the Guide label on the Set up a Google client entry. Labels on page entries are
 * drawn for the main screen only, and this entry sits on the Google account page, so that
 * page draws it once it has rendered.
 */
export function labelSetupEntry(doc: Document, translate: Translate<SetupPageTranslations>) {
	const name = translate('setupPage');
	for (const entry of doc.querySelectorAll('.setting-item-name'))
		if (entry.firstChild?.textContent === name)
			addLabel(entry, {
				text: translate('guide'),
				tooltip: translate('guideLabelDescription'),
			});
}

/** labelSetupEntry once the page around `el` has rendered. */
export function labelSetupEntryLater(el: HTMLElement, translate: Translate<SetupPageTranslations>) {
	queueMicrotask(() => labelSetupEntry(el.ownerDocument, translate));
}
