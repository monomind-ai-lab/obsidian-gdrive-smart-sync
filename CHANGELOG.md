# Changelog

All notable changes to this project will be documented in this file. The Google
Drive engine continues from Drive Bridge 0.5.7; its earlier changes are in
[its changelog](https://github.com/mmayadag/drive-bridge/blob/main/CHANGELOG.md).

## v0.1.0 - Unreleased

- First version of Smart Sync, made from Drive Bridge 0.5.7 and the engine of
  Vault Sync for Git 1.8.0.
- **Where it syncs**: choose Google Drive, GitHub, or both. With both, Drive
  syncs your devices and GitHub gets a copy with its history after each sync;
  **Pull changes from the repository** brings what changed there into the vault, deletions
  included.
  GitLab, Bitbucket, Gitea, Forgejo and Codeberg work in place of GitHub.
- A public repository is refused unless you allow it.
- First sync: files with the same size but different contents on the two sides
  are now treated as a conflict. Before, they were taken for the same file and
  the difference stayed unnoticed.
- Removed: the donation link.
