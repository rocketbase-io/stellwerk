<div align="center">

<img src="resources/icon.png" width="120" alt="stellwerk icon">

# stellwerk

### The terminal for Claude Code.

Many Claude sessions, several projects, one window.<br>
Vertical tabs show **which session is working, which is done and which is waiting for you**,<br>
with editor, Git, time tracking and your Claude limits right next to them.

<br>

<a href="https://stellwerkide.app"><b>stellwerkide.app</b></a> &nbsp;·&nbsp;
<a href="https://stellwerkide.app/docs/">Documentation</a> &nbsp;·&nbsp;
<a href="#getting-started">Getting started</a> &nbsp;·&nbsp;
<a href="docs/development.md">Development</a>

<br><br>

<img src="docs/screenshots/classic-dark.png" alt="stellwerk: projects with Claude sessions, their status, branch and context size, and a session at work" width="100%">

</div>

<br>

## Why stellwerk?

Once you work seriously with Claude Code, you soon have five sessions open in three projects. In a normal terminal
that means clicking through tabs, guessing which one has finished, and hoping two sessions don't rewrite the same
file.

A railway signal box (German: _Stellwerk_) keeps every train in view and sets the points. stellwerk does that for
your sessions:

- **See:** every tab shows live whether Claude is working, done or waiting for an approval, with session name,
  branch and context size.
- **Organise:** tabs are grouped by project. Sessions in a project know about each other and report a conflict when
  two of them change the same uncommitted file.
- **Keep going:** editor, Git view, time tracking and your 5-hour and weekly limits live in the same window. After a
  restart, every session continues with `claude --resume`.

- **On a server:** open a project over SSH, in a container, a dev container or WSL. The window stays with you;
  files, Git, language servers and Claude Code run where the project is. If the server has `python3`, Claude keeps
  working when you close the laptop, and the tab reattaches afterwards. Beta, in the preview build.
  [How it works](docs/remote-projects.md).
- **On your other Mac:** pair two Macs in the same network once, then read a session running on the other one,
  control it from here or take it over, with its code state when that is safe. Directly between the two devices,
  end-to-end encrypted, no cloud; off until you turn it on. [Protocol](docs/remote-protocol.md).
- **On all your Macs:** turn on sync and enter one code on the other computer. Projects and settings are the same
  everywhere, and “Continue here” opens the tabs and Claude sessions you left on the other one. Encrypted on your Mac, no
  account; the [service](services/sync) is small enough to run yourself. [Protocol](docs/sync-protocol.md).

stellwerk needs no setup in Claude Code. It reads what Claude stores locally anyway, and none of it leaves your Mac
unless you pair a second device of yours, turn on sync or agree to send anonymous usage data (off by default).
For a project on a server, stellwerk copies a small helper to `~/.stellwerk-server` there and talks to it over your
own SSH connection, `docker exec` or `wsl.exe`; it opens no port and uses no service in between.
stellwerk looks for updates on GitHub and fetches the Git remotes of your open projects, so the branch shows how many
commits are waiting. You can turn off both. Beyond that, only plugins talk to other services, for
example the GitHub plugin when you open its view.

**Plugins** add views, commands, themes and language servers without a fork: lists of CI runs, your own interfaces,
embedded web apps. GitHub Actions and memory use per tab are included. [How to write one](docs/plugins.md).

<table>
<tr>
<td width="50%" valign="top"><img src="docs/screenshots/classic-light-editor.png" alt="Editor with file tree and Git markers"></td>
<td width="50%" valign="top"><img src="docs/screenshots/classic-dark-git.png" alt="Git view with working folders, branches and a diff"></td>
</tr>
</table>

Choose light or dark and one of eight interface languages (English, German, Spanish, French, Italian, Brazilian
Portuguese, Japanese, Simplified Chinese) in the **View** menu. The [documentation](https://stellwerkide.app/docs/) covers every feature, the keyboard shortcuts and
exactly which files stellwerk reads.

## Editor and languages

The editor (⌘E) offers what you expect from an IDE:

- Completion, navigation, refactoring and quick fixes for about 30 languages: Java with Spring Boot, Kotlin,
  TypeScript, Vue, Python, Rust, Go, PHP, C/C++, Swift and more.
- Test runs and a panel with the tasks of npm, Maven, Gradle, Make and Cargo.
- A Java debugger.
- Git blame, file history and local history.

The language servers are open source. stellwerk uses the one you have installed, or downloads it the first time you
need it, in a fixed version with a checksum. The [documentation](https://stellwerkide.app/docs/editor/) lists every
language and its server. Plugins can add more ([docs/plugins.md](docs/plugins.md#language-servers)).

## Getting started

You need a Mac with Apple Silicon and [Claude Code](https://docs.claude.com/en/docs/claude-code).

**Preview build:** the [releases](https://github.com/rocketbase-io/stellwerk/releases) contain a DMG from the
development branch, signed and notarized by Apple: open the DMG and drag stellwerk to Applications. From then on it
updates itself. The channel, stable or preview, is in the **stellwerk** menu under _Update channel_ (on Linux and
Windows in the **Help** menu).

**From source** (Node.js 24 and pnpm):

```sh
git clone https://github.com/rocketbase-io/stellwerk.git
cd stellwerk
pnpm install       # also builds node-pty for Electron
pnpm install:app   # checks, builds and puts stellwerk.app into /Applications
```

To update, run `git pull` and `pnpm install:app` again.

## Development

```sh
pnpm dev          # app with hot reload and its own app data
pnpm test         # Vitest
pnpm typecheck && pnpm lint
```

Architecture, translations, styles, releases and the dev hooks for automated screenshots are described in
[docs/development.md](docs/development.md).

**Stack:** Electron 45 · React 19 · TypeScript · electron-vite · xterm.js 6 · node-pty · Monaco · i18next

Developed and tested on macOS (Apple Silicon). Linux builds (AppImage, `.deb`) exist but have not been tested on a real desktop yet. The same goes for Windows: the CI builds a signed installer for x64, and nobody has run it on a Windows machine so far.

## Contributing and license

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) describes how, and
[SECURITY.md](SECURITY.md) how to report security problems privately.

stellwerk is open source under the [MIT license](LICENSE). stellwerk is not affiliated with Anthropic. Claude is a
trademark of Anthropic.

<br>

<div align="center">

<img src="resources/icon.png" width="40" alt="">

<sub><b>stellwerk</b> · built with Claude Code, for Claude Code.</sub>

</div>
