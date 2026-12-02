<div align="center">
<p align="center">
  <img src="./supercmd.svg" width="96" height="96" alt="Griff logo">
</p>

<h1 align="center"><b>Griff</b></h1>
<h4 align="center">macOS Launcher + Raycast-Compatible Extensions + AI</h4>

<p align="center">A personal launcher for daily Apple Silicon use, independently maintained from <a href="https://github.com/SuperCmdLabs/SuperCmd">SuperCmdLabs/SuperCmd</a> (MIT).</p>
</div>

![Griff Screenshot](./assets/supercmd.png)

## Maintenance and Scope

Griff is maintained for the owner's daily macOS (Apple Silicon) workflows.
It started as a fork of SuperCmd and no longer tracks upstream:

- Builds and checks run through [GitHub Actions](.github/workflows/personal-build.yml)
  using ad-hoc signed `arm64` DMGs and manual updates (in-app auto-updates are disabled).
- Built-in Whisper, Read aloud, Supermemory, and non-OpenAI/Custom AI providers
  are retired; existing user data and credentials on disk are retained.
- For agent working rules and cloud build procedures, see [AGENTS.md](AGENTS.md).

## Key Features

- **Raycast extension compatibility** — `@raycast/api` and `@raycast/utils` shims; install extensions from the Raycast catalog
- **Raycast backup import** — import encrypted `.rayconfig` backups (settings, hotkeys, extensions, scripts, quicklinks, snippets, notes, and extension preferences)
- **AI chat & cursor prompt** — inline AI actions at your cursor and in-launcher chat backed by OpenAI or Custom OpenAI-compatible providers
- **Clipboard history** — persistent clipboard manager with `Cmd+1`–`9` quick-paste shortcuts
- **Snippet expansion** — keyboard-triggered text snippets
- **Quick links & script commands** — bookmark URLs and run custom shell/Python/Ruby scripts
- **Notes & Canvas** — lightweight in-launcher notes and freeform drawing
- **File search** — indexed file search with Unicode and protected-roots support
- **Calendar/schedule** — view today's events from EventKit
- **Window tiling** — 24 window placement commands (halves, thirds, quarters, center, fill, 10px nudge/resize)
- **Hyper key** — remap Caps Lock to a custom modifier with configurable tap behavior
- **System commands** — Sleep, Restart, Lock Screen, Log Out, Close All Apps, Empty Trash
- **Glassy UI** — liquid-glass styling with custom background image, blur, and opacity controls
- **Localization** — English, Chinese (Simplified/Traditional), Japanese, Korean, French, German, Spanish, Russian, and Italian

## Tech Stack

- Electron 41 (main process)
- React 18 + Vite 5 (renderer)
- TypeScript 5.3 + Tailwind CSS 3
- Swift / Objective-C native helpers under `src/native/` for macOS integrations

## Install

### GitHub Actions build (Apple Silicon)

