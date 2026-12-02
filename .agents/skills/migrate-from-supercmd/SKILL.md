---
name: migrate-from-supercmd
description: Install Griff on the owner's Mac and migrate data, credentials and login item from SuperCmd, with acceptance checks and rollback.
disable-model-invocation: true
---

# Migrate from SuperCmd to Griff

Griff is SuperCmd renamed. It has its own bundle ID, so macOS treats it as a new
app: a new data directory, a new Keychain item, new permissions. Griff contains
no migration code; this procedure does the migration from outside the app.

SuperCmd's data stays untouched the whole time and is the **backup**. Every
step below copies; nothing moves or deletes SuperCmd data. Rollback is always
"go back to SuperCmd".

Owner-only actions: macOS permission grants, Gatekeeper approval, Keychain
access prompts, Login Items switches, physical-keyboard checks. Guide the owner
through these and record the outcome they report; mark anything not confirmed
as **unverified**.

## Names

```sh
OLD_APP="/Applications/SuperCmd.app"
NEW_APP="/Applications/Griff.app"
OLD_DIR="$HOME/Library/Application Support/SuperCmd"
NEW_DIR="$HOME/Library/Application Support/Griff"
OLD_KEY_SERVICE="SuperCmd Safe Storage"   # account "SuperCmd"
NEW_KEY_SERVICE="Griff Safe Storage"      # account "Griff"
```

Electron names its safe-storage Keychain item `<app name> Safe Storage` with
account `<app name>`; Griff sets its app name to `Griff` at startup.

## 1. Preflight

Each check must pass before continuing; report and stop on any failure.

- You have the commit SHA and Actions run ID the owner wants installed. Download
  and verify the DMG with `node scripts/personal-build.mjs download <run-id>
  <sha> <empty-dir>` (see [cloud-build](../cloud-build/SKILL.md)). The DMG is
  `Griff-<version>-arm64.dmg`.
