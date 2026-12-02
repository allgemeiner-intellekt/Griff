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
OLD_KEY_SERVICE="SuperCmd Safe Storage"
OLD_KEY_ACCOUNT="SuperCmd Key"
NEW_KEY_SERVICE="Griff Safe Storage"
NEW_KEY_ACCOUNT="Griff"
```

The owner's existing SuperCmd item uses account `SuperCmd Key`. Seed the Griff
item with account `Griff`, the account configured by
[Electron 41.2.1](https://github.com/electron/electron/blob/v41.2.1/shell/browser/electron_browser_main_parts.cc#L558-L562)
for an app named Griff. The packaged app on the owner's Mac showed the same
secret under account `Griff Key` after first launch.

## 1. Preflight

Each check must pass before continuing; report and stop on any failure.

- You have the commit SHA and Actions run ID the owner wants installed. Download
  and verify the DMG with `node scripts/personal-build.mjs download <run-id>
  <sha> <empty-dir>` (see [cloud-build](../cloud-build/SKILL.md)). The DMG is
  `Griff-<version>-arm64.dmg`.
- `NEW_DIR` and `NEW_DIR.migrating` do not exist, and
  `security find-generic-password -s "$NEW_KEY_SERVICE"` finds nothing. If any
  of them exists, see [Leftover Griff state](#leftover-griff-state).
- `security find-generic-password -s "$OLD_KEY_SERVICE" -a "$OLD_KEY_ACCOUNT"`
  prints the expected item. Record its attributes without reading its password
  to the terminal. If the expected item is missing, stop and establish which
  item decrypts the old vault before choosing a different account.
- `OLD_DIR` exists and contains `settings.json` or `settings-location.json`.
  The latter means the owner moved settings to another folder (for example
  iCloud Drive); its `path` names the folder, which must contain
  `settings.json`. Record the path; step 4 handles it.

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
ditto "$OLD_DIR" "$NEW_DIR.migrating" && mv "$NEW_DIR.migrating" "$NEW_DIR"
```

If `ditto` fails, remove `$NEW_DIR.migrating`, fix the cause (often disk
space) and rerun. Done when both trees have the same file count and total
bytes; on a mismatch, remove `NEW_DIR` and rerun:

```sh
for d in "$OLD_DIR" "$NEW_DIR"; do
  find "$d" -type f | wc -l
  find "$d" -type f -exec stat -f%z {} + | awk '{s+=$1} END {print s}'
done
```

**External settings folder.** If `settings-location.json` exists, the copy
still points Griff at SuperCmd's external `settings.json`, and Griff would
write to it. Keep SuperCmd's file as the backup by giving Griff its own copy:

```sh
cp "<external folder>/settings.json" "$NEW_DIR/settings.json" \
  && rm "$NEW_DIR/settings-location.json"
```

Tell the owner: Griff now keeps settings locally; they can point it at a synced
folder again from Griff's settings once SuperCmd is retired.

## 5. Copy the Keychain key

Create the Griff item with the same secret, readable by `Griff.app` only
(`-T`). Run it as one shell invocation so the secret stays in a variable and
never reaches output; it is briefly visible in `security`'s arguments, which
only the owner's own processes can see.

```sh
(
  KEY="$(security find-generic-password -s "$OLD_KEY_SERVICE" -a "$OLD_KEY_ACCOUNT" -w)" \
    && [ -n "$KEY" ] \
    && security add-generic-password -s "$NEW_KEY_SERVICE" -a "$NEW_KEY_ACCOUNT" -T "$NEW_APP" -w "$KEY" \
    && [ "$(security find-generic-password -s "$NEW_KEY_SERVICE" -a "$NEW_KEY_ACCOUNT" -w)" = "$KEY" ] \
    && echo "keychain copy verified"
)
```

macOS asks twice whether `security` may read an item: once for the SuperCmd
item, once for the Griff item during the check. The owner clicks **Allow**
both times, not **Always Allow**, so `security` is not added to either item's
access list.