1. Trigger the **Personal macOS Build** workflow on
   [Actions](https://github.com/allgemeiner-intellekt/Griff/actions/workflows/personal-build.yml)
   with `package: true`.
2. Download the `griff-macos-arm64-<commit>` artifact and verify its `SHA256SUMS`.
3. Open the `.dmg`, drag `Griff.app` to Applications, and launch it.

Switching from an existing SuperCmd install: follow
[migrate-from-supercmd](.agents/skills/migrate-from-supercmd/SKILL.md) before
the first launch, so settings, data and credentials carry over.

> **Note:** Installer builds are ad-hoc signed without a Developer ID certificate or notarization. On first launch (or after replacing the app), macOS may require approval under **System Settings → Privacy & Security** and renewed permissions.

### macOS Permissions

Grant permissions as prompted or manually in **System Settings → Privacy & Security**:

| Permission | Why | Required for |
| --- | --- | --- |
| **Accessibility** | Window management, keystroke injection | Window tiling, snippet expansion |
| **Input Monitoring** | Global hotkey detection (Fn shortcuts, launcher shortcut, HyperKey) | Core launcher functionality |
| **Automation (AppleScript)** | Selected text capture, system automation | Inline AI prompt, extension actions |
| **Calendars** | Reading today's events | Optional — schedule feature |

Restart the app after granting permissions if a permission check does not refresh immediately.

### Raycast Backup Import

Import encrypted Raycast `.rayconfig` backups from **Settings → General**. The
importer decrypts backups locally after prompting for the backup password.

- **Imported:** mapped settings, global launcher hotkey, command hotkeys,
  quicklinks, snippets, notes, installed Raycast extensions, extension
  preferences, script command folders, and disabled script/extension commands.
- **Skipped or partial:** AI chats, clipboard history, MCP server config, and
  Raycast aliases without a first-class field.

## AI Setup

Open **Settings → AI → LLM** to choose **OpenAI** or **Custom** and configure
credentials:

- **OpenAI** uses the Responses API (`/v1/responses`) with GPT-6.1 Terra as the
  default (plus GPT-6.1 Sol, GPT-6 Luna, and GPT-6 Astra). Explicit legacy OpenAI
  models stay selected until changed, and service errors are surfaced without
  silently switching models.
- **Custom** keeps the OpenAI-compatible Chat Completions protocol, base URL, API
  key, model name, and optional `/v1` URL suffix.
- Settings live at `~/Library/Application Support/Griff/settings.json`; API
  keys are stored in the encrypted safe-storage vault rather than plaintext JSON.
- Built-in Whisper, Read, and Supermemory integrations are retired in this fork;
  existing credentials, downloaded models, memory files, and chat history remain
  untouched on disk.

## Privacy

Griff sends no usage analytics. The extension store, extension bundles and the
Linear, Spotify and Jira OAuth relay still use the upstream backend
`api.supercmd.sh` ([#25](https://github.com/allgemeiner-intellekt/Griff/issues/25)).

## Development Setup

### Prerequisites

- **macOS** (required for Swift native helpers and packaging)
- **Node.js 22+** and **npm**
- **Xcode Command Line Tools** (`xcode-select --install` for `swiftc`)
- **Homebrew** (used at runtime to resolve `git` and `npm` for extension installation)

### Clone and build

```bash
git clone https://github.com/allgemeiner-intellekt/Griff.git
cd Griff
npm install
npm run build:native   # compile Swift helpers and native modules into dist/native/
npm run dev            # start TypeScript watch, Vite dev server, and Electron
```

### Useful commands

```bash
npm run dev                  # Local development (watch + Vite + Electron)
npm run build                # Build main, renderer, and native modules
npm run build:main           # Compile Electron main process TypeScript
npm run build:renderer       # Build renderer with Vite
npm run build:native         # Compile Swift helpers and native modules
npm test                     # Run automated test suite
npm run check:renderer-types # Run renderer TypeScript diagnostics
npm run check:i18n           # Check localization keys
npm run package:unsigned     # Build unsigned arm64 DMG locally
```

### Troubleshooting

| Problem | Solution |
| --- | --- |
| `swiftc: command not found` | Run `xcode-select --install` and restart your terminal |
| `npm install` fails on native modules | Update Xcode Command Line Tools (`softwareupdate --install -a`) |
| Hotkeys do not work | Grant **Input Monitoring** permission (not just Accessibility) and restart |
| Window tiling or snippets do not work | Grant **Accessibility** permission |
| Extensions fail to install | Ensure Homebrew is installed (`brew --version`) so `git` resolves |
| `node-gyp` build errors | Confirm Node.js 22+ (`node -v`, arm64 on Apple Silicon) |
| Native features missing in `npm run dev` | Run `npm run build:native` first |

## Technical References

- Raycast API docs: https://developers.raycast.com/api-reference/
- Raycast extension store: https://www.raycast.com/store

## Upstream & License

Griff is based on [SuperCmd](https://github.com/SuperCmdLabs/SuperCmd) by Shobhit Bhosure.
Licensed under the **MIT License** — see [LICENSE](LICENSE) for the original
copyright notice and full license terms.
