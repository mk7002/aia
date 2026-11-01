# Backup and Mac migration

## What lives where

| Item | Location | In a FRIDAY backup? | How to move it |
|---|---|---|---|
| Application | `FRIDAY.app` / this repository | No | Reinstall or rebuild (`npm install && npm run dist:mac`). |
| Memory & knowledge | `~/FRIDAY/brain/` (Markdown) | Yes (memory and full) | Restore an archive, or copy the folder. |
| Settings (no secrets) | `~/FRIDAY/config/*.json` | Yes | Restored with the archive. |
| Conversations, tasks, tool history, activity, parity reports, memory metadata | `~/FRIDAY/database/friday.sqlite` | Full backups only | Restore a full archive. |
| Projects FRIDAY created | `~/FRIDAY/workspace/` | **No** | Push to a git remote or copy the folder; re-add if the path changes. |
| Your other repositories | wherever they are | No | Clone/copy as usual, then **Projects → Add existing project**. |
| Development toolchains | Flutter, Xcode, Android SDK, CocoaPods, Node, JDK… | No | Install on the new Mac; check **Settings → Application → Development toolchains**. |
| Anthropic API key | macOS Keychain-backed `~/Library/Application Support/FRIDAY/credentials.json` | **Never** | Re-enter it in Settings → AI on the new Mac. |
| Local AI models (future) | — | — | Not part of v0.1. |

## Where your data lives — and why a crash doesn't lose it

Everything FRIDAY knows is in **one folder you own** (default `~/FRIDAY`): Markdown memory, JSON settings, the SQLite database and the workspace. Writes are atomic and every brain edit keeps a backup, so an app crash leaves the folder intact. Even if FRIDAY will not start, you can copy that folder or restore an archive elsewhere.

- **First launch** asks where to keep this folder (default `~/FRIDAY`, or any folder you pick; picking a folder that already holds FRIDAY data uses it).
- **Settings → Memory → Data folder → Move or switch folder…**
  - empty/new folder → FRIDAY copies everything there, verifies the copy (database integrity check), and restarts using it; the old folder is kept untouched as a fallback;
  - folder that already contains FRIDAY data (e.g. an external disk from another Mac) → FRIDAY restarts using it.
- Avoid putting the **live** data folder in iCloud Drive/Dropbox/Google Drive/OneDrive: sync services can corrupt an open SQLite database. FRIDAY warns if you try. Use automatic backups to the cloud folder instead.

## Automatic backups (recommended)

**Memory → Backup & restore → Automatic backups**: choose a folder outside the data folder (iCloud Drive or an external disk), a frequency (daily/weekly) and how many to keep. FRIDAY checks a minute after launch and then hourly, writes a full backup (`friday-auto-<timestamp>.tar.gz`, written under a temporary name and renamed when complete), verifies it, and prunes older automatic archives. A backup is also made right away when the folder has none yet (new folder or newly connected disk). **Back up now** runs one immediately. Failures (e.g. disk not connected) are shown on the card and in Activity.

## Creating backups

**Memory → Backup & restore**:

- **Full backup** — `brain/`, `config/`, and a consistent snapshot of the SQLite database made with SQLite's online backup API (safe while FRIDAY runs).
- **Memory export** — `brain/` and `config/` only.

Archives are `~/FRIDAY/exports/backups/friday-<scope>-<timestamp>.tar.gz` and contain `manifest.json` with format version, app version, schema version and a SHA-256 checksum per file. Config files are checked for secrets before being included.

## Restoring

1. **Memory → Backup & restore → Choose archive…** FRIDAY extracts it to a temporary directory and validates: format, checksums, no unexpected files, no absolute/`..` paths or links, schema not newer than this build, SQLite `integrity_check`, no secrets.
2. Review the validation result and click **Restore this backup**.
3. FRIDAY creates a **full safety backup** of the current state first, closes the database, replaces `brain/`, `config/` (and the database for full backups), reopens and re-indexes.

To undo, restore the safety backup it reported.

## Migration checklist (old Mac → new Mac)

- [ ] On the old Mac: Memory → Backup & restore → **Full backup** (or use the newest archive from your automatic-backup folder). Note the archive path.
- [ ] Push or copy any projects in `~/FRIDAY/workspace/` and your other repositories.
- [ ] Copy the archive to the new Mac (AirDrop, external drive, cloud folder).
- [ ] On the new Mac: install Xcode CLT (`xcode-select --install`), Node ≥ 20.19, and your toolchains.
- [ ] Install FRIDAY (`./scripts/setup.sh`, then `npm run dist:mac` or `npm start`) and launch it once.
- [ ] Memory → Backup & restore → Choose archive → Restore.
- [ ] Sign in again: install Claude Code and run `claude` (subscription), or enter your API key → Settings → AI → **Test connection**.
- [ ] Projects → re-add repositories whose paths changed; **Refresh index** on each.
- [ ] Settings → Workspace → re-add authorized directories if their paths changed.
- [ ] Settings → Application → **Detect** toolchains to confirm builds will work.

## Manual alternative

With FRIDAY closed, copying the whole `~/FRIDAY` directory is also a valid migration (include `database/friday.sqlite-wal` if present). It never contains your API key.
