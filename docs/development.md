# Developing stellwerk

```sh
pnpm install      # builds node-pty for Electron (postinstall)
pnpm dev          # app with hot reload, its own app data
pnpm dev:sync     # like dev, but first copies projects, tabs and times from the installed app
pnpm test         # Vitest (parsers, git, store, work blocks, editor, colors)
pnpm typecheck && pnpm lint
pnpm install:app  # checks, builds and replaces /Applications/stellwerk.app
pnpm build        # → dist/mac-arm64/stellwerk.app
```

The build targets arm64 explicitly, because CI builds on an Intel runner (and Node may run under Rosetta).

## Layout

- `src/main/` – main process. `TabManager.ts` is the core: tabs, persistence, a 1.5 s poll for process tree,
  folder, git and Claude status, and notifications on status changes. `claude/` is the only place that reads
  Claude's internal files.
- `src/preload/` – typed IPC bridge. `src/shared/types.ts` – all shared types and IPC channels.
- `src/renderer/` – React. xterm instances live outside React in `terminal/registry.ts`; hidden tabs are kept, not
  destroyed.
- `src/main/lsp/`, `src/main/debug/`, `src/renderer/src/editor/` – the editor with language servers and debugger, see
  below. What it can do and what is next: [ide-roadmap.md](ide-roadmap.md).
- `plugins/` – plugins that ship with the app. How plugins work: [plugins.md](plugins.md).

`CLAUDE.md` in the repository root has the details and the pitfalls.

## Installed app and dev mode side by side

`pnpm install:app` runs typecheck and tests, builds, and puts the app into `/Applications`. Uncommitted changes to
tracked files stop it; `--dirty` builds anyway. The version under “About stellwerk” names the commit, for example
`0.1.0-local.g26bfff3`. If stellwerk is running, it stays open and is replaced after `⌘Q`; errors go to
`~/Library/Logs/stellwerk-install.log`.

Dev mode stores its data in `~/Library/Application Support/stellwerk-dev` and shows “DEV” in the sidebar.
`pnpm dev:sync` replaces that data with the installed app's. Project files are the same in both: saving in the
editor and Git actions from dev mode act on the real project. The status line and hook in
`~/.claude/settings.json` are only changed by the installed app.

## Translations

