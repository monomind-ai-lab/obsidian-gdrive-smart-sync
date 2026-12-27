// oxlint-disable no-console, import/no-nodejs-modules -- a maintainer script, not plugin code
// `bun visual [--out <dir>]` renders a few settings rows with the built dist/styles.css at
// phone width, in the dark and the light theme, into one contact sheet. It approximates
// Obsidian's layout (no Obsidian CSS) to catch layout regressions in CSS changes: run it
// before and after a change with different --out folders and compare.
//
// Needs a Chromium: CHROMIUM=/path/to/chrome, or one installed by Playwright.

import { $ } from 'bun';
import { mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const WIDTH = 390;

// Stand-ins for the Obsidian variables and base layout the plugin's CSS relies on.
const BASE = `
body { margin: 0; padding: 16px; font: 15px/1.4 -apple-system, "Segoe UI", sans-serif;
  --size-4-1: 4px; --size-4-2: 8px; --size-4-3: 12px; --size-4-4: 16px; --radius-s: 6px;
  --font-ui-smaller: 12px; --font-monospace: ui-monospace, monospace; --font-interface: sans-serif;
  --interactive-accent: #8b73ee; --text-on-accent: #fff; --text-warning: #e0a030;
  --color-orange-rgb: 233, 151, 63; --background-modifier-border: #8883; }
body.theme-dark { background: #000; color: #dadada; --card: #1e1e1e; --muted: #999;
  --text-faint: #666; --background-secondary: #2a2a2a; --background-modifier-border-hover: #666; }
body.theme-light { background: #f2f2f7; color: #222; --card: #fff; --muted: #777;
  --text-faint: #999; --background-secondary: #eee; --background-modifier-border-hover: #aaa; }
.smart-sync-setting { container-type: inline-size; }
.card { background: var(--card); border-radius: 22px; padding: 2px 16px; margin-bottom: 14px; }
.label { font-size: 12px; color: var(--muted); margin: 0 6px 6px; }
.setting-item { display: flex; align-items: center; gap: 8px; padding: 14px 0; }
.setting-item + .setting-item { border-top: 1px solid #8883; }
.setting-item-info { flex: 1; }
.setting-item-description { color: var(--muted); font-size: 13.5px; margin-top: 3px; }
.setting-item-control { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
input { height: 40px; width: 150px; border: 0; border-radius: 20px; padding: 0 14px;
  background: var(--background-secondary); color: inherit; font-size: 15px; }
button { height: 40px; border: 0; border-radius: 20px; padding: 0 16px; font-size: 15px; }
.is-mobile .setting-item-control button { flex: 1 1 auto; }
.mod-cta { background: var(--interactive-accent); color: #fff; }
`;

const row = (name: string, desc: string, control: string, cls = '') =>
	`<div class="setting-item ${cls}"><div class="setting-item-info"><div class="setting-item-name">${name}</div><div class="setting-item-description">${desc}</div></div><div class="setting-item-control">${control}</div></div>`;

const flow = (d: string) =>
	`<svg aria-hidden="true" viewBox="0 0 124 28" class="smart-sync-flow"><rect height="20" rx="5" width="36" x="2" y="4" class="smart-sync-flow-vault"/><text x="20" y="17.5">Vault</text><rect height="20" rx="10" width="36" x="86" y="4" class="smart-sync-flow-drive"/><text x="104" y="17.5" class="smart-sync-flow-dark">Drive</text><path d="${d}" class="smart-sync-flow-arrow"/></svg>`;

const choice = (checked: boolean, name: string, desc: string, extra: string) =>
	`<div class="setting-item smart-sync-choice"><div class="smart-sync-radio${checked ? ' is-checked' : ''}"></div><div class="setting-item-info"><div class="setting-item-name">${name}</div><div class="setting-item-description">${desc}${extra}</div></div><div class="setting-item-control"></div></div>`;

// Lucide's star, as Obsidian's setIcon draws it.
const STAR = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide-star"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>`;

/** Each fixture is one card of settings rows, as the plugin renders them. */
/** One row of the screen that shows two versions of a file. */
const versions = (...sides: Array<string>) =>
	`<div class="smart-sync-version-row">${sides
		.map(
			(text, index) =>
				`<div class="smart-sync-version${index ? ' is-there' : ''}"><div class="smart-sync-version-text">${text}</div></div>`,
		)
		.join('')}</div>`;

const FIXTURES: Record<string, string> = {
	'choose a version': `<div class="smart-sync-versions">${versions(
		'We leave on <span class="is-changed">Friday</span>.',
		'We leave on <span class="is-changed">Saturday</span>.',
	)}</div>`,
	conflicts: choice(
		true,
		'Rename and keep both',
		'The newer edit keeps the name; the other is saved beside it.',
		'<div class="smart-sync-choice-example">note.md edited on two devices → note.md + note.conflict.md</div>',
	),
	'connect account': row(
		'Connect account',
		'Run <code>rclone authorize</code> on a computer and paste the token.',
		'<input type="password" placeholder="Refresh token or rclone output"><button class="mod-cta">Connect</button>',
		'smart-sync-stacked-setting',
	),
	footer: `<div class="setting-item smart-sync-about"><div class="setting-item-info">Star on GitHub</div><div class="setting-item-control"><a class="smart-sync-star-button" href="#"><span class="smart-sync-star-icon">${STAR}</span><span>Star on GitHub</span></a><div class="smart-sync-about-version">Smart Sync 0.0.0</div></div></div>`,
	'sync strategy': [
		choice(
			true,
			'Bidirectional',
			'Changes on either side are copied to the other.',
			flow('M46 14h32M72 8l6 6-6 6M52 8l-6 6 6 6'),
		),
		choice(
			false,
			'Mirror local',
			'Drive becomes a copy of this vault.',
			flow('M46 14h32M72 8l6 6-6 6'),
		),
	].join(''),
};

async function findChromium() {
	if (Bun.env.CHROMIUM) return Bun.env.CHROMIUM;
	const root = join(homedir(), '.cache/ms-playwright');
	const dirs = (await readdir(root).catch(() => [])).filter((dir) => dir.startsWith('chromium-'));
	for (const dir of dirs.toSorted().toReversed())
		for (const sub of ['chrome-linux/chrome', 'chrome-linux64/chrome'])
			if (await Bun.file(join(root, dir, sub)).exists()) return join(root, dir, sub);
	throw new Error('No Chromium found. Set CHROMIUM=/path/to/chrome.');
}

function page(css: string, theme: 'dark' | 'light') {
	const cards = Object.entries(FIXTURES)
		.map(([name, html]) => `<div class="label">${name}</div><div class="card">${html}</div>`)
		.join('');
	return `<html><head><style>${BASE}\n${css}</style></head><body class="is-mobile theme-${theme}"><div class="smart-sync-setting">${cards}</div></body></html>`;
}

const outIndex = Bun.argv.indexOf('--out');
const out = outIndex === -1 ? 'visual' : (Bun.argv[outIndex + 1] ?? 'visual');
await $`bun run build`.quiet();
const css = await Bun.file('dist/styles.css').text();
const chromium = await findChromium();
await mkdir(out, { recursive: true });
for (const theme of ['dark', 'light'] as const) {
	const html = join(out, `${theme}.html`);
	await Bun.write(html, page(css, theme));
	await $`${chromium} --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=2 --window-size=${WIDTH},1100 --screenshot=${join(out, `${theme}.png`)} ${html}`.quiet();
}
await Bun.write(
	join(out, 'sheet.html'),
	`<html><body style="margin:0;display:flex;gap:8px;background:#444"><img src="dark.png" width="${WIDTH}"><img src="light.png" width="${WIDTH}"></body></html>`,
);
await $`${chromium} --headless --no-sandbox --hide-scrollbars --force-device-scale-factor=2 --window-size=${WIDTH * 2 + 8},1100 --screenshot=${join(out, 'sheet.png')} ${join(out, 'sheet.html')}`.quiet();
console.log(`Wrote ${join(out, 'sheet.png')} (dark and light, ${WIDTH}px wide).`);
