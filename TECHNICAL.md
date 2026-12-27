# Smart Sync technical notes

## Install

Install Smart Sync from the
[Obsidian Community directory](https://community.obsidian.md/plugins/gdrive-smart-sync),
or in Obsidian: **Settings → Community plugins → Browse**, search for
**Smart Sync**, then **Install** and **Enable**. Obsidian keeps it updated.

### Pre-releases with BRAT

Pre-releases (versions such as `0.5.0-beta.1`) are published on GitHub only.
To try one, use [BRAT](https://github.com/TfTHacker/obsidian42-brat):

1. Install and enable BRAT from Community plugins.
2. BRAT → **Add beta plugin** → `https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync`.
3. Enable **Smart Sync** in Community plugins.

BRAT installs the files attached to the latest GitHub release, pre-releases
included, and can keep them updated.

## Setup

Do steps 1 and 2 once, then step 4 on every device. Step 3 is only needed if
you prefer a terminal or want a token for another tool.

### 1. Pick a Google account

Use a Google account dedicated to this vault, not your personal one. Smart
Sync asks for full Drive access (see [below](#why-the-full-drive-scope)), so
a leaked token would expose everything in that account's Drive.

### 2. Create an OAuth client in Google Cloud

**Set up a Google client** on the Google account page of the settings has every
step below, with buttons to Google's pages.

Google has two ways. **Personal mode** is the short one, for one Google account:

1. Sign in to Google Cloud with the account from step 1. Only the account that
   creates the client can use it.
2. Open [Personal mode](https://console.cloud.google.com/auth/overview/personal).
   Keep **Create a new project** and choose **Desktop app**. Leave **Use this
   client for an AI-powered agent** off, tick **I agree to the Google API
   Services: User Data Policy** and press **Continue**. Press **Download JSON**: Google shows the client secret only
   this once.
3. Open the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com),
   check that the new project is selected at the top, and press **Enable**.
4. Paste everything in the downloaded file into **OAuth client ID** in Smart Sync.
   That fills in the ID and the secret.

A client made this way needs no verification, shows no warning when you sign in,
and its sign-in does not end after 7 days
([Google's page on it](https://support.google.com/cloud/answer/15544987)). It
cannot be changed to the other kind later.

**The other way** is for several Google accounts, or when Personal mode is not
offered:

1. **Create a project**: project picker → **New project**. Any name works.
2. **Enable the Drive API** for it, as above.
3. **Configure the consent screen**: **Google Auth Platform → Get started**. Enter
   an app name (for example _Vault sync_) and your email, choose **External**,
   enter your email as the contact, agree to the policy and press **Create**.
4. **Publish**: under **Audience**, press **Publish app** so the status reads
   **In production**. In _Testing_, sign-ins end after 7 days and sync stops. You do
   not need to submit the app for verification.
5. **Create the client**: **Clients → Create client**, type **Desktop app**, any
   name. Press **Download JSON** and paste it as in step 4 above.

When you sign in with a client of this kind, Google warns that it has not verified
the app.

### 3. Get a refresh token (optional)

**Sign in with Google** on the Google account page (step 4) does this for you,
on desktop and on phones. The methods below end with the same kind of token
and are useful if you want one token for every device, or for rclone on a
backup server.

Unless the client was made in Personal mode, Google warns that the app is not
verified. Press
**Advanced → Go to \<app name\> (unsafe)**: it is your own client, so the
warning is expected.

Treat the result like a password. Anyone holding it together with the client
ID and secret can read and change the whole Drive of that account.

#### Method 1: rclone (simplest)

On a computer with [rclone](https://rclone.org/downloads/) installed:

```bash
rclone authorize "drive" "<client ID>" "<client secret>"
```

A browser opens; sign in with the account from step 1 and approve. rclone then
prints the token between `Paste the following into your remote machine --->`
and `<---End paste`. Recent versions print a long string starting with `eyJ`,
older ones a JSON object; Smart Sync accepts either.

`"drive"` without further options asks for the full `drive` scope, which is
what Smart Sync needs. The same token also works as the remote for a backup
server running rclone.

#### Method 2: browser and curl (no rclone)

1. Open this URL in a browser, with your client ID filled in:

   ```
   https://accounts.google.com/o/oauth2/v2/auth?client_id=<client ID>&redirect_uri=http://127.0.0.1:53682&response_type=code&scope=https://www.googleapis.com/auth/drive&access_type=offline&prompt=consent
   ```

2. Approve access. The browser then fails to load a `127.0.0.1` page, and that is
   expected, nothing is listening there. What matters is the address bar:

   ```
   http://127.0.0.1:53682/?code=4/0AX4...&scope=https://www.googleapis.com/auth/drive
   ```

3. Copy the value of `code=` (everything up to the next `&`).
4. Exchange it for a token, within a few minutes:

   ```bash
   curl -s https://oauth2.googleapis.com/token \
     --data-urlencode "client_id=<client ID>" \
     --data-urlencode "client_secret=<client secret>" \
     --data-urlencode "code=<the code>" \
     --data-urlencode "grant_type=authorization_code" \
     --data-urlencode "redirect_uri=http://127.0.0.1:53682"
   ```

5. The response is JSON containing `refresh_token`. Paste the whole response,
   or just that value, into Smart Sync.

`access_type=offline` and `prompt=consent` are what make Google return a
refresh token; without them you only get an access token that expires in an
hour.

#### Method 3: reuse a token you already have

A refresh token is not tied to a device. If you already connected one device,
or set up a backup server with rclone using the same client, that token works
everywhere. Copy it from the other machine's `rclone.conf` instead of creating
a new one.

Google allows up to 100 live refresh tokens per client and account; creating
the 101st quietly invalidates the oldest. Reusing one token avoids ever
thinking about that limit.

### 4. Connect each device

In Obsidian, install Smart Sync (see [Install](#install)), then open
**Settings → Smart Sync**.

If another device is already set up, export its settings there (Advanced →
**Export settings**, with _Include the sign-ins_ and a passphrase), and
on this device press **Set up from another device** on the Google account
page, paste the export and enter the passphrase. That covers everything
below. Otherwise:

1. Open **Google account** under Google Drive (it reads _Tap to connect_ or _Click to connect_) and
   paste the **OAuth client ID** (or the downloaded client JSON). A client ID
   that does not look like `….apps.googleusercontent.com` is outlined.
2. On the same page, paste the **OAuth client secret**. It is stored in the
   device's secure storage, not in synced files.
3. Press **Sign in with Google**. Google opens in the browser; choose the
   account from step 1 and allow access (press **Advanced → Go to \<app
   name\>** at the unverified-app warning; it is your own client). The browser
   then fails to load a `127.0.0.1` page: copy the whole address from the
   address bar, paste it under **Refresh token** and press **Connect**.
   A token from step 3 (the `eyJ…` string, the JSON, or only its
   `refresh_token` value) can be pasted there instead; with the client ID,
   secret and a token at hand, those three fields and **Connect** are all it
   takes. The Google Cloud steps are on the **Set up a Google client**
   page, linked from the same page.
4. **Base directory**: the Drive folder for this vault. It defaults to the
   vault name and is created on the first sync. Every device syncing the same
   vault must use the same folder.
5. Run the first sync from the command palette or the ribbon icon and review
   the tasks before confirming.

Connect verifies the token before saving anything. It gets an access token
with your client, checks that the grant is full `drive` rather than
`drive.file`, and reads the account. On success the **Google account** entry
shows the email, and its page keeps only _Connected as <email>_ and
**Forget on this device**; the client fields return after forgetting. The
check icon on the _Connected as_ row keeps testing access afterwards.

The same token can be used on every device. **Forget on this device** only
removes it locally. To revoke it everywhere, remove the app under
Google Account → Security → Third-party access; every device then needs a new
token.

### How Sign in with Google works

Google's device flow (enter a code on another screen) only allows
`drive.file`, and a local server to catch the browser's redirect works on
desktop but not on mobile. Smart Sync uses the authorization code flow with
PKCE and a loopback redirect nobody listens on: the browser shows an error
page whose address carries the code, and you paste it back. The plugin checks
the `state` value, trades the code at `oauth2.googleapis.com` with your client
and the PKCE verifier, and verifies the token like a pasted one. The verifier
lives only in memory until you paste the address; there is no local server
and no third party in between.

### Why the full `drive` scope

`drive.file` only grants access to files the app created itself. Files
another app puts in the same folder stay invisible. No error, they just
never sync. Full `drive` scope is what lets Smart Sync see them.

The trade-off: a leaked token opens the whole Drive of that account. Use a
Google account dedicated to your vault, not your personal one.

## Security model

| Rule                          | How                                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| No remote code                | The plugin never downloads or evaluates code at runtime. All modules are bundled at build time.      |
| No third-party servers        | Network calls go only to Google and the Git service you connect, plus any webhook URL you configure. |
| No credentials in the release | You bring your own OAuth client and access token; nothing is compiled in.                            |
| Exports sealed                | A settings export carries secrets and tokens only encrypted with your passphrase, or not at all.     |
| Secrets off disk              | Client secret and tokens live in Obsidian's secret storage, not in `data.json`.                      |
| Tokens stay with their server | A Git access token is stored per server and only sent there, over `https`.                           |
| No public notes by accident   | A public repository is refused unless _Allow a public repository_ is on.                             |

To report a vulnerability, or if a token leaks, see [SECURITY.md](SECURITY.md).

`data.json` holds settings and the client ID, no secrets. The default
exclusion rules skip the whole config folder (`.obsidian/`), so plugin
settings and the device-specific workspace files never sync. If you keep the
vault in git or another sync tool as well, exclude them there too:

```
.obsidian/plugins/gdrive-smart-sync/data.json
.obsidian/workspace.json
.obsidian/workspace-mobile.json
```

## How it works

### Pieces

```mermaid
flowchart LR
    subgraph Device["Obsidian (each device)"]
        Vault[("Vault files")]
        VaultFs["Local file system<br/>(vault adapter)"]
        Engine["Sync engine<br/>list · decide · run tasks"]
        DriveFs["Google Drive file system<br/>(paths ↔ Drive file ids)"]
        MW["Request pipeline<br/>bearer token · retry · rate limit"]
        IDB[("IndexedDB<br/>sync records per account<br/>merge base texts")]
        Secret[("Secret storage<br/>client secret · refresh token")]
        Data[("data.json<br/>settings · client ID")]
    end
    Drive[("Google Drive<br/>base directory")]
    Other["Other apps<br/>(AI assistant, backup server)"]

    Vault <--> VaultFs <--> Engine <--> DriveFs --> MW --> Drive
    Engine <--> IDB
    MW -.-> Secret
    Other <--> Drive
```

The engine only ever talks to two file systems: the vault and the Drive
folder. Everything else is a wrapper around one of them (cancellation, memory
limits, the base-directory prefix, smart merge's base-text capture) or around
the HTTP request (access token, retry, rate limit). The **records** in
IndexedDB remember what each file looked like on both sides after the last
successful sync; they are what turns "the file differs" into "this side
changed".

### One sync

```mermaid
flowchart TD
    T["Trigger<br/>manual · realtime · startup · scheduled"] --> L
    L["List vault and Drive in parallel<br/>apply inclusion / exclusion rules"] --> R
    R["Load records from IndexedDB"] --> D
    D["Decide per path<br/>(table below)"] --> M
    M["Detect moves<br/>delete + create of the same file → move"] --> C
    C{"Confirm?"}
    C -->|"manual sync"| C1["Review all planned changes"]
    C -->|"automatic sync with local deletions"| C2["Confirm deletions<br/>or re-upload instead"]
    C -->|"otherwise"| X
    C1 --> X
    C2 --> X
    X["Run tasks in parallel<br/>upload · download · mkdir · move · remove · resolve conflict"] --> U
    U["Each finished task updates its record"] --> S
    S["Report: completed · failed · cancelled"]
```

Sync requests that arrive while a sync is running are queued and merged into
one run with the options of the strongest trigger (manual, then startup, then
scheduled, then realtime). Realtime syncs in fast mode skip the Drive scan
and reuse the last listing, so remote changes arrive with the next full sync.
A failed task leaves its record untouched, so the next sync retries it.

### Deciding a file

"Changed" means different from the record, i.e. from the last sync.

| Record | Vault | Drive | Action                                                                                     |
| ------ | ----- | ----- | ------------------------------------------------------------------------------------------ |
| no     | yes   | no    | Upload                                                                                     |
| no     | no    | yes   | Download                                                                                   |
| no     | yes   | yes   | Same contents: just record it. Otherwise: resolve conflict                                 |
| yes    | yes   | yes   | Only Drive changed: download · only vault changed: upload · both changed: resolve conflict |
| yes    | yes   | no    | Vault changed: upload again · unchanged: delete from vault (confirmed in auto-sync)        |
| yes    | no    | yes   | Drive changed: download again · unchanged: delete from Drive                               |
| yes    | no    | no    | Forget the record                                                                          |

Same contents means the same size and, on a first sync, the same MD5 checksum.
Drive reports the checksum of its files; the vault's copy is only read when the
sizes match.

Folders follow the same idea. A deleted folder is only removed on the other
side if nothing inside it changed since the last sync; otherwise it is
recreated.

### Sync strategies

The sync strategy decides which operations a sync plans. It is a per-device
setting, stored in the plugin's own settings and never uploaded, so two
devices can disagree. In normal use every device should stay on
_Bidirectional_.

| Strategy          | What a sync does                                                                                                                                                              | Deletes                                                                                       | When to use it                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Bidirectional** | Compares vault, Drive and the record of the last sync, then moves each file in whichever direction changed. Changes on both sides go to the conflict resolve strategy.        | Both ways. A file deleted on one side and unchanged on the other is deleted on the other too. | Always, unless you are repairing something.                                           |
| **Mirror local**  | Makes Drive an exact copy of the vault. Every file is uploaded; anything on Drive that is not in the vault is deleted. Nothing is ever downloaded and no conflict can happen. | Remote only, and without asking.                                                              | Once, to push a known-good vault over a damaged Drive folder. Switch back afterwards. |
| **Mirror remote** | Makes the vault an exact copy of Drive. Every file is downloaded; anything in the vault that is not on Drive is deleted. Nothing is ever uploaded and no conflict can happen. | Local only, and without asking.                                                               | Once, to restore a device from Drive. Switch back afterwards.                         |

Both mirrors still go through the usual safety nets, including the mass
deletion check described under [Sync behavior](#sync-behavior): a manual sync lists every
operation first while _Confirm operations in manual sync_ is on, and vault
deletions are confirmed in automatic syncs while _Confirm deletions during
auto-sync_ is on. Deletions on the Drive side are never confirmed, which is
true of _Bidirectional_ as well. Drive deletions land in Drive's trash while
_Delete to trash_ is on, and vault deletions follow Obsidian's own trash
setting (system trash, the vault's `.trash` folder, or permanent).

Pick the source side carefully: _Mirror remote_ on a device whose vault is the
only good copy overwrites that copy with whatever Drive happens to hold.

A mirror run is not free: it compares sizes and recorded ids first, so files
that already match are only recorded, not transferred again.

### Conflict resolve strategies

A conflict is one specific situation: both the vault copy and the Drive copy
changed since the last sync, so neither can be called the newer state of the
same edit. Only _Bidirectional_ produces conflicts. The strategy is also
per-device, so if two devices resolve the same conflict differently the vault
ends up with whatever each device decided.

| Strategy                 | What happens to your two versions                                                                                                                                                              | Anything lost?                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Rename and keep both** | For users who want a second file every time. The version with the newer modified time keeps the name and the other is saved as `note.conflict.md`, on both sides, or under the next free name. | No.                                                   |
| **Smart merge**          | Combines the two versions, using the copy from the last sync. Non-overlapping edits are combined; where they clash, the file waits until you choose.                                           | No. The version you do not keep is replaced.          |
| **Latest survives**      | The version with the newer modified time is copied over the other one.                                                                                                                         | Yes, the older version, without a prompt.             |
| **Keep local**           | The vault version is uploaded over the Drive version.                                                                                                                                          | Yes, the Drive version.                               |
| **Keep remote**          | The Drive version is downloaded over the vault version.                                                                                                                                        | Yes, the vault version.                               |
| **Skip**                 | Nothing. The file is left alone on both sides and no record is written, so the next sync sees the same conflict again.                                                                         | No, but the two sides stay out of sync until you act. |

Notes that matter in practice:

- Modified times come from two different machines. A device with a wrong clock
  can make an old edit look newer, which is why _Latest survives_ is not the
  default.
- Smart merge and _Rename and keep both_ do nothing when both versions have the
  same contents.
- **Smart merge** combines `.md`, `.markdown` and `.canvas` files. Properties are
  merged by name, and of two _last modified_ properties the later one stays. It
  needs the text from the last sync, which it keeps on the device for each of
  these files while it is the selected strategy. Without it, and for every other
  kind of file, any difference is yours to choose.
- _Skip_ is the safe choice while you investigate: it never writes, but the
- _Skip_ is the safe choice while you investigate: it never writes, but the
  conflict is reported on every sync until the strategy changes or one side
  stops differing.

### Choosing between versions

Smart merge never makes a second file or writes markers into a note. A file it
cannot combine stays as it is on both sides, and everything else keeps syncing.

- A notice that stays until you tap it says _1 file needs your choice_, also on
  phones. The same line is at the top of the settings, and the command **Choose
  between versions** does the same as its **Choose** button.
- The screen shows this device's version and the other one, side by side or, on a
  phone, below each other. Only the passages that differ are shown, with the
  words marked. Edits that did not clash are already in both. Images are shown;
  other files show their date and size.
- **Keep this device's** or **Keep Google Drive's** replaces the other version
  everywhere. **Keep both files** saves the other one next to it as
  `note.conflict.md` (with GitHub, the name holds the device and the time).
  **Decide later** changes nothing.
- **Do the same for the other files that wait** answers the rest at once, which
  helps on a first sync between two copies that differ.
- Automatic syncs never open the screen. If a file changes while the screen is
  open, the choice is not used and the file waits again.
- What waits is remembered per device. It is settled as soon as the two sides are
  the same again, for example after a choice on another device.

With GitHub it works the same way. With both syncs on, choosing also pulls the
files that wait from the repository.

## Settings

Defaults are what a fresh install uses. _Recommended_ is for a vault that
other apps also write to (for example an AI assistant writing into an inbox
folder); for a vault only you edit, the defaults are fine except where noted.

Two labels appear next to some setting names; hold or hover one to see its
meaning:

- **Match**: keep this setting the same on every device.
- **Speed**: tuning this setting can make syncs faster.

Sync strategy and Conflict resolve strategy each open a page that lists the
options with a one-line explanation: the sync strategies with a small Vault ⇄
Drive diagram, the conflict strategies split into _Nothing lost_ and _Replaces
one version_. The entry shows the current choice, with a warning while a
Mirror or a version-replacing strategy is selected.

The main screen is grouped by purpose:

- **Last sync** with Start sync and the history. While this device is not
  connected, **Connect your Google account** sits right under it and opens the
  account page.
- **Where it syncs**: Google Drive, GitHub, or both. In GitHub mode the settings
  that only concern Drive are hidden.
- **How it syncs**: Sync strategy, Conflict resolve strategy, When to sync
  (the entry shows your choice) and Filter rules (the rule count).
- **Deletions**: Never delete on Drive and Delete to trash.
- **Google Drive**: Google account and Base directory.
- **GitHub** (or the service you picked): see
  [GitHub and other Git hosts](#github-and-other-git-hosts).
- **Advanced**, then the Help and support card (its title opens the help
  page), [Support](#support) and, at the end, **About** with the credits.

| Entry            | Holds                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| When to sync     | [Features](#features)                                                                                                                              |
| Filter rules     | [Filter rules](#filter-rules)                                                                                                                      |
| Advanced         | [Controls](#controls), Google Drive (Drive scan), [Miscellaneous](#miscellaneous), Smart merge, [Webhooks](#webhooks), [Development](#development) |
| Help and support | The setup guide, a bug report, a feature request and the problem report                                                                            |

### General

| Setting                   | Default       | Recommended   | What it does                                                                                                                                                                                                                                                          |
| ------------------------- | ------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Last sync                 | none          | none          | When this device last synced and how it ended, with a **Start sync** button that runs one now (greyed out while a sync is running).                                                                                                                                   |
| Storage backend           | Google Drive  | Google Drive  | The only backend, so the row is hidden. It appears once a second backend exists. The connection check is on the Google account page.                                                                                                                                  |
| Sync strategy             | Bidirectional | Bidirectional | Which direction files move in. _Mirror local_ / _Mirror remote_ make one side an exact copy of the other and delete the rest, so keep them for repairs. See [Sync strategies](#sync-strategies).                                                                      |
| Conflict resolve strategy | Smart merge   | Smart merge   | What happens when both sides changed the same file. The default merges edits to a note and lets you choose where they clash; _Latest survives_, _Keep local_ and _Keep remote_ silently discard one. See [Conflict resolve strategies](#conflict-resolve-strategies). |

### Google Drive

| Setting               | Default       | Recommended          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google account        | Not connected | your account         | Sub-page with the account setup in two sections. Connecting: client ID and client secret, then either Refresh token with Connect, or (after an _or_) Sign in with Google. Then the Google Cloud steps (_Set up a Google client_, marked Guide, ending with a Sign in with Google step) and Set up from another device. The entry shows the connected email, or what to do next (_Tap/Click to connect_, _Client secret missing_, _Client ID missing_) with a warning. |
| OAuth client ID       | none          | your client          | On the Google account page. See [Setup](#setup). Saved in plugin settings. Hidden once connected.                                                                                                                                                                                                                                                                                                                                                                     |
| OAuth client secret   | none          | your client          | On the Google account page. Saved in the device's secure storage. Hidden once connected.                                                                                                                                                                                                                                                                                                                                                                              |
| Refresh token         | none          | token from rclone    | On the Google account page, with **Connect**. Verified before saving. Connect points at the first field still empty instead of calling Google. After Sign in with Google, the browser address goes here.                                                                                                                                                                                                                                                              |
| Connection            | —             | —                    | On the Google account page once connected: the status icon and **Test connection**, which checks Drive with this device's sign-in and says how it went.                                                                                                                                                                                                                                                                                                               |
| Set up another device | —             | —                    | On the Google account page once connected, with the client on this device: **Export settings**, to import with _Set up from another device_.                                                                                                                                                                                                                                                                                                                          |
| Base directory        | vault name    | same on every device | Drive folder that holds the vault. The folder button next to it browses your Drive and can create a folder. Every device syncing this vault must use the same one.                                                                                                                                                                                                                                                                                                    |
| Delete to trash       | on            | on                   | Deletions go to Drive's trash (kept 30 days) instead of being permanent.                                                                                                                                                                                                                                                                                                                                                                                              |
| Drive scan            | Full scan     | Full scan            | How the Drive side is listed each sync. See _Drive scan_ under [Sync behavior](#sync-behavior).                                                                                                                                                                                                                                                                                                                                                                       |

### Features

| Setting                      | Default        | Recommended               | What it does                                                                                                                                                                                                                     |
| ---------------------------- | -------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When to sync                 | At an interval | your choice               | **Only when I press Sync**: nothing starts by itself. **At an interval**: a sync starts at the interval and at no other time. **Custom**: the switches below, each on its own. GitHub follows its own [setting](#push-and-pull). |
| Interval                     | 15 min         | 5–30 min                  | With _At an interval_. A plain number means minutes, and the shortest is 1 min. It also counts while Obsidian is closed or in the background: when it has passed, a sync starts as you come back.                                |
| Realtime sync                | off, 5 s       | desktop: on · mobile: off | Syncs shortly after you edit a file.                                                                                                                                                                                             |
| Realtime sync fast mode      | on             | on                        | Realtime syncs reuse the last remote listing instead of scanning Drive, so they only push your own changes. Remote changes arrive with the next startup, scheduled or manual sync.                                               |
| Sync when leaving Obsidian   | on             | on                        | Syncs as soon as Obsidian goes to the background or loses focus, but only if files changed since the last sync. On mobile this is what pushes a note you just wrote before you switch apps.                                      |
| Sync a note when you open it | on             | on                        | Opening a note syncs just that note first, so a newer version from Drive arrives before you edit. At most every 30 s, and every 2 minutes per note; not while paused, offline or syncing. Fastest with Drive scan: Changes only. |
| Startup sync                 | on, 5 s        | on                        | Syncs once after Obsidian starts.                                                                                                                                                                                                |
| Scheduled sync               | on, 15 min     | on, 5–15 min              | Periodic full sync; this is what picks up files other apps add to Drive.                                                                                                                                                         |

The rows from _Realtime sync_ down belong to _Custom_.

Automatic syncs do not get in the way while you write: they wait until you have not
typed for 15 seconds. A note that you change after a sync looked at it is never
replaced or deleted by that sync. The next one takes your newer version, and merges
it if it changed on Drive as well.

### Controls

| Setting                 | Default    | Recommended | What it does                                                                                                                                         |
| ----------------------- | ---------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preview sync            | —          | —           | Lists what a sync would do now (the same list as the confirm dialog, read-only) and changes nothing: no files, records or Last sync. Also a command. |
| Max file size           | off, 30 MB | off         | Skips files above the limit.                                                                                                                         |
| Max request concurrency | on, 50     | on, 50      | Parallel requests. Lower it (e.g. 10) if you see Drive rate-limit errors.                                                                            |
| Min request interval    | off        | off         | Minimum pause between requests.                                                                                                                      |
| Max memory consumption  | on, 100 MB | on, 100 MB  | Caps memory used for file contents during a sync; lower on old phones.                                                                               |

### Filter rules

| Setting         | Default                                                                              | Recommended | What it does                                       |
| --------------- | ------------------------------------------------------------------------------------ | ----------- | -------------------------------------------------- |
| Exclusion rules | VCS folders, `node_modules`, OS junk files, Office lock files, `.trash`, `.obsidian` | defaults    | Glob patterns that are never synced.               |
| Inclusion rules | none                                                                                 | none        | Patterns synced even if an exclusion rule matches. |

Right-click a file or folder → **Exclude from sync** adds an exclusion rule
for exactly that path (`/path/note.md`, or `/path/folder/` for a folder, case
sensitive); on an excluded one the item reads **Include in sync** and removes
the rule. The notice has an **Undo** link.

### Miscellaneous

| Setting                            | Default | Recommended | What it does                                                                                                                                                                    |
| ---------------------------------- | ------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Custom headers                     | none    | none        | Extra HTTP headers; not needed for Google Drive.                                                                                                                                |
| Show status text                   | on      | on          | The status bar item shows the sync status next to its icon; off leaves the icon. Hover it for the status, click it for these settings.                                          |
| Notice sync status on mobile       | on      | on          | Shows progress as a notice on mobile.                                                                                                                                           |
| Avoid auto sync when offline       | on      | on          | Skips automatic syncs without a connection.                                                                                                                                     |
| Confirm operations in manual sync  | on      | on          | Lists the planned changes before a manual sync runs. Untick a row to skip it, or press its undo button to run the opposite (see _Undo one change_ under Sync behavior).         |
| Confirm deletions during auto-sync | on      | **on**      | Before an automatic sync deletes local files (because they were deleted in Drive), asks first; you can re-upload instead. This is the guard against another app deleting notes. |

### Webhooks

| Setting                | Default | Recommended | What it does                                                                                                                         |
| ---------------------- | ------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Before a sync          | empty   | empty       | POSTs `{event, vault, at, trigger, tasks?}` as JSON when a sync starts. `https` only; logs show the origin, never the path or query. |
| After a sync           | empty   | empty       | POSTs `{event, vault, at, result, completed, failed, error?}` when it ends.                                                          |
| Only when files change | on      | on          | Skips both webhooks when a sync finds nothing to do, and holds the start until the sync has planned work.                            |

Both are off while empty. Failures are logged and never stop a sync. Whatever
you put here receives requests from your devices, so use an endpoint you
trust; the payload carries the vault name, not its contents.

### Support

| Setting          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Help and support | Tap the title for the Help and support page, which lists the same items with their labels. Icons for the setup guide, a bug report, a feature request, and **Problem report**: versions, settings with secrets, addresses and file names removed, and the last 300 log lines, shown in a window to select and paste into a bug report. Both reports open GitHub's issue form with the plugin version, Obsidian version and platform filled in. Nothing leaves the device until you submit the form yourself. |

### Development

| Setting                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Clear records                   | Forgets what was synced before. The next sync treats every file present on both sides as a conflict or a new file. Only for recovery.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Forget this device's folder tag | Forgets this device's `driveBridgeVaultId` tag (see Layout, above). The next sync adopts whatever the folder currently carries, or writes a new one. Only if a sync fails because the folder is tagged for another vault.                                                                                                                                                                                                                                                                                                                                                      |
| Export logs to file             | Writes the sync log into the vault for troubleshooting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Skipped files                   | How many files keep failing and are left out of syncs; **Retry** clears the list so they are tried again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Export settings                 | Shows the settings that differ from the defaults as JSON to copy (the Drive folder, client and account always travel), or saves it in the vault; the row then says where the last saved file is, with a button to open it, while it is still there (the file syncs to Drive like any note, never to a Git repository). With _Include the sign-ins_, the client secret and refresh token are added sealed with a passphrase (PBKDF2-SHA256, 310,000 rounds, AES-GCM); without it they are left out. Device state (last sync, skipped files, files kept on Drive) never travels. |
| Import settings                 | Pastes an export: every setting it leaves out goes back to its default, so both devices end up the same. Shows how many settings change, asks for the passphrase if the Google account is included, and asks before replacing an account this device already has. The imported token is verified like a pasted one.                                                                                                                                                                                                                                                            |
| Reset to defaults               | At the bottom of Advanced, after a confirmation. Every setting goes back to its default, including filter rules, strategies, automatic sync, controls and webhooks. The Google account, OAuth client, base directory, backend and sync records are kept.                                                                                                                                                                                                                                                                                                                       |

## GitHub and other Git hosts

**Where it syncs** picks one of three modes. Use the same one on every device.

| Mode                    | What happens                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Google Drive            | Drive syncs your devices. No Git host is contacted.                                                                                  |
| GitHub                  | A repository syncs your devices, both ways, when you push, pull or start a sync. Google is not contacted.                            |
| Google Drive and GitHub | Drive syncs your devices. The repository gets a copy when you push, and what changed there comes in when you [pull](#push-and-pull). |

The two never write to the vault by themselves in the same mode: two engines
that each think a file was deleted or edited by the other would undo each
other's work.

### Push and Pull

GitHub waits for you. Both are buttons in the settings and commands, so they can
have a hotkey: **Push changes to the repository** and **Pull changes from the
repository**.

**Push** saves everything that changed in the vault as one commit. With Google
Drive on, Drive syncs first, so the commit has what your other devices changed
too. What changed in the repository and was not pulled yet stays as it is there;
the notice says how many changes can be pulled.

**Pull** works like this:

1. With Google Drive on, Drive syncs first, so the vault is up to date before it
   is compared.
2. You review what changed in the repository: new files, edits, moves and
   deletions. Anything you turn off stays out and is offered again next time.
3. What you kept comes into the vault. Edits on both sides are merged; where
   they clash, you [choose](#choosing-between-versions). Deleted files go to the trash you chose in
   Obsidian.
4. With Google Drive on, Drive syncs again, so your other devices get it. The
   result, merged notes included, goes to the repository with your next push: a
   pull never makes a commit.

With GitHub alone, **Start sync** does both at once.

**Sync with GitHub automatically** is off. On, each sync with Google Drive also
pushes, and with GitHub alone [When to sync](#features) decides.
Pulling next to Google Drive always stays yours to start.

With Google Drive on, what a pull deletes or renames goes from Drive as well, even while _Never delete
on Drive_ is on: you reviewed it, and the file would otherwise stay on Drive and
on your other devices under its old name. A folder goes with its last file, but
only when nothing else is in it on Drive. A file that changed on Drive meanwhile
comes back into the vault instead. Files you delete in the vault yourself still
follow _Never delete on Drive_. A pull that deletes many files asks once more
before Drive follows. With _Delete to trash_ on (the default), Drive keeps
deleted files in its trash for 30 days.

The Sync strategy has to be **Bidirectional**: a mirror would undo
the pull.

### Where the two can conflict

With Google Drive and GitHub both on:

| Situation                                                                                   | What happens                                                                                                                                                                                                         | Handled    |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A note is edited in the vault and in the repository                                         | A push leaves that note out and says so. A pull merges both edits and asks only where they clash.                                                                                                                    | Yes        |
| A note is edited in the vault and deleted in the repository                                 | The edit wins: the note goes back to the repository.                                                                                                                                                                 | Yes        |
| A note is deleted in the vault and edited in the repository                                 | The review offers the edited note. Turned off, it stays deleted in the vault.                                                                                                                                        | You decide |
| A note is renamed on one side and edited on the other                                       | A push leaves it out. A pull gives one note with the new name and the edit, unless the two versions differ too much to be recognised.                                                                                | Yes        |
| A deletion or rename is pulled                                                              | It applies to Drive and your other devices too, also while _Never delete on Drive_ is on. **Pulled deletions also apply to Google Drive** turns that off.                                                            | Yes        |
| A file deleted or changed in the repository, on a device that has no record of it there     | The device looks in the last 100 commits for what all devices last had. Found, the change counts as made in the repository, and the next pull offers it. Further back, it is taken for a new file, or you are asked. | Partly     |
| A file is written again in the repository under the name of one that is still kept on Drive | The new file replaces the one Drive kept.                                                                                                                                                                            | Yes        |
| The same note is edited on two devices, and Drive merges it, before the first push finishes | A push can leave the note out although nobody edited the repository. The pull merges it, or asks.                                                                                                                    | Partly     |
| Another device syncs while you pull                                                         | Drive settles it like any two edits, with your conflict strategy.                                                                                                                                                    | Yes        |
| Files over 50 MB, hidden files and filtered files                                           | They are on Drive only, so the repository is not a complete copy.                                                                                                                                                    | By design  |
| One device uses GitHub mode and another Google Drive and GitHub                             | The same change arrives twice, by two ways, so you can be asked to choose for nothing. Use the same mode on every device.                                                                                            | No         |
| Another tool, such as Obsidian Git or the Google Drive app, syncs the same vault folder     | Smart Sync cannot see it and may take its half-finished changes for edits. Turn the other tool off.                                                                                                                  | No         |

### Set up a repository

1. Create an empty **private** repository, for this vault only.
2. In **Where it syncs**, pick a mode with GitHub.
3. Paste the address of the repository into **Repository**. The service is
   recognised from it. For your own GitLab, Gitea or GitHub Enterprise server,
   pick the **Service** too.
4. Press **Create token**, then paste the token into **Access token**.
5. Press **Test**, then **Start sync**.

| Service                  | Token                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub                   | Fine-grained personal access token. Under _Repository access_ select only this repository; under _Permissions_ set _Contents_ to _Read and write_.     |
| GitLab                   | Personal or project access token with the `api` scope.                                                                                                 |
| Gitea, Forgejo, Codeberg | Access token with read and write access to repositories.                                                                                               |
| Bitbucket Cloud          | Repository access token with the _repository write_ scope, or an Atlassian API token written as `email:token`. Bitbucket Data Center is not supported. |

A fine-grained GitHub token has an expiry date. When it passes, syncs fail with
a message about the token until you enter a new one.

### Settings

| Setting                                     | Default        | What it does                                                                                                                                  |
| ------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Service                                     | GitHub         | The kind of server. Public services are recognised from the address.                                                                          |
| Repository                                  | none           | Its `https` address, or `owner/name`.                                                                                                         |
| Access token                                | none           | In the device's secure storage, one per server. It travels in a settings export only with the sign-ins included.                              |
| Branch                                      | default branch | Another branch of the repository; it is created if it does not exist.                                                                         |
| Conflicts                                   | Smart merge    | GitHub mode only. Both edits are combined, and you choose where they clash. Or always keep both, the vault version or the repository version. |
| Allow a public repository                   | off            | Off, a sync with a public repository fails before anything is sent. Checked once each time Obsidian starts, and when these settings change.   |
| Push                                        | none           | See [Push and Pull](#push-and-pull). Shows when this device last pushed.                                                                      |
| Pull                                        | none           | See [Push and Pull](#push-and-pull).                                                                                                          |
| Pulled deletions also apply to Google Drive | on             | With both only. What a pull deletes or renames goes from Drive too, even while _Never delete on Drive_ is on.                                 |
| Sync with GitHub automatically              | off            | See [Push and Pull](#push-and-pull).                                                                                                          |
| Connection                                  | none           | How the last sync with the repository went and how many files were left out. **Test** checks the token and whether the repository is private. |

### What to expect

- Filter rules and Max file size apply to the repository too. Files over 50 MB
  never go there. Hidden files, the sync logs folder and saved settings exports
  are always left out.
- Each sync that changes something is one commit, named after the kind of device
  (_iPhone: 2 updated_).
- In GitHub mode, the mass deletion question, the review of planned changes,
  _Preview sync_ and _Sync this file_ work as they do with Drive. Files deleted
  elsewhere go to the trash you chose in Obsidian.
- As a backup, the copy follows the vault without asking again. A file you deleted
  while _Never delete on Drive_ is on stays in the repository as well.
- As a backup, what was edited, added or deleted in the repository stays as it is
  until you [pull](#push-and-pull).
- If a push fails, Last sync says _Push to GitHub failed_ with the reason. The
  Drive sync before it is not affected, and the next push catches up.
- A file deleted from the vault stays in the history of the repository. To remove
  it for good, rewrite the history or delete the repository.
- An empty repository first gets a `.gitattributes` file, which keeps Git
  programs from changing line endings.
- `.gitattributes` patterns with `filter=lfs` are respected: those files are kept
  in Git LFS. The plugin does not turn LFS on by itself.
- Repositories encrypted by Vault Sync for Git are refused, not read.

## Sync behavior

- **Conflicts:** Smart merge by default (`smartMerge`): Markdown edits are
  merged, and a file whose edits clash waits for your choice; the alternatives
  are described under
  [Conflict resolve strategies](#conflict-resolve-strategies).
- **Deletes:** remote deletions require confirmation during automatic sync
  (`confirmDeleteInAutoSync`).
- **Never delete on Drive:** on by default. With this switch on (main screen,
  under Deletions), nothing you delete in the vault is deleted on Drive; only
  what you [pull](#push-and-pull) from a repository is. A file or folder you
  rename or move is renamed on Drive too, once its contents match the synced
  version. A note you rename in Obsidian and also edit before the next sync is
  renamed there as well, then updated. Renamed and edited outside Obsidian, it goes up as a new
  note, and the old one stays on Drive. A deleted file stays on Drive and is marked as kept on this device, so later syncs neither
  delete it nor download it again. The mark goes when the file changes on
  Drive (the new version downloads), comes back in the vault, or is removed
  from Drive. Turning the switch off keeps existing marks; Reset to defaults
  keeps them too.
- **Mass deletions:** when one sync would delete more than max(50, 5% of the
  files) on the two sides together, it stops and asks. _Delete them_ runs the
  deletions; _Keep them_ (or closing the dialog) copies each file back to the
  side it was removed from, so the next sync does not try again. A manual sync
  whose task list was already reviewed is not asked twice.
- **Mass changes:** when one sync would upload, download or resolve more than
  max(100, half of the files) that were already in sync, it stops and asks.
  That many changes at once usually means a wrong setting or a problem, not
  edits. _Stop_ (or closing the dialog) ends the sync without changing
  anything. A first sync, which copies everything, is never asked.
- **Layout:** one vault maps to one Drive folder (`baseDirectory`). Listing is
  parent-based, so the real folder structure is mirrored. The folder carries a
  `driveBridgeVaultId` Drive `properties` tag: a random id this device keeps
  (IndexedDB, never exported with settings), written the first time it syncs.
  If the folder is later moved or renamed, the next sync finds it again by
  that tag instead of creating a fresh one. A second device of the same vault
  adopts the tag it finds; a folder already tagged for a different vault, or
  found only in the trash, fails the sync with a clear message rather than
  being taken over or recreated.
- **Drive scan:** _Full scan_, the default, lists the whole vault folder each sync, up to
  50 folders per request; the rest of your Drive is never listed.
  _Changes only_ keeps that list on the device (IndexedDB, with a Drive
  changes token) and asks Drive only what changed since. Google answers
  that for the whole account, names included; the plugin keeps only what is in the
  vault's folder. A folder new to the
  list, such as one restored from the trash, is listed with its contents. It
  falls back to a full scan on the first sync, once a day, for another
  account or folder, and whenever Drive rejects the token or a changes page fails.
  Clearing records drops the list too. The sync log names the scan each
  time: `Drive scan: changes only (3 change(s)).` or `Drive scan: full scan
(first sync).`, with the reason (first sync, daily check, another account,
  another folder, changes could not be read, setting).
- **Files that keep failing:** a file whose sync fails three times in a row
  goes on this device's skip list, with a notice naming it. Later syncs leave
  it out, and Last sync adds _1 file skipped_. **Retry** under Advanced →
  Development → Skipped files, or the _Retry skipped files_ command, clears
  the list.
- **File names:** a name this device can never write (a character Windows
  forbids, a byte order mark, or more than 255 bytes) goes on the skip list
  on its first failure, with the same notice. Two Drive names in one folder
  that differ only in letter case or Unicode form (`Note.md` and `note.md`, an
  NFC and an NFD `café.md`) would overwrite each other in a case-insensitive
  vault, so both, and everything under them if they are folders, are left out
  of the sync on both sides with a notice naming them, until one is renamed in
  Drive. Their records are kept. The comparison upper-cases the NFC name, so
  `I`, `i` and `ı` count as the same letter.
- **One file:** _Sync this file_ (command palette, the button in a note's
  header, or the file menu) syncs only that file and the folders above it,
  with the usual strategies. Other files and their records are left as they
  are.
- **Pausing:** _Pause automatic sync_ (on the _When to sync_ page, or
  the command palette) skips every automatic sync on this device until
  resumed; manual syncs still run. The status bar reads _Auto sync paused_,
  and adds _no sync for a while_ when scheduled syncs have not completed for
  twice their interval.
- **History and log:** the history icon on the Last sync row (or _Sync
  history_ in the command palette) lists the last 30 syncs on this device:
  time, result, trigger, what moved and the error. They are kept on the
  device, never synced or exported, and name no files. _Sync log_ shows the
  recent log in a window with **Select all**; the general log keeps its last
  500 lines.
- **Undo one change:** in the list a manual sync shows first, a row's undo
  button runs the opposite instead: a pending upload downloads the Drive
  version, a pending download uploads the vault version, a vault deletion
  (deleted on Drive) uploads the file again, and a Drive deletion (deleted in
  the vault) downloads it again. Undoing a deletion inside a deleted folder
  brings the folder back too, and undoing a folder deletion brings back what
  was deleted inside it. New files and conflicts have no undo; untick them to
  skip them. The row's icon shows what will run.
- **Drive storage:** once a day on each device, at startup, Smart Sync asks
  Google for the account's storage quota. When Drive is over 95% full or has
  under 200 MB left, a notice says so, since uploads fail once it is full. The
  Connection row on the Google account page shows how much is used.
- **Interrupted syncs:** each task records its result as soon as it finishes.
  If a sync stops halfway (Obsidian closed, offline, cancelled), the next one
  plans only what is left; finished uploads and downloads are not repeated.

### Known limits

- Two devices can change the same file in the same moment. Version 3 of Drive's
  API takes both writes, and one edit is lost. So changes to existing files go
  through version 2 with `If-Match`: Drive itself refuses the change if the file
  is no longer the one the plugin compared. The sync then compares again and
  merges, or asks. Google does not document this check; live tests confirmed it.
- Other apps that write to the folder without such a check can still replace an
  edit. Drive's version history then has the earlier text.
- Deleting a folder takes its files to the trash one by one, each only if it was
  not edited elsewhere, and the folder last. Everything the plugin deletes is
  marked in a property of the file. A note that is in the trash only because
  another device deleted its folder, without knowing of the note, is made again
  from a vault that has it. This also works after a restart, and when the device
  that deleted the folder never syncs again. Nothing is taken out of the trash,
  as Drive then brings back everything else in that folder.
- Deletions without that mark come from a person in Drive or from an earlier
  build, and may not know of the latest edits. A note that this device edited in
  the last 10 minutes, or in its last sync, is kept and sent again. All else in
  such a deletion is deleted in the vault. So what a device uploaded in its last
  sync comes back once if you delete it in Drive before that device syncs again.
  Delete it again then.
- A note that another device edited comes back when that device syncs. Until then
  the edit is in that device's vault and in Drive's trash.
- A deleted folder stays, on Drive or in the other vault, when it has files that the
  sync does not delete: those left out by a filter or the size limit, or a second
  version of a note.
- With _Delete to trash_ off, files are deleted for good, and the empty folder
  still goes to the trash.
- A new file has no earlier version to check. Two devices that create the same
  note at once make two files on Drive. The next sync of the device that made
  the later one merges the two texts, or asks. Two folders with the same name
  are treated as one.
- If one device renames and edits a note, or both rename it, before they have
  synced, you can end up with two notes, each with one of the edits.
- Drive revisions and trash are not a history. Keep a separate backup.

## Development

Requires [Bun](https://bun.sh) 1.4.2 or later.

```bash
bun install
bun run build          # output: dist/
bun tests              # all tests (not `bun test`)
bun check              # types, lint, format
bun fix                # auto-fix lint and format
```

### Repository layout

| Path               | Contents                                            |
| ------------------ | --------------------------------------------------- |
| `src/`             | Plugin core: sync logic, settings, UI               |
| `src/gdrive/`      | Google Drive backend                                |
| `src/git/`         | GitHub and other Git hosts; the engine in `engine/` |
| `src/smart-merge/` | Three-way text merge                                |
| `src/shared/`      | Shared utilities and storage                        |
| `test/`            | Tests, mirroring `src/`; helpers in `test/support/` |

### Test vault

A throwaway vault on your computer that loads the plugin straight from
`dist/`. Use a test Google account and a test Drive folder.

```bash
REPO=~/Desktop/obsidian/smart-sync   # this repository
VAULT=~/Desktop/smart-sync-test      # any empty folder
PLUGIN="$VAULT/.obsidian/plugins/gdrive-smart-sync"

cd "$REPO" && bun run build
mkdir -p "$PLUGIN"
for f in main.js manifest.json styles.css; do ln -sf "$REPO/dist/$f" "$PLUGIN/$f"; done
echo '["gdrive-smart-sync"]' > "$VAULT/.obsidian/community-plugins.json"
printf '# Welcome\n\nTest note.\n' > "$VAULT/Welcome.md"
```

The three build outputs are linked one by one instead of linking the whole
folder. The build clears `dist/`, and Obsidian writes the plugin's
`data.json` next to `main.js`; linking the folder would wipe your settings on
every build.

Then in Obsidian: **Open folder as vault**, pick the folder, answer
**Trust author and enable plugins**, and follow [Connect each
device](#4-connect-each-device).

### Development loop

```bash
bun dev   # rebuilds dist/ on every change, unminified with source maps
```

After a rebuild, run **Reload app without saving** from the command palette
to load the new code. The developer console (**Cmd+Option+I**) shows errors
and the plugin's log output.

### Test coverage

`bun coverage` prints the weighted totals and the least covered files, and
CI fails when they drop below `FLOOR` in `scripts/coverage-summary.ts`. Every
file under `src/` counts: `test/every-source.test.ts` imports them all, so a
file no test touches shows up as untested instead of being left out of the
totals. Settings rows and modals render against jsdom in the test preload. A
change keeps the floor where it is by coming with its tests; never lower it to
let a change through. The load test and device testing still check what jsdom
cannot, the real Obsidian layout.

Read the function figure first. Bun marks the lines of a class field arrow
function as run when the class loads, so a file can show most of its lines
covered while none of its functions ran; the function count does not have that
blind spot. Bun also miscounts a few functions that do run
(`src/modules/setting.ts`), which is why the function floor is not 100%. Only
what ships in `main.js` is measured: `bunfig.toml` leaves out `scripts/`, whose
tests still run but whose command-line glue (git, files, prompts) is not
counted.

### Release checklist

Unit tests do not run the settings in Obsidian; the strategy page bug in
0.1.11 (#46) shipped because of that. Before tagging a release that touches
the UI or sync, build (`bun run build`), reload the plugin in the test vault,
and check on desktop, then on a phone. For CSS changes, `bun visual` renders
the main rows at phone width in both themes first, as a quick look before the
real devices:

- **Main screen**: Last sync, the two strategy entries, _Never delete on
  Drive_, the Google Drive group, the sub-page entries, the Help row and the
  version footer all show; labels (Match, Speed) sit next to their names.
- **Strategy pages**: pick every option twice; each row keeps one radio, the
  entry value and warning follow.
- **Google account**: client ID and secret save on blur; Connect with an empty
  field shows a notice and focuses it; a malformed or `drive.file` token is
  rejected; a good token shows _Connected as_; **Forget on this device**
  returns to the Connect row; the connection check icon turns green, or red
  offline.
- **Sync**: a manual sync shows the confirm dialog (file tree, **Select all**,
  dimmed deselected rows) and progress; a note created in Obsidian reaches
  Drive; a file added to the Drive folder by another app reaches the vault;
  edits to different lines on both sides end merged; edits to the same line show
  _1 file needs your choice_, and each button of the screen does what it says.
- **Safety**: deleting 60 files in `test-files` triggers the mass-deletion
  question; _Keep them_ brings them back. Last sync shows a readable error
  when offline.
- **Dialogs**: Clear records and Reset to defaults ask first; Cancel changes
  nothing.
- **Idle state**: after a sync, the status bar text and ribbon icon reset.

### Releasing

1. Go through the [release checklist](#release-checklist).
2. Run `bun ver X.Y.Z`. It adds an empty `## vX.Y.Z - YYYY-MM-DD` section to
   `CHANGELOG.md` and stops; write the notes there. `bun changelog X.Y.Z`
   prints a draft from the milestone's closed issues (needs the GitHub CLI).
3. Run `bun ver X.Y.Z` again. It sets the version in `manifest.json` and
   `package.json`, adds it to `versions.json` with the current
   `minAppVersion`, and prints the commit, tag and push commands.
4. Push the `X.Y.Z` tag. CI checks that the tag and release files agree
   (`bun ver --check <tag>`), builds the plugin, attests the build and attaches
   `main.js`, `manifest.json` and `styles.css` to the GitHub release, which is
   what BRAT installs from. Tags containing `-` become pre-releases.
