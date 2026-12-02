# Source ownership

Use this map to choose where a change belongs. Paths are relative to the
repository root. The main process is still large; the table describes actual
ownership rather than a proposed directory structure.

## Processes and IPC

The main process starts at `src/main/main.ts`. It owns windows, global shortcuts,
IPC registration, and much of the native process orchestration. A renderer calls
`window.electron`, implemented in `src/main/preload.ts`; its declared contract is
`src/renderer/types/electron.d.ts`. These contracts are maintained separately, so
check all three locations when changing a payload or adding a method.

`src/renderer/src/main.tsx` selects the window's root app by URL hash. It loads the
launcher, settings, extension store, notes, canvas, and prompt roots separately.
Preserve that split when moving imports. The launcher permits real Node built-ins
for extensions; do not assume every renderer has the same isolation or globals.

`src/native/` contains macOS helpers. `scripts/build-native.mjs` and packaging
configuration determine what ships. A helper present in source is not evidence
that it exists in the installed app.

## Change map

| Responsibility | Main owner | Renderer owner |
| --- | --- | --- |
| Available commands and discovery | `src/main/commands.ts` | `App.tsx`, `hooks/useLauncherWindowShownHandler.ts` |
| Root result ranking and sections | `src/shared/root-search-ranking-state.ts` normalizes shared ranking state | `hooks/useLauncherCommandModel.ts`, `utils/root-search-ranking.ts`, `utils/root-search-sections.ts` |
| Command execution and view routing | `runCommandById` in `src/main/main.ts` | `hooks/useLauncherCommandExecution.ts`, `hooks/useAppViewManager.ts` |
| Keyboard and composition | Global/native shortcuts in `src/main/main.ts` and `src/native/` | `hooks/useLauncherKeyboardControls.ts`, `utils/keyboard.ts` |
| Files and file icons | `src/main/file-search-index.ts`, file IPC in `main.ts` | `App.tsx`, `FileSearchExtension.tsx`, `utils/launcher-file-results.ts` |
| Browser history and tabs | `src/main/browser-search-history.ts`, `src/main/browser-tabs.ts` | `hooks/useBrowserSearch.ts`, `hooks/useBrowserResultsController.ts` |
| Web search and bangs | `src/main/web-search-bangs.ts` and web-search IPC | `hooks/useWebSearchController.ts`, `utils/web-search-bangs.ts` |
| Extension acquisition/building | `src/main/extension-registry.ts`, `src/main/extension-runner.ts` | `settings/StoreTab.tsx`, `settings/ExtensionsTab.tsx` |
| Extension execution and compatibility | Extension IPC in `src/main/main.ts` | `ExtensionView.tsx`, `raycast-api/` |
| Background command scheduling | Script and extension runners | `hooks/useBackgroundRefresh.ts`, `hooks/useMenuBarExtensions.ts` |
| Settings and credentials | `src/main/settings-store.ts`, `src/main/safe-storage.ts`, `src/main/extension-preferences-store.ts` | `settings/`, `utils/extension-preferences.ts` |
| Quick links and scripts | `src/main/quicklink-store.ts`, `src/main/script-command-runner.ts` | `QuickLinkManager.tsx`, launcher execution hooks |
| AI chat and cursor prompts | `src/main/ai-provider.ts`, `src/main/ai-chat-store.ts`, streaming IPC | `hooks/useAiChat.ts`, `hooks/useCursorPrompt.ts`, corresponding `views/` |
| Clipboard history | `src/main/clipboard-history-store.ts` (entries, durability, image lifetime), `clipboard-manager.ts` (monitoring, pasteboard writes), `clipboard-session.ts` (open view: lifetime, queries, change signal, paste and copy), `clipboard-history-query.ts` (search, summaries, by-offset read), `clipboard-thumbnails.ts` (bounded cache) | `utils/clipboard-list-controller.ts` (loaded rows, selection, stale results), `ClipboardManager.tsx` (rendering), `hooks/useClipboardSession.ts` (unmounting, notices) |
| Local [memory record](memory-diagnostics.md) | `src/main/memory-diagnostics.ts`, `memory-diagnostics-electron.ts` | `hooks/useMemoryDiagnosticsViews.ts` |
| Crash recovery | `src/main/renderer-recovery.ts` and window wiring | `main.tsx`, `utils/reload-budget.ts` |

Renderer paths in the last column are under `src/renderer/src/`.
`src/shared/root-search-ranking-state.ts` owns ranking state normalization and
limits; renderer ranking helpers compute match scores and ordering.

## Boundaries introduced by the first maintenance PRs