Done when it prints `keychain copy verified`. If the old secret could not be
read (prompt denied), nothing was created; retry after the owner allows access.
If a Griff item was created but does not verify, delete it
(`security delete-generic-password -s "$NEW_KEY_SERVICE" -a "$NEW_KEY_ACCOUNT"`) and retry.

## 6. Rewrite absolute paths

Clipboard history stores each image entry as an absolute path into the data
directory (`clipboard-history/history.json`). Left alone, those entries keep
pointing at SuperCmd's copy and disappear once it is deleted.

1. List JSON files that mention the old directory, outside installed extension
   code (`extensions/`) and the bundled runtime (`bun/`):
   `grep -rlF --include='*.json' "$OLD_DIR/" "$NEW_DIR" | grep -v -e "$NEW_DIR/extensions/" -e "$NEW_DIR/bun/"`
2. For each file listed, rewrite the prefix (JSON writes `/` unescaped, so a
   literal replacement is exact):
   ```sh
   OLD="$OLD_DIR/" NEW="$NEW_DIR/" perl -pi -e 's/\Q$ENV{OLD}\E/$ENV{NEW}/g' "<file>"
   ```
3. Done when step 1 lists nothing. Report every file rewritten, and every file
   that still matches `grep -rlF "$OLD_DIR/" "$NEW_DIR"` (under `extensions/`,
   `bun/`, or non-JSON such as LevelDB in `Local Storage/`); leave those
   unchanged.

## 7. Launch and accept

1. Open Griff. The owner approves Gatekeeper (ad-hoc signed build). If macOS
   asks whether Griff may use "Griff Safe Storage", the owner clicks **Always
   Allow**: that grants Griff, the item's owner, not `security`.
2. Grant permissions: ask the owner which apps SuperCmd was enabled for in
   **System Settings → Privacy & Security** (Accessibility, Input Monitoring,
   Screen Recording, Automation, Calendars, Camera, Files and Folders), and
   have them enable Griff in the same places. Restart Griff afterwards.
3. `security dump-keychain | grep -c '"svce"<blob>="Griff Safe Storage"$'`
   prints `1`. Record the account shown by `security find-generic-password -s
   "$NEW_KEY_SERVICE"`; expect `Griff` or `Griff Key`. Confirm that Griff
   decrypts the vault in the AI acceptance check below. A matching service
   name alone does not verify the copied password.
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

## Leftover Griff state

Griff was launched before the copy, or an earlier attempt stopped partway.

1. Quit Griff. If `NEW_DIR` exists, ask the owner whether they entered anything
   in Griff worth keeping; if yes, stop and report.
2. Set aside whichever exists:
   - `NEW_DIR`: `mv "$NEW_DIR" "$NEW_DIR.unused-$(date +%Y%m%d%H%M%S)"`
   - `NEW_DIR.migrating`: `rm -rf "$NEW_DIR.migrating"` (an incomplete copy)
   - the Keychain item: read its actual account with
     `security find-generic-password -s "$NEW_KEY_SERVICE"`. With the owner's
     approval, delete the confirmed leftover using that exact service and
     account. The account may be `Griff` or `Griff Key`.
3. Return to preflight.

## Cleanup

Only when the owner explicitly asks, after Griff has been in daily use: delete
`SuperCmd.app`, `OLD_DIR`, and the `SuperCmd Safe Storage` Keychain item. Each
is the last backup of SuperCmd data, so confirm each deletion separately.
Before deleting `OLD_DIR`, rerun `grep -rlF "$OLD_DIR/" "$NEW_DIR"` and tell the
owner which Griff files still reference it.

## Later Griff builds

Replacing `Griff.app` with a newer build (including the `v1.0.0` release) keeps
the bundle ID and data directory; no migration is needed. Ad-hoc signing may
require the owner to re-approve Gatekeeper, the Keychain prompt and permissions.
