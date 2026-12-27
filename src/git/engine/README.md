# Git engine

Adapted from [Vault Sync for Git](https://github.com/x-o-r-r-o/vault-sync-git) 1.8.0 (commit
cb3b064), Copyright (c) 2026 Fadi, MIT License. The full notice is in [NOTICE](../../../NOTICE).

These files keep the upstream code style on purpose, so a later upstream fix can be compared and
carried over by hand. That is why the linter and formatter skip this folder. The type checker and
the tests in `test/git/engine/` cover it.

What changed from upstream:

- Removed: signing in with an account (tokens only), commit message templates, encryption, shared folders, subfolders of a repository, conflicts as pull requests, reset,
  restore, freeing up space, history browsing, translations, and the user interface.
- An encrypted repository is refused instead of read (`marker.ts`).
- A backup (`backupMirror`) never replaces a change made in the repository that was not pulled yet
  (`holdUnpulled` in `sync.ts`).
- A device without a record of a file looks for its version in the last commits (`history.ts`,
  `recoverBase` in `sync.ts`, `history` and `versionsAt` on every host), so what only the repository
  changed is neither asked about nor uploaded again.
- With `shared`, when Google Drive syncs the vault too, commits end with a line that says so. Such a
  commit holds what all devices had, so it is the common version for every one of them.
- Added to `SyncHost`: `accepts` and `acceptsSignature`, so this plugin's own file rules decide
  what syncs, and counts in `progress`.
- `receiveOnly` makes a pull change only the vault; merged files go with the next push. A push reports
  how many files changed only in the repository (`incoming`).
- Conflicts can be put off (`later`): the file stays as it is on both sides until the user chooses.
  `conflictWaits` lets the host say so before anything is downloaded.
- `splitFrontmatter` and `mergeFrontmatter` are exported, for this plugin's own merge.

Everything that connects the engine to the rest of the plugin is one folder up.
