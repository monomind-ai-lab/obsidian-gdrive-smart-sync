# Changelog

All notable changes to this project will be documented in this file. The Google
Drive engine continues from Drive Bridge 0.5.7; its earlier changes are in
[its changelog](https://github.com/mmayadag/drive-bridge/blob/main/CHANGELOG.md).

## v0.1.0 - Unreleased

- First version of Smart Sync, made from Drive Bridge 0.5.7 and the engine of
  Vault Sync for Git 1.8.0.
- **Where it syncs**: choose Google Drive, GitHub, or both. With both, Drive
  syncs your devices and GitHub keeps a copy with its history.
  GitLab, Bitbucket, Gitea, Forgejo and Codeberg work in place of GitHub.
- **Push and Pull**: GitHub syncs when you press one of them. Push saves what changed
  in the vault as one commit, Pull brings in what changed on GitHub, deletions
  included, after you review it. **Sync with GitHub automatically** does it with
  every sync instead.
- **When to sync**: only when you press Sync, at an interval you choose, or custom.
  An interval that passed while Obsidian was closed is caught up when you return.
- Automatic syncs wait until you stop typing, and a note you edit while a sync runs
  is no longer replaced or deleted by it.
- Syncs that follow each other within seconds no longer take this device's own uploads
  for changes made elsewhere.
- After you confirm a review, the progress window no longer keeps asking with an empty list.
- A note renamed and also edited before the next sync stays one note, also when Obsidian closes
  right after several renames.
- A sync that fails before it starts says why in the progress window.
- Two devices that sync the same note at the same moment no longer overwrite each other. Drive
  refuses the later change, and the edits are merged or wait for your choice.
- The same note or folder created on two devices at once no longer hides or removes either text.
- A note added or edited in a folder that another device deletes at that moment is kept, also when
  Drive lists the note late and the other device is closed. The same goes for a folder that is
  deleted in Drive itself right after the edit.
- Deleting a folder on one device no longer deletes files in it that this device never had, because
  of its filters or size limit, or another version of a note. The folder stays with them.
- Two vaults on one computer no longer share what the plugin remembers about Drive.
- A folder deleted on one device keeps, or gets back, the notes that another device edits or adds
  in it at the same moment.
- Nothing syncs by itself before a Google account is connected.
- The settings explain every step in Google Cloud, with Google's shorter Personal
  mode first, and what to do when something goes wrong.
- A public repository is refused unless you allow it.
- First sync: files with the same size but different contents on the two sides
  are now treated as a conflict. Before, they were taken for the same file and
  the difference stayed unnoticed.
- **Choose instead of cleaning up**: edits that clash no longer make a
  `note.conflict.md` or put markers in the note. Only that file waits, and a
  screen shows both versions so you can keep one, or both. Google Drive and
  GitHub sync work the same way.
- Smart merge no longer loses a final line break or indentation, or joins lines
  that were added in the same place. It also merges notes that were only ever
  downloaded, canvases, and _last modified_ properties.
- With both, deletions and renames you pull from GitHub also apply to Google
  Drive. A setting turns that off.
- A note renamed on one device and edited on another stays one note.
- Removed: the donation link and the _Merge markers_ settings.
- A sync reads only the vault's folder on Google Drive. Before, the first sync, and
  one each day, listed every file in the account, which took minutes on a large
  Drive while the progress stayed at 0/1.
- A newly connected device no longer asks about notes that only changed on GitHub,
  and no longer brings back notes that were deleted or renamed there.
- A note renamed or moved in the vault is renamed on Google Drive too while
  _Never delete on Drive_ is on. Before, the old name stayed there and on your
  other devices, next to the new one.
- Files that share their size and modification time, such as files unpacked
  together, no longer swap contents on Google Drive when they are renamed.
