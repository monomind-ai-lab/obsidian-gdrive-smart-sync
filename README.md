<div align="center">

<img src="docs/cover.png" alt="Smart Sync for Google Drive — one vault, all your devices. Obsidian ↔ Google Drive / GitHub." width="840">

**One vault. All your devices.** Two-way sync between your Obsidian vault and your whole Google Drive folder, on desktop and mobile, with smart Markdown merging, no leftover conflict files, and optional sync or backup to GitHub, with the history of every change.

Maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab) · [![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)

</div>

## Choose your sync mode
<div align="center">

<img src="docs/cover.png" alt="Smart Sync for Google Drive — one vault, all your devices. Obsidian ↔ Google Drive / GitHub." width="840">

**One vault. All your devices.** Two-way sync between your Obsidian vault and your whole Google Drive folder, on desktop and mobile, with smart Markdown merging, no leftover conflict files, and optional sync or backup to GitHub, with the history of every change.

Maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab) · [![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue)](LICENSE)

</div>

## Choose your sync mode

Run **Smart Sync for Google Drive** in whichever mode fits your setup—without ever sacrificing full mobile vault sync:

1. **Google Drive Only (Recommended for most users):** Your entire vault—Markdown notes, canvases, PDFs, and images—syncs across desktop, iOS, and Android through Google Drive, with smart Markdown merging, no leftover conflict files, and external folder drops.
2. **GitHub Only:** Best for text-first vaults and developer or agent workflows that want diffable Git commit history via the GitHub API without setting up Google Drive.
3. **Google Drive + GitHub (Full Mirror):** Keep your **complete vault** in Google Drive for seamless desktop + mobile sync, and press **Push** when you want to save a copy to GitHub, for off-site backup and full commit history. _(Nothing is stripped out of Google Drive, so iOS and Android stay fully self-contained.)_

GitHub modes also work with GitLab, Bitbucket, and Gitea, Forgejo or Codeberg.

