---
name: cloud-build
description: Compile, test, check, package, or retrieve GitHub build artifacts for Griff.
---

# Cloud build

Run compilation, tests, checks, and packaging on GitHub where possible to avoid
consuming local resources.

## Entry points

- Repo: `allgemeiner-intellekt/Griff`.
- Scope: Apple Silicon (`arm64`) only, ad-hoc signed without a Developer ID
  certificate or notarization, manual installation and updates.
- Workflow: [personal-build.yml](../../../.github/workflows/personal-build.yml).
  Commands, trigger paths, macOS runner selection (`auto` uses Avrea free quota
  first, then GitHub; overridable with `avrea` or `github`), and retention are
  authoritative in the workflow and [package.json](../../../package.json).
- Helper CLI: `node scripts/personal-build.mjs --help` for `dispatch`, `status`,
  `download`, and `verify`.

## Workflow

1. Commit and push changes to the fork. Push and PR runs execute Linux
   `portable-checks` and macOS `arm64` tests automatically for matched paths.
2. For an installer DMG or exact branch-head verification, dispatch manually:
   - CLI: `node scripts/personal-build.mjs dispatch <branch-or-tag> [--checks-only] --commit <full-sha>`
   - Browser: [Personal macOS Build](https://github.com/allgemeiner-intellekt/Griff/actions/workflows/personal-build.yml) → **Run workflow** with `package: true` and `expected_sha`.
   - If the ref has moved, target a branch or tag at the exact commit rather than
     substituting a newer tip. A new workflow file becomes dispatchable only
     after it lands on `main`.
3. Verify the run matches the exact commit SHA and record both the SHA and run
   URL. A checks-only run does not produce an installer.
4. For installer builds, download `griff-macos-arm64-<sha>` via
   `personal-build.mjs download` and verify its manifest and `SHA256SUMS`.
   Preserve verified installers separately if needed beyond workflow retention.

## Invariants and gotchas

- **Portable vs. macOS checks**: `portable-checks` runs on Linux with
  `npm ci --ignore-scripts --force` so Darwin-only `electron-liquid-glass`
  installs without running native scripts; macOS-only tests self-skip there.
  Portable success never replaces the macOS `arm64` job. Note that
  `build:renderer` (Vite) does not type-check TypeScript; `check:renderer-types`
  runs non-blocking in `portable-checks` and uploads `renderer-types-linux-<sha>`.
  PR workflows may test a merge commit rather than the branch head; use manual
  dispatch with `--commit <full-sha>` when exact branch-head evidence is needed.
- **Ad-hoc signing**: keep the `afterPack` hook
  ([sign-macos.cjs](../../../scripts/sign-macos.cjs)) paired with the workflow's
  `--verify` step. `mac.identity: null` alone leaves a linker-only signature
  that breaks macOS TCC identity matching.
- **In-app updates disabled**: keep `griff.updatesEnabled: false` in
  `package.json` (`ensureAppUpdaterConfigured` checks it before loading the
  updater; `--publish never` alone does not disable runtime checks).
- **Local replacement**: installing or replacing the running app is a separate
  task; the first switch from SuperCmd follows
  [migrate-from-supercmd](../migrate-from-supercmd/SKILL.md). Ad-hoc builds may require the owner to re-approve Gatekeeper or re-grant
  macOS TCC permissions; leave security switches to the owner and keep existing
  encrypted storage intact.