All UI text comes from [i18next](https://www.i18next.com/). Texts live in one JSON file per
language, `src/shared/locales/<lang>.json`, with the areas as top-level keys:

| Namespace | Area                                                     |
| --------- | -------------------------------------------------------- |
| `common`  | relative times, dates, shared words                      |
| `shell`   | sidebar, header, status bar, notifications, first start  |
| `editor`  | editor view and file access                              |
| `git`     | Git view and git in the main process                     |
| `time`    | time tracking and project view                           |
| `app`     | application menu, dialogs, notifications                 |
| `claude`  | texts Claude reads: group context, prompts for summaries |
| `plugins` | plugin management and plugin views                       |
| `remote`  | devices on the local network                             |

English is the fallback and the reference for the types (`src/shared/i18next.d.ts`), so an unknown key is a type
error. Every new text goes into all languages. In React use `useTranslation('<namespace>')`, elsewhere
`t('<namespace>:key')` from `@shared/i18n`. Never call `t()` at module level: the language is set after modules
load. Use `locale()` for dates and numbers.

A new language is one new file, for example `nl.json` (`pt-BR.json` or `zh-Hans.json` where region or script matter).
The build finds it, the **View › Language** menu lists it, and the editor's built-in texts follow if Monaco ships that
language. Missing texts appear in English; `test/locales.test.ts` reports missing keys and wrong placeholders. The
bundled plugins have their own texts in `plugins/<name>/locales/<lang>.json`, see [plugins.md](plugins.md).

## Styles

Styles are defined in `LOOK_STYLES` (`src/shared/types.ts`): CSS group, name, window and terminal backgrounds. Classic
(`app-classic`) has a tab bar, explorer sidebar and status bar; the former IDE (`app`) and macOS (`app-native`) styles were merged into it. The look lives in
`src/renderer/src/theme.css`: `data-variant` carries the style (Classic, IDE, Web-App, all on the same level), `data-look` only
groups CSS rules internally (`app` = system font). Removed styles (Retro, macOS) fall back to Classic, the default;
the former Modern (`terminal-modern`) is now IDE.

IDE (`app-ide`) follows IntelliJ's New UI and is the only style with its own colors: the gray surfaces and blue of
IntelliJ's Dark and Light themes, plus IntelliJ's editor and console schemes for Monaco and xterm (`IDE_*` in
`editor/monaco.ts` and `terminal/registry.ts`, chosen by `ideScheme()` in `appearance.ts`). Light is always IntelliJ
Light. Signal colors stay the brand's in every case.

In dark mode every style has two color schemes (View › Color scheme, stored per style in `darkPalette`,
`data-palette` on `<html>`): `ide` = IntelliJ's grays with its editor and console schemes, `blue` = the brand's night
blue with the brand's editor and terminal colors. Without a choice IDE is gray, Classic and Web-App are blue
(`defaultPalette`). Only IDE swaps the accent for IntelliJ's blue; gray Classic and Web-App keep Gleisblau.

Apart from IDE, colors come from the brand guide and are fixed in every style: Gleisblau `#3f79d6` as accent, green, yellow and red
only for status (yellow = waiting for you), coral for pending changes and conflicts. They are defined once at the top
of `theme.css`; styles change surfaces and fonts, never these colors. `test/colors.test.ts` checks the values and a
contrast of at least 3:1 on every style's background in both color schemes. There is no accent setting.

## Language servers and debugger

The editor talks LSP to one server per project and language. Main only starts the server and passes messages through.
The renderer speaks the protocol (`src/renderer/src/editor/lsp/`). `CLAUDE.md` describes the details and pitfalls of
every server.

To add a built-in language server:

1. Add its name to `LSP_SERVERS` in `src/shared/types.ts`.
2. Tell Main how to start it:
   - **npm package:** `NPM_PACKAGES` and `launch()` in `src/main/lsp/servers.ts`. It runs with Electron's Node.
   - **Program:** `SPECS` in `src/main/lsp/system.ts`. stellwerk looks it up in the login shell's `PATH`, in fixed
     places and through `xcrun`. Optionally it downloads it with a pinned version and SHA-256.
   - **Something else:** its own file next to `jdtls.ts` or `kotlin.ts`.
3. Add which files it must hear about when they change on disk: `WATCHED` in `src/main/lsp/LspManager.ts`.
4. Describe it for the editor: an entry in `SERVERS` in `src/renderer/src/editor/lsp/servers.ts`.
   - Monaco languages, trigger characters and settings.
   - `proactive`: start when the project has a matching file.
   - `secondary` and `requires`: only as an extra server, only when the project uses it.
   - `askBeforeInstall`: for large downloads.
5. If Monaco does not know the language, register it in `src/renderer/src/editor/monaco.ts`.

Never let a server write into the project. Workspaces, indexes and generated config belong under `userData/lsp/`.
Servers that are not proactive for the project stop after 10 minutes without an open file.

The debugger speaks DAP (`src/renderer/src/editor/debug/`). For Java, java-debug runs inside jdtls and opens a port on
127.0.0.1. Main (`src/main/debug/DebugManager.ts`) only connects to that port and passes the messages through. Another
debug adapter needs a start command and a launch configuration. Breakpoints, stepping, variables and the Debug tab can
stay as they are.

Builders in the scripts panel come from `src/main/files/builders.ts`. Main builds every command itself, and the
renderer only names the builder and the task.

## Releases and CI

[`.github/workflows/release.yml`](../.github/workflows/release.yml) builds the DMG on a macOS runner, an AppImage
and a `.deb` each for x64 and arm64 on Linux runners and the installer for x64 on a Windows runner, then publishes
everything as one GitHub release. The macOS job also runs typecheck, lint and tests; the Linux jobs run the tests. If any build fails, nothing is published. It only runs by
hand: _Actions › Release › Run workflow_.

- **`develop-latest`** (usually from `develop`) → pre-release `develop-latest`, replaced on every run.
- **Only build Linux and Windows** (`dry_run`, from any branch) → builds the Linux packages and an unsigned Windows
  installer and keeps them as run artifacts; no macOS build, no release. The Windows job also runs the tests there, for
  information only. For trying out changes to packaging before they reach `develop`.
- **`latest`** (only from `main`) → new version `vX.Y.Z`; without input the patch number goes up.

**Licenses.** Every build collects the license texts of the packages inside the app into `LICENSES.txt`
(`pnpm build:licenses`, menu _stellwerk › Licenses_). It fails if a text is missing or a license is not on the list in
`scripts/licenses.mjs`. The PR checks run it too.

**Updates.** The app updates itself from these releases (`src/main/update/`, electron-updater): the channel _Stable_
reads the newest `vX.Y.Z`, _Preview_ reads `develop-latest`. Each release therefore also contains `latest-mac.yml` with
a ZIP, `latest-linux.yml` and `latest-linux-arm64.yml` with the AppImage, and `latest.yml` with the Windows installer,
each under its original name. Only CI builds update themselves, because macOS requires the same signature and Windows
the same publisher. On Linux only the AppImage replaces itself; the `.deb` is updated by installing the new one. The release assets must be public, so the repository must be too.

`scripts/release-version.mjs` assigns the numbers. A preview is always newer than the last stable release and older than
the next one: after `0.1.0` comes `0.1.1-dev.57`. For a new minor version, raise `version` in `package.json`.

Asset names are fixed because download links depend on them: `stellwerk-macos-arm64.dmg`,
`stellwerk-linux-x64.AppImage`, `stellwerk-linux-arm64.deb`, `stellwerk-windows-x64.exe` and so on, with
`stellwerk-develop-…` for previews.

The CI signs with the Developer ID of rocketbase GmbH and notarizes the app: `electron-builder.signed.yml` extends
`electron-builder.yml` with the identity, the hardened runtime and `resources/entitlements.signed.plist`. The secrets
live in the GitHub environment `signing`, which only `main` and `develop` may use:

| Secret                | Content                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------- |
| `MAC_CERT_P12_BASE64` | certificate "Developer ID Application" with its private key, exported as `.p12`, base64 |
| `MAC_CERT_PASSWORD`   | password of the `.p12`                                                                  |
| `APPLE_API_KEY_P8`    | App Store Connect API key (`.p8` file content)                                          |
| `APPLE_API_KEY_ID`    | its key ID                                                                              |
| `APPLE_API_ISSUER`    | its issuer ID                                                                           |

Local builds (`pnpm build`, `pnpm install:app`) use `electron-builder.yml` and stay ad-hoc signed.

## Dev hooks for automated tests and screenshots

Started with `STELLWERK_DEV_DIR=<folder>`, the app reacts to signals:

- `SIGUSR2` saves screenshots of all windows.
- `SIGUSR1` reads `<folder>/input.txt` and types its content into the active tab. `js:…` runs JavaScript in the
  renderer, `cmd:notify` shows test notifications, `quit:` quits.

`STELLWERK_USER_DATA=<folder>` starts with separate app data (tabs, projects, settings); together with
`CLAUDE_CONFIG_DIR=<folder>`, Claude's `settings.json` stays untouched as well. For screenshots at double
resolution: `pnpm exec electron-vite dev -- --force-device-scale-factor=2`. See `src/main/devHooks.ts`.

## Platforms

Developed and tested on macOS (Apple Silicon).

**Linux** (`pnpm build:linux`, on a Linux machine): AppImage and `.deb`. node-pty ships no Linux prebuilds, so
`pnpm install` compiles it (needs `build-essential` and Python). Folder and port detection read `/proc` instead of calling
`lsof`, and the sync recognises the machine by `/etc/machine-id`. Dictation is macOS only, so its button and menu
entry are hidden. Built and started in Ubuntu 24.04 containers so far, not yet tested on a real desktop.

Three things differ from macOS at runtime. Under Wayland an app may neither place its windows nor keep them above
others, so notifications go through the system (`src/main/notify/wayland.ts`); start with `--ozone-platform=x11` to get
stellwerk's own toasts back. Plugin credentials, the sync key and device keys are stored only when GNOME Keyring or
KWallet is running, because Electron's fallback without them uses a fixed password. And where the system restricts user
namespaces, as Ubuntu 24.04 does, the AppImage starts without the Chromium sandbox, while the `.deb` installs an
AppArmor profile and keeps it.

**Windows** (x64): the CI builds an NSIS installer that installs per user, updates itself and is signed with Azure
Artifact Signing ([windows-signing.md](windows-signing.md)). node-pty ships binaries for Windows, so nothing is compiled.
Nobody has started the app on a Windows machine yet; the code below is written against documentation.

Tabs run PowerShell: `pwsh` if it is installed, otherwise the `powershell.exe` of the system (`src/main/pty/env.ts`).
There is no `ps`, so one PowerShell process stays running and answers each poll with the process list
(`src/main/inspect/winProcs.ts`). Ports come from `netstat -ano`. Windows does not reveal another process's working
directory, so the shell reports its folder with every prompt as an escape sequence (`src/main/pty/cwdOsc.ts`). The
group hook and the status line are PowerShell scripts there (`src/main/claude/hooks.ts`, `statusline.ts`).

Four rules keep the code portable:

- Start programs through `src/main/proc/program.ts`. It finds `.exe`, `.cmd` and `.bat`, never opens a console window,
  runs `.cmd` and `.bat` through `cmd.exe` without `shell: true`, and `killTree` ends a process with its children.
  Windows has no signals.
- Compare and split paths with `src/shared/paths.ts`, which also works in the renderer. A path may use `\` or `/` and
  differ in case.
- Build a command that is typed into a tab with `shellLine` or `quote` (`src/main/pty/env.ts`), which use `psQuote`
  on Windows. `shQuote` is for POSIX shells only.
- Keep the platform a parameter (`platform: string = process.platform`) so that the Windows branch runs in the tests on
  any machine (`test/windows-*.test.ts`).

At runtime the window keeps its native frame and shows the menu bar. Pressing Alt alone is swallowed, because it would
move the focus from the terminal to the menu bar. About, licenses and updates are in the Help menu, as on Linux. Menu
shortcuts are `Ctrl+Shift+<key>`; none uses `Ctrl+Alt`, which is AltGr on most keyboards (`src/main/desktop.ts`).
Notifications appear at the bottom right above the taskbar, and a question from Claude makes the taskbar button flash.
When the user logs off or shuts down, Windows ends the app without `before-quit`, so the window's `session-end` saves
the state. Credentials are encrypted with DPAPI. An update installs silently and restarts the app.

Missing on Windows: dictation, which uses Apple's speech recognition, and the dev hooks below, because there are no
`SIGUSR1` and `SIGUSR2`. The sync recognises the machine by `MachineGuid` from the registry. Devices on the local
network are untested.
