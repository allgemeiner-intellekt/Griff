# Maintaining Griff

Griff is the owner's personal macOS launcher, independently maintained from
SuperCmdLabs/SuperCmd. Upstream changes are not merged. Treat source code,
`package.json`, and `.github/workflows/personal-build.yml` as the source of
truth.

## Start here

- Compilation, tests, checks, packaging, or build artifacts: follow
  [cloud-build](.agents/skills/cloud-build/SKILL.md). Run on GitHub where
  possible and report the exact commit SHA.

## Behavior to preserve

These invariants hold unless the owner explicitly changes them:

- Keep Griff's identity (name, bundle ID, URL schemes in
  `src/shared/app-identity.ts` and `package.json`), user-data location,
  settings, preferences, credentials, and external integrations intact.
  Identifiers stored in user data (built-in owner `supercmd`, command IDs)
  keep their old names. Data left by removed features (Raycast extensions,
  retired AI integrations) stays on disk, unread. Treat read failures as
  failures, never as absent data.
- Chinese IME composition: Enter confirms composition without launching; the
  following Enter launches normally. The input method owns candidate navigation
  and cancellation.
- HyperKey: preserve the configured source key and tap behavior. Shortcut
  combinations insert no characters and ordinary typing resumes.
- Griff has no extension runtime. Add features as native commands; script
  commands (Raycast script-command format) are the only user-supplied commands.
- No-view commands stay silent and report progress through the existing status
  bridge.

## Where changes belong

- Main owns OS operations, persistence, and native process lifetimes. Put new
  feature logic in a focused module and wire IPC in `src/main/main.ts`.
- Keep IPC changes in sync across `src/main/main.ts`, `src/main/preload.ts`, and
  `src/renderer/types/electron.d.ts`.
- `App.tsx` composes hooks and routes views. Put state and effects in `hooks/`,
  rendering in `views/` or `components/`, and pure helpers in `utils/`. Keep
  resource creation and cleanup under one owner.
- For async work, define the cancellation owner, completion validity, and cache
  visibility; test overlapping operations.
- Prefer a small interface that owns a real responsibility over pass-through
  wrappers.
- Icons and logos are generated: edit `brand/griff-mark.mjs`, run
  `npm run generate:brand`, and commit `brand/generated/`. The renderer shows
  the mark only through `src/renderer/src/brand/GriffMark.tsx`.

## Copy and verification

- When adding, renaming, or removing UI copy, update every locale under
  `src/renderer/src/i18n/locales/` from `en.json` with matching key paths and
  interpolation tokens; translate each locale.
- Test through the production interface rather than source-text assertions.
  Report skipped tests and separate CI evidence from macOS permission, physical
  keyboard, and real-extension acceptance.
- Keep each PR focused, cite the exact commit SHA and verification evidence, and
  record remaining limitations.