> [!NOTE]
> GitHub syncs when you say so: **Push** saves what changed in the vault as one commit, and **Pull** brings in what changed on GitHub, deletions included, after you review it. A push never overwrites a change on GitHub that you did not pull yet. Prefer it to happen by itself? Turn on **Sync with GitHub automatically**. See [where the two can conflict](TECHNICAL.md#where-the-two-can-conflict).

## Backend comparison: Google Drive vs. GitHub vs. both

| Capability                                 | Google Drive Only             | GitHub Only                             | Google Drive + GitHub (Mirror)                 |
| :----------------------------------------- | :---------------------------- | :-------------------------------------- | :--------------------------------------------- |
| **Complete Vault on Mobile (iOS/Android)** | Yes                           | Yes (via GitHub API)                    | Yes (full vault stays in Google Drive)         |
| **Large Binaries (PDFs/Images)**           | Ideal (uses your Drive quota) | Up to 50 MB a file                      | All in Drive; up to 50 MB a file on GitHub     |
| **Markdown Version History**               | Drive file revisions          | Full Git commits & diffs                | Both Drive revisions and Git commits           |
| **External Automations**                   | Drive folder drops            | Commits/PRs from scripts, CI, or agents | Drive folder drops; commits when you pull them |
| **Auth Required**                          | Google Cloud Desktop OAuth    | GitHub PAT (fine-grained)               | Both credentials                               |

## Highlights

- **Sees every file.** It syncs the whole Drive folder with full Drive access, so anything that lands there—from an AI assistant, a script, a teammate or a backup job—comes into your vault on the next sync. Most Drive plugins only see files they created themselves.
- **Asks instead of overwriting.** When a note was edited in two places, Smart merge combines both edits. Where they clash, only that file waits: you see both versions side by side and keep one, or both. No conflict files appear by themselves. A sync that would delete more than 50 files, or 5% of the vault, stops and asks. Vault deletions are confirmed in automatic syncs, and deleted files go to the trash on both sides.
- **Syncs when you want.** Press Sync yourself, or let it sync at an interval you choose. Automatic syncs wait until you stop typing, and never replace a note you are editing.
- **No markers in your notes.** No frontmatter, tags or sync markers are ever added to your files.
- **Recovers on its own.** An interrupted sync picks up where it stopped; a failing file is skipped and named instead of blocking the rest; the last 30 syncs are listed in plain words.
- **Private by design.** Your own Google Cloud OAuth client and your own GitHub token, kept in your device's secure storage; requests go only to the services you connect, plus a webhook URL if you set one. A public repository is refused unless you allow it. No telemetry, no analytics, no code downloaded at runtime.

> [!WARNING]
> **Back up your vault first.** Any two-way sync tool can overwrite or delete files when configured wrongly. Review the settings before your first run.

## Install

It is not in Obsidian's community directory. Install it in one of two ways:

- **With [BRAT](https://github.com/TfTHacker/obsidian42-brat)**, which also updates it: in BRAT, choose **Add beta plugin** and enter `https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync`.
- **By hand:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync/releases/latest) into `.obsidian/plugins/gdrive-smart-sync/` in your vault.

Then enable **Smart Sync for Google Drive** under Community plugins. This is an early version, not yet tried on real phones: read its [known limits](CHANGELOG.md#known-limits) first.

The settings walk you through Google Cloud step by step, with a button for each of Google's pages and a **Sign in with Google** button on desktop and phones—no terminal needed. For GitHub, paste the address of a private repository and a [fine-grained token](TECHNICAL.md#github-and-other-git-hosts). Settings export and import between devices, encrypted with your passphrase.

## License and attribution

**Smart Sync for Google Drive** is maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab). Current and future releases are made as source-available under the [PolyForm Shield License 1.0.0](LICENSE): the source is viewable here, non-competing use and modification are permitted, and competing products may not reuse or rebrand it. The initial public release, tagged 0.1.0, was published under GPL-3.0 and remains available under GPL-3.0.

The Google Drive sync engine derives from [`mmayadag/drive-bridge`](https://github.com/mmayadag/drive-bridge), and the GitHub sync engine (also for GitLab, Gitea and Bitbucket) builds on [`x-o-r-r-o/vault-sync-git`](https://github.com/x-o-r-r-o/vault-sync-git) — both MIT-licensed, with their copyright notices preserved.

Full terms and upstream attributions: [attribution.md](attribution.md), [LICENSE](LICENSE), [NOTICE](NOTICE).

Run **Smart Sync for Google Drive** in whichever mode fits your setup—without ever sacrificing full mobile vault sync:

1. **Google Drive Only (Recommended for most users):** Your entire vault—Markdown notes, canvases, PDFs, and images—syncs across desktop, iOS, and Android through Google Drive, with smart Markdown merging, no leftover conflict files, and external folder drops.
2. **GitHub Only:** Best for text-first vaults and developer or agent workflows that want diffable Git commit history via the GitHub API without setting up Google Drive.
3. **Google Drive + GitHub (Full Mirror):** Keep your **complete vault** in Google Drive for seamless desktop + mobile sync, and press **Push** when you want to save a copy to GitHub, for off-site backup and full commit history. _(Nothing is stripped out of Google Drive, so iOS and Android stay fully self-contained.)_

GitHub modes also work with GitLab, Bitbucket, and Gitea, Forgejo or Codeberg.

> [!NOTE]
> GitHub syncs when you say so: **Push** saves what changed in the vault as one commit, and **Pull** brings in what changed on GitHub, deletions included, after you review it. A push never overwrites a change on GitHub that you did not pull yet. Prefer it to happen by itself? Turn on **Sync with GitHub automatically**. See [where the two can conflict](TECHNICAL.md#where-the-two-can-conflict).

## Backend comparison: Google Drive vs. GitHub vs. both

| Capability                                 | Google Drive Only             | GitHub Only                             | Google Drive + GitHub (Mirror)                 |
| :----------------------------------------- | :---------------------------- | :-------------------------------------- | :--------------------------------------------- |
| **Complete Vault on Mobile (iOS/Android)** | Yes                           | Yes (via GitHub API)                    | Yes (full vault stays in Google Drive)         |
| **Large Binaries (PDFs/Images)**           | Ideal (uses your Drive quota) | Up to 50 MB a file                      | All in Drive; up to 50 MB a file on GitHub     |
| **Markdown Version History**               | Drive file revisions          | Full Git commits & diffs                | Both Drive revisions and Git commits           |
| **External Automations**                   | Drive folder drops            | Commits/PRs from scripts, CI, or agents | Drive folder drops; commits when you pull them |
| **Auth Required**                          | Google Cloud Desktop OAuth    | GitHub PAT (fine-grained)               | Both credentials                               |

## Highlights

- **Sees every file.** It syncs the whole Drive folder with full Drive access, so anything that lands there—from an AI assistant, a script, a teammate or a backup job—comes into your vault on the next sync. Most Drive plugins only see files they created themselves.
- **Asks instead of overwriting.** When a note was edited in two places, Smart merge combines both edits. Where they clash, only that file waits: you see both versions side by side and keep one, or both. No conflict files appear by themselves. A sync that would delete more than 50 files, or 5% of the vault, stops and asks. Vault deletions are confirmed in automatic syncs, and deleted files go to the trash on both sides.
- **Syncs when you want.** Press Sync yourself, or let it sync at an interval you choose. Automatic syncs wait until you stop typing, and never replace a note you are editing.
- **No markers in your notes.** No frontmatter, tags or sync markers are ever added to your files.
- **Recovers on its own.** An interrupted sync picks up where it stopped; a failing file is skipped and named instead of blocking the rest; the last 30 syncs are listed in plain words.
- **Private by design.** Your own Google Cloud OAuth client and your own GitHub token, kept in your device's secure storage; requests go only to the services you connect, plus a webhook URL if you set one. A public repository is refused unless you allow it. No telemetry, no analytics, no code downloaded at runtime.

> [!WARNING]
> **Back up your vault first.** Any two-way sync tool can overwrite or delete files when configured wrongly. Review the settings before your first run.

## Install

It is not in Obsidian's community directory. Install it in one of two ways:

- **With [BRAT](https://github.com/TfTHacker/obsidian42-brat)**, which also updates it: in BRAT, choose **Add beta plugin** and enter `https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync`.
- **By hand:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync/releases/latest) into `.obsidian/plugins/gdrive-smart-sync/` in your vault.

Then enable **Smart Sync for Google Drive** under Community plugins. This is an early version, not yet tried on real phones: read its [known limits](CHANGELOG.md#known-limits) first.

The settings walk you through Google Cloud step by step, with a button for each of Google's pages and a **Sign in with Google** button on desktop and phones—no terminal needed. For GitHub, paste the address of a private repository and a [fine-grained token](TECHNICAL.md#github-and-other-git-hosts). Settings export and import between devices, encrypted with your passphrase.

## License and attribution

**Smart Sync for Google Drive** is maintained by [Monomind AI Lab](https://github.com/monomind-ai-lab) and released under GPL-3.0. The Google Drive sync engine derives from [`mmayadag/drive-bridge`](https://github.com/mmayadag/drive-bridge), and the GitHub sync engine (also for GitLab, Gitea and Bitbucket) builds on [`x-o-r-r-o/vault-sync-git`](https://github.com/x-o-r-r-o/vault-sync-git) — both MIT-licensed, with their copyright notices preserved.

Full terms and upstream attributions: [attribution.md](attribution.md), [LICENSE](LICENSE), [NOTICE](NOTICE).
