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

Node runs as x64 under Rosetta on some machines; the build script targets arm64 explicitly.

## Layout

- `src/main/` – main process. `TabManager.ts` is the core: tabs, persistence, a 1.5 s poll for process tree,
  folder, git and Claude status, and notifications on status changes. `claude/` is the only place that reads
  Claude's internal files.
- `src/preload/` – typed IPC bridge. `src/shared/types.ts` – all shared types and IPC channels.
- `src/renderer/` – React. xterm instances live outside React in `terminal/registry.ts`; hidden tabs are kept, not
  destroyed.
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

All UI text comes from [i18next](https://www.i18next.com/). Texts live as JSON per language and area in
`src/shared/locales/<lang>/<namespace>.json`:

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

English is the fallback and the reference for the types (`src/shared/i18next.d.ts`), so an unknown key is a type
error. Every new text goes into all languages. In React use `useTranslation('<namespace>')`, elsewhere
`t('<namespace>:key')` from `@shared/i18n`. Never call `t()` at module level: the language is set after modules
load. Use `locale()` for dates and numbers.

A new language is a new folder with the same files, registered in `src/shared/locales/index.ts`; the **View ›
Language** menu lists it automatically. Plugins bring their own texts, see [plugins.md](plugins.md).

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

## Releases and CI

[`.github/workflows/release.yml`](../.github/workflows/release.yml) checks (typecheck, lint, test), builds the DMG on
a macOS runner and publishes it as a GitHub release. It only runs by hand: _Actions › Release › Run workflow_.

- **`develop-latest`** (usually from `develop`) → pre-release `develop-latest`, replaced on every run.
- **`latest`** (only from `main`) → new version `vX.Y.Z`; without input the patch number goes up.

Asset names are fixed (`stellwerk-macos-arm64.dmg`, `stellwerk-develop-macos-arm64.dmg`) because download links
depend on them.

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

Developed and tested on macOS (Apple Silicon). Linux and Windows are prepared (`pnpm build:linux`,
`pnpm build:win`) but untested. On Windows, folder and tool detection is missing because it uses `ps` and `lsof`.
