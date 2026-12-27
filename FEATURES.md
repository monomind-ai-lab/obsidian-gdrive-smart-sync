# Features

A closer look at what Smart Sync does. Setup steps and every setting are in
[TECHNICAL.md](TECHNICAL.md).

## Drive, GitHub, or both

- **Google Drive** (recommended) syncs your devices with every kind of file.
- **GitHub** syncs them through a private repository instead, and keeps the
  history of every change. GitLab, Bitbucket, Gitea, Forgejo and Codeberg work
  too.
- **Google Drive and GitHub**: Drive syncs your devices. Press _Push_ to save
  a copy of the vault to the repository, and _Pull_ to bring what changed there
  into the vault, after a review.

Details: [GitHub and other Git hosts](TECHNICAL.md#github-and-other-git-hosts).

## Two-way sync

Your vault and one Google Drive folder stay in step, on desktop and on phones.
Syncs run on startup, on a schedule, when you leave Obsidian, as you edit
(realtime), or by hand from the ribbon, the command palette or the settings.
_Sync this file_ syncs just the open note, from its header or the file menu.
A manual sync can list every planned change for you to confirm first, and
undo any one of them: keep the other side's version, or bring a deleted file
back.
Each sync lists the vault's folder on Drive. For a large vault, _Changes only_ asks
Drive what changed instead, with a full scan once a day to be safe.
Details: [Sync strategies](TECHNICAL.md#sync-strategies),
[Sync behavior](TECHNICAL.md#sync-behavior).

## Sees every file

Most Drive plugins only see files they created themselves. Smart Sync uses
full Drive access, so anything that lands in its folder, from an AI assistant,
a script, a teammate or a backup job, comes into your vault on the next sync.
Filter rules decide what is left out. Details:
[Why the full `drive` scope](TECHNICAL.md#why-the-full-drive-scope).

## Nothing silently lost

- Smart merge combines edits made in two places, with Google Drive and with
  GitHub.
- Where edits clash, only that file waits. You see both versions side by side,
  with the differences marked, and keep one of them or both. Images are shown;
  other files show their date and size.
- No conflict files or markers appear by themselves, so there is nothing to
  clean up.
- Strategies that replace a version without asking are marked with a warning.
- A sync that would delete more than 50 files, or 5% of the vault, stops and
  asks. _Keep them_ copies each file back.
- Vault deletions are confirmed in automatic syncs, and deleted files go to
  the trash on both sides.
- _Never delete on Drive_ keeps files you delete in the vault on Drive.
- No frontmatter, tags or markers are ever added to your notes.

Details: [Conflict resolve strategies](TECHNICAL.md#conflict-resolve-strategies).

## Easy setup

- A guided list of the four one-time Google Cloud steps, each with a button to
  its page; pasting the downloaded client file fills in the ID and secret.
- **Sign in with Google** in the settings, on desktop and on phones. No
  terminal needed.
- **Export settings** on one device and **Import settings** on the next: the
  Google account travels encrypted with your passphrase.

Details: [Setup](TECHNICAL.md#setup).

## Recovers on its own

- An interrupted sync (Obsidian closed, offline, cancelled) picks up where it
  stopped.
- Requests to Google are retried with backoff.
- A file that keeps failing is skipped and named instead of blocking the rest,
  and can be retried later.
- Last sync shows the result in plain words, such as _Can't reach Google_.
  The last 30 syncs are listed with what moved, and the log opens in a window.

## Private by design

- Your own Google Cloud client and your own access token; nothing is compiled
  into the plugin.
- The client secret, refresh token and access token stay in the device's secure storage,
  never in synced files.
- Requests go only to the services you connect, plus a webhook URL if you set
  one.
- A public repository is refused unless you allow it.
- No telemetry, no analytics, no code downloaded at runtime.
- The plugin never touches the clipboard: logs, reports and exports are shown
  for you to select and copy.

Details: [PRIVACY.md](PRIVACY.md), [Security model](TECHNICAL.md#security-model).