The [audit](maintenance/2026-11-03-audit.md#implementation-and-evidence) links the
independent PRs that introduce these owners. When working on a branch that has
not included those PRs, use the baseline locations above.

| Owner | Responsibility | Integration point |
| --- | --- | --- |
| `src/main/command-catalog-cache.ts` | Discovery generations, shared refresh work, stale fallback, retry and publication | `commands.ts` owns discovery; `main.ts` subscribes to publication |
| `src/main/extension-install.ts` | Staging, per-name exclusion, replacement and recovery | `extension-registry.ts` acquires candidates and `extension-runner.ts` builds them |
| `src/main/extension-archive.ts` | Validate the complete archive before confined extraction | Registry download paths |
| `src/main/applescript.ts` | Interpreter process, stdin/output limits, termination and settlement | The `run-applescript` IPC handler |
| `src/renderer/src/utils/background-scheduler.ts` | Stable due times, in-flight exclusion and retired-task guards | `hooks/useBackgroundRefresh.ts` owns feature-specific effects |
| `src/shared/file-search-text.ts` | Unicode name normalization and tokenization | Main file index and renderer file-result filter |

Credential durability stays in `src/main/safe-storage.ts`: callers receive
success only after file replacement, and caches reflect that committed state.
These interfaces keep ownership explicit without changing public extension APIs.

## Trace a feature before editing it

For a launcher command, trace discovery in `commands.ts`, the `get-commands`
bridge, command modeling, keyboard selection, and execution. Cache publication
and renderer notification are separate events; a change is not visible merely
because disk state changed.

For an extension, trace acquisition, bundle construction, `ExtensionView` require
resolution, and the focused compatibility module. See the
[runtime map](raycast-runtime.md) for files and current isolation limits.

For persistent state, find the disk owner and every in-memory or localStorage
copy. A successful return used to authorize deletion of a legacy copy must mean
the replacement is durable. Preserve unreadable encrypted data.

For timers or native processes, find creation, replacement, callbacks, and
cleanup together. A completion from an old instance must not modify the new
instance. A fresh object containing equivalent command metadata should not
reset an unchanged schedule.

## Clipboard view

Main is the only owner of the history. The view asks for a bounded page of
summaries and for one item's details, and asks again only when main signals a
change; it never polls and never receives the whole history. Types are in
`src/shared/clipboard-view.ts`.

`src/main/clipboard-session.ts` alone decides how long a view lives: a successful
paste or copy ends it, hiding the launcher starts the pop-to-root timeout, and a
reload, crash, or closed window ends it. Ending releases everything main holds
for the view and tells the renderer to unmount it. Do not add a second timer or
reset rule for this view in the renderer.

The selection is an item id. Actions act on the id and content version they were
triggered with. Rows reach the view only through `place()` in the controller; a
row the user deleted here, or is deleting, cannot be acted on. Ids do not come
back within a session (see the store's supported environment).

## Documentation ownership

`AGENTS.md` contains shared working rules; `CLAUDE.md` only routes to it. The
[personal requirements](../.agents/skills/personal-requirements/SKILL.md) record
the owner's feature decisions. The [cloud build skill](../.agents/skills/cloud-build/SKILL.md)
owns build and artifact procedures. `package.json` and the workflow remain the
source of commands and runner configuration.

`docs/dev-notes/` and `docs/superpowers/` are historical records, not current
acceptance evidence. The [maintenance audit](maintenance/2026-11-03-audit.md)
records source findings against a fixed baseline; its follow-up items need their
own tests before a fix can be called verified.

## AI configuration and transport

`src/shared/ai-models.ts` owns the fixed OpenAI menu, default, and model-setting
normalization. Settings hydrate and save through that normalization. Legacy
explicit OpenAI IDs remain selected until changed. Custom retains its existing
address, authentication, model and URL options. Retired credentials remain in
the vault; this upgrade does not delete secrets or existing memory files.

OpenAI text requests use `/v1/responses` with streaming events, full local message
history as `input`, optional `instructions`, and `store: false`. GPT-5/6 reasoning
models omit temperature. Custom continues using Chat Completions. Removed
provider model identifiers fail before any transport request. Ask AI, inline
prompts and default extension requests share this router.
Supermemory retrieval and writes are retired; chat history stays in ai-chat-store.

## Retired built-in voice features

The owner requested removal of Whisper and Read in PR #10. Their command entries,
settings, recording/transcription/correction/playback IPC, renderer overlays,
onboarding steps, and dedicated native transcribers/audio helpers are removed.
The native hotkey-hold monitor remains because ordinary Fn shortcuts use it.
HyperKey and input-monitoring onboarding remain supported.

`src/shared/retired-commands.ts` identifies retired command IDs. Settings omit
those hotkeys at load/save, command discovery filters stale disk entries, and
execution rejects old IDs. Old model downloads, inactive settings and vault
secrets are retained on disk; the app does not access the retired speech services.
Selection capture and text replacement remain shared by Inline AI Prompt.
