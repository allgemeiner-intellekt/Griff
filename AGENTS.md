# Maintaining SuperCmd

Personal fork for the owner's daily use. Treat source code, `package.json`, and
`.github/workflows/personal-build.yml` as the source of truth.

## Start here

- Feature inventory, adding/changing/removing a feature, or evaluating upstream
  changes: read [personal-requirements](.agents/skills/personal-requirements/SKILL.md)
  (skip for ordinary bug fixes whose intended behavior is clear).
- Compilation, tests, checks, packaging, or build artifacts: follow
  [cloud-build](.agents/skills/cloud-build/SKILL.md). Run on GitHub where
  possible and report the exact commit SHA.

## Behavior to preserve

These invariants hold unless the owner explicitly changes them (including via a
recorded decision in `personal-requirements`):

- Keep app identity, user-data location, settings, preferences, credentials,
  installed extensions, and external integrations intact. Treat read failures as
  failures, never as absent data.
- Chinese IME composition: Enter confirms composition without launching; the
  following Enter launches normally. The input method owns candidate navigation
  and cancellation.
- HyperKey: preserve the configured source key and tap behavior. Shortcut
  combinations insert no characters and ordinary typing resumes.
- Extension compatibility: fix in SuperCmd, not in installed extension source.
  Keep the host React instance shared with extensions.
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
- Implement Raycast behavior in focused modules under
  `src/renderer/src/raycast-api/` and export through `index.tsx`.
- For async work, define the cancellation owner, completion validity, and cache
  visibility; test overlapping operations.
- Prefer a small interface that owns a real responsibility over pass-through
  wrappers.

## Copy and verification

- When adding, renaming, or removing UI copy, update every locale under
  `src/renderer/src/i18n/locales/` from `en.json` with matching key paths and
  interpolation tokens; translate each locale.
- Test through the production interface rather than source-text assertions.
  Report skipped tests and separate CI evidence from macOS permission, physical
  keyboard, and real-extension acceptance.
- Keep each PR focused, cite the exact commit SHA and verification evidence, and
  record remaining limitations.
