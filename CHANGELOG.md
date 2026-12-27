# Changelog

All notable changes to this project will be documented in this file. The Google
Drive engine continues from Drive Bridge 0.5.7; its earlier changes are in
[its changelog](https://github.com/mmayadag/drive-bridge/blob/main/CHANGELOG.md).

## v0.1.0 - Unreleased

The first version of Smart Sync, made from Drive Bridge 0.5.7 and the engine of
Vault Sync for Git 1.8.0. This is an early version: keep a separate backup of your
vault, and read the known limits below.

### What it does

- **Syncs where you choose**: Google Drive, GitHub, or both. With both, Drive syncs
  your devices and GitHub keeps a copy with its history. GitLab, Bitbucket, Gitea,
  Forgejo and Codeberg work in place of GitHub.
- **Drive syncs when you want**: only when you press Sync, at an interval you choose,
  or custom. Automatic syncs wait until you stop typing.
- **GitHub waits for you**: Push saves what changed in the vault as one commit. Pull
  brings in what changed on GitHub, deletions included, after you review it. **Sync
  with GitHub automatically** does it with every sync instead.
- **Merges edits, and asks when they clash**: only the note in question waits. A screen
  shows both versions, and you keep one of them, or both. Only if you keep both is there
  a second note, with `.conflict` in its name.
- **Guides you through the setup** in Google Cloud, step by step.

### What is different from the plugins it is made from

- Two devices that sync the same note at the same moment do not overwrite each other.
- Edits in a folder that another device deletes at that moment are kept.
- Deleting a folder does not delete files in it that this device never had, because of
  its filters or size limit.
- Renamed notes stay one note, also when they were edited too or share their size and
  time with others.
- Only the vault's folder on Google Drive is read, not the whole account.
- Vaults on one computer keep their sync records apart, also when they have the same
  name.
- With both, deletions and renames you pull from GitHub also apply to Google Drive. A
  setting turns that off.
- A public repository is refused unless you allow it.

### Known limits

- Tested on two Macs that sync small vaults by hand with Google Drive's **Full scan**. Not
  yet tested on real phones, on Windows, with very large vaults, or with a connection that
  drops during a sync. **Full scan** is the default; the other setting,
  **Changes only**, is tested only in simulations.
- If you delete a folder in Google Drive itself, only the latest edits in it are
  protected: those of a device's last sync, or of about the last 10 minutes. Everything
  is in Drive's trash for 30 days.
- For the same reason, notes that a device uploaded in its last sync can come back once
  after you delete them in Google Drive.
- A note that is renamed on two devices, or renamed on one and edited on the other,
  before they sync can become two notes, each with one of the edits.
- While a note waits for your choice, the version of the device that asks is only on that
  device, and maybe in Drive's trash. Other devices do not show that it waits.
- Two devices that make the same folder at once can leave two folders with one name on
  Google Drive. Smart Sync treats them as one.
- Google limits how fast files can be deleted. Deleting hundreds at once can show errors
  and ask you to confirm again, until all is done.
- Protection against overwriting relies on a check in Google Drive that works, but that
  Google does not document. Other apps that write to the folder do not use it.

More in [TECHNICAL.md](https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync/blob/main/TECHNICAL.md#known-limits).