- `NEW_DIR` does not exist. If it does, Griff has been launched before: see
  [Griff launched too early](#griff-launched-too-early).
- `security find-generic-password -s "$NEW_KEY_SERVICE"` finds nothing (same
  branch as above if it does).
- `security find-generic-password -s "$OLD_KEY_SERVICE"` prints an item whose
  `"acct"` is `"SuperCmd"` and `"svce"` is `"SuperCmd Safe Storage"`. Record
  the full attribute list in the report. If the attributes differ, stop: the
  naming convention above does not hold on this Mac.
- `OLD_DIR` exists and contains `settings.json`.
- If `OLD_DIR/settings-location.json` exists, settings live in the folder it
  names (for example iCloud Drive). The copy keeps that pointer, so Griff and
  SuperCmd will share that one `settings.json`. Tell the owner and record the
  path in the report.

## 2. Quit SuperCmd

1. Ask the owner to switch SuperCmd off in **System Settings → General → Login
   Items**, so it does not start next to Griff after a reboot.
2. `osascript -e 'quit app "SuperCmd"'`.
3. Done when `pgrep -fl '[S]uperCmd\.app/'` prints nothing (helpers included;
   the bracket keeps the pattern from matching the shell that runs it).

## 3. Install Griff without launching it

Mount the DMG, copy `Griff.app` to `/Applications`, unmount. Launching now would
create an empty data directory and a fresh Keychain key, so leave it closed
until step 7.

## 4. Copy the data directory

```sh
ditto "$OLD_DIR" "$NEW_DIR.migrating"
mv "$NEW_DIR.migrating" "$NEW_DIR"
```

Done when both trees have the same file count and total bytes:

```sh
for d in "$OLD_DIR" "$NEW_DIR"; do
  find "$d" -type f | wc -l
  find "$d" -type f -exec stat -f%z {} + | awk '{s+=$1} END {print s}'
done
```

## 5. Copy the Keychain key

Create the Griff item with the same secret. The owner approves the Keychain
access prompts for `security`. Run it as one shell invocation so the secret
stays in a variable and never reaches output:

```sh
KEY="$(security find-generic-password -s "$OLD_KEY_SERVICE" -a "SuperCmd" -w)" \
  && [ -n "$KEY" ] \
  && security add-generic-password -s "$NEW_KEY_SERVICE" -a "Griff" -w "$KEY" \
  && [ "$(security find-generic-password -s "$NEW_KEY_SERVICE" -a "Griff" -w)" = "$KEY" ] \
  && echo "keychain copy verified"; unset KEY
```

Done when it prints `keychain copy verified`. If the old secret could not be
read (prompt denied), nothing was created; retry after the owner allows access.
If a Griff item was created but does not verify, delete it
(`security delete-generic-password -s "$NEW_KEY_SERVICE" -a "Griff"`) and retry.

## 6. Rewrite absolute paths

Clipboard history stores each image entry as an absolute path into the data
directory (`clipboard-history/history.json`). Left alone, those entries keep
pointing at SuperCmd's copy and disappear once it is deleted.

1. List JSON files that mention the old directory:
   `grep -rlF --include='*.json' "$OLD_DIR/" "$NEW_DIR" | grep -v -e '/extensions/' -e '/bun/'`
2. For each file listed, rewrite the prefix (JSON writes `/` unescaped, so a
   literal replacement is exact):
   ```sh
   OLD="$OLD_DIR/" NEW="$NEW_DIR/" perl -pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/g' "<file>"
   ```
3. Done when step 1 lists nothing. Report every file rewritten, and any
   non-JSON file that still matches `grep -rlF "$OLD_DIR/" "$NEW_DIR"`
   (for example LevelDB under `Local Storage/`); leave those unchanged.

## 7. Launch and accept

1. Open Griff. The owner approves Gatekeeper (ad-hoc signed build) and the
   Keychain prompt "Griff wants to use … Griff Safe Storage" with **Always
   Allow**.
2. Grant permissions: ask the owner which apps SuperCmd was enabled for in
   **System Settings → Privacy & Security** (Accessibility, Input Monitoring,
   Screen Recording, Automation, Calendars, Camera, Files and Folders), and
   have them enable Griff in the same places. Restart Griff afterwards.
3. Check `security find-generic-password -s "$NEW_KEY_SERVICE"` still returns
   one item and no second item was created.
4. Run the acceptance checklist below.
5. Login item: if SuperCmd started at login, Griff now appears in **Login
   Items** (it applies the copied setting on launch). Otherwise ask the owner
   whether to turn on **Settings → General → Start at Login**.

### Acceptance checklist

Record pass / fail / unverified for each:

- Settings and global launcher hotkey as before; app shows as Griff in the Dock,
  menu bar and Activity Monitor.
- Command hotkeys and aliases trigger the same commands.
- Clipboard history: text entries and image previews present.
- Notes and canvases present; a pre-migration `supercmd://notes/<id>` link opens
  the note; "Copy Deeplink" now yields `griff://…`.
- Quick links and snippets present; snippet expansion works.
- Installed extensions listed and launch; their preferences kept.
- AI: provider and API key present (vault decrypts); one AI request succeeds.
- HyperKey: configured source key and tap behavior; combinations insert no
  characters.
- Chinese IME: Enter confirms composition without launching; the next Enter
  launches.

Any failure in the vault, settings or hotkeys rows: roll back.

## 8. Report

- Commit SHA and run URL of the installed build.
- Preflight Keychain attributes, files rewritten in step 6, leftover matches.
- Checklist results, CI evidence kept separate from on-Mac results.
- Owner actions still pending (permissions, Login Items, physical-keyboard
  checks).

## Rollback

1. `osascript -e 'quit app "Griff"'`; switch Griff off in Login Items.
2. Switch SuperCmd back on in Login Items and open SuperCmd.

SuperCmd's data and Keychain item were never modified, so nothing needs
restoring. Leave Griff's copy in place for diagnosis unless the owner asks.

## Griff launched too early

Griff created its own data directory and Keychain key before the copy.

1. Quit Griff. Ask the owner whether they entered anything in it worth keeping;
   if yes, stop and report.
2. `mv "$NEW_DIR" "$NEW_DIR.unused-$(date +%Y%m%d%H%M%S)"`
3. `security delete-generic-password -s "$NEW_KEY_SERVICE" -a "Griff"`
4. Return to preflight.

## Cleanup

Only when the owner explicitly asks, after Griff has been in daily use: delete
`SuperCmd.app`, `OLD_DIR`, and the `SuperCmd Safe Storage` Keychain item. Each
is the last backup of SuperCmd data, so confirm each deletion separately.

## Later Griff builds

Replacing `Griff.app` with a newer build (including the `v1.0.0` release) keeps
the bundle ID and data directory; no migration is needed. Ad-hoc signing may
require the owner to re-approve Gatekeeper, the Keychain prompt and permissions.
