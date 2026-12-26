<div align="center">

<img src="docs/cover.png" alt="Smart Sync for Google Drive — one vault, all your devices. Obsidian ↔ Google Drive / GitHub." width="840">

**One vault. All your devices.** Two-way sync between your Obsidian vault and your whole Google Drive folder, on desktop and mobile, with smart Markdown merging, conflict copies, and an optional GitHub backend for diffable, off-site backup.

Maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab) · [![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

</div>

## Choose your sync mode

Run **Smart Sync for Google Drive** in whichever mode fits your setup—without ever sacrificing full mobile vault sync:

1. **Google Drive Only (Recommended for most users):** Your entire vault—Markdown notes, canvases, PDFs, and images—syncs across desktop, iOS, and Android through Google Drive, with smart Markdown merging, conflict copies, and external folder drops.
2. **GitHub Only:** Best for text-first vaults and developer or agent workflows that want diffable Git commit history via the GitHub API without setting up Google Drive.
3. **Google Drive + GitHub (Full Mirror):** Keep your **complete vault** in Google Drive for seamless desktop + mobile sync, while also syncing to GitHub for redundant off-site backup, full commit history, and repo-based automations. _(Nothing is stripped out of Google Drive, so iOS and Android stay fully self-contained.)_

> [!NOTE]
> The Google Drive engine is available today. The GitHub engine is in active development.

## Backend comparison: Google Drive vs. GitHub vs. both

| Capability                                 | Google Drive Only             | GitHub Only                             | Google Drive + GitHub (Mirror)                      |
| :----------------------------------------- | :---------------------------- | :-------------------------------------- | :-------------------------------------------------- |
| **Complete Vault on Mobile (iOS/Android)** | Yes                           | Yes (via GitHub API)                    | Yes (full vault stays in Google Drive)              |
| **Large Binaries (PDFs/Images)**           | Ideal (uses your Drive quota) | Limited by Git repo size & file limits  | Stored in Drive; optional exclusion rule for GitHub |
| **Markdown Version History**               | Drive file revisions          | Full Git commits & diffs                | Both Drive revisions and Git commits                |
| **External Automations**                   | Drive folder drops            | Commits/PRs from scripts, CI, or agents | Both supported                                      |
| **Auth Required**                          | Google Cloud Desktop OAuth    | GitHub PAT (fine-grained)               | Both credentials                                    |

## Highlights

- **Sees every file.** It syncs the whole Drive folder with full Drive access, so anything that lands there—from an AI assistant, a script, a teammate or a backup job—comes into your vault on the next sync. Most Drive plugins only see files they created themselves.
- **Nothing silently lost.** Conflicting edits are merged in three-way Smart Merge or kept side by side as `note.md` and `note.conflict.md`. A sync that would delete more than 50 files, or 5% of the vault, stops and asks. Vault deletions are confirmed in automatic syncs, and deleted files go to the trash on both sides.
- **No markers in your notes.** No frontmatter, tags or sync markers are ever added to your files.
- **Recovers on its own.** An interrupted sync picks up where it stopped; a failing file is skipped and named instead of blocking the rest; the last 30 syncs are listed in plain words.
- **Private by design.** Your own Google Cloud OAuth client; the secret and token stay in your device's secure storage; requests go only to Google, plus a webhook URL if you set one. No telemetry, no analytics, no code downloaded at runtime.

> [!WARNING]
> **Back up your vault first.** Any two-way sync tool can overwrite or delete files when configured wrongly. Review the settings before your first run.

## Install

Build it (`bun install`, then `bun run build`) and copy `main.js`, `manifest.json` and `styles.css` from `dist/` into `.obsidian/plugins/obsidian-gdrive-smart-sync/` in your vault, then enable **Smart Sync for Google Drive** in Community plugins. Once released, [BRAT](https://github.com/TfTHacker/obsidian42-brat) can install it too.

Setup is a guided list of the four one-time Google Cloud steps, with a **Sign in with Google** button on desktop and phones—no terminal needed. Settings export and import between devices, encrypted with your passphrase.

## License and attribution

This plugin combines and adapts two open-source sync engines into a unified Obsidian workflow:

- **Google Drive engine:** forked from [`mmayadag/drive-bridge`](https://github.com/mmayadag/drive-bridge)
- **GitHub engine:** adapted from [`x-o-r-r-o/vault-sync-git`](https://github.com/x-o-r-r-o/vault-sync-git)
- Maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab)

Full terms and upstream attributions: [attribution.md](attribution.md), [LICENSE](LICENSE), [NOTICE](NOTICE).
