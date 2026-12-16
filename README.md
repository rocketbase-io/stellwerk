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

stellwerk needs no setup in Claude Code. It reads what Claude stores locally anyway, and nothing leaves your Mac. Only
plugins talk to other services, for example the GitHub plugin when you open its view.

**Plugins** add views, commands, themes and language servers without a fork: lists of CI runs, your own interfaces,
embedded web apps. GitHub Actions and memory use per tab are included. [How to write one](docs/plugins.md).

<table>
<tr>
<td width="50%" valign="top"><img src="docs/screenshots/classic-light-editor.png" alt="Editor with file tree and Git markers"></td>
<td width="50%" valign="top"><img src="docs/screenshots/classic-dark-git.png" alt="Git view with working folders, branches and a diff"></td>
</tr>
</table>

Classic, light or dark, is the default style; Modern and Web-App as further styles and English or German are in the
**View** menu. The [documentation](https://stellwerkide.app/docs/) covers every feature, the keyboard shortcuts and
exactly which files stellwerk reads.

## Editor and languages

The editor (⌘E) is meant for reading what Claude did and making quick fixes. It still offers what you expect from an
IDE:

- Completion with auto import, hover and go to definition.
- Rename, quick fixes and call and type hierarchy.
- Usages above declarations and “▶ Run” above tests.
- Git blame, file history and local history.
- A Java debugger.
- A panel with the tasks of npm, Maven, Gradle, Make, Cargo and other builders.

It always formats with the project's own formatter (Spotless, Biome, Prettier).

All language servers are open source. Where you already have a toolchain, stellwerk uses yours. Otherwise it downloads
the server on first use, with a fixed version and a checksum, into its app data and never into the project.

| Language                                                                        | Language server                                          | Where it comes from                                   |
| ------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------- |
| Java                                                                            | Eclipse jdtls, with Lombok and the java-debug debugger   | download (needs a JDK 21+)                            |
| Spring Boot (`application.yml`, `@Value`, beans, mappings)                      | Spring Tools                                             | download, for Spring Boot projects                    |
| Kotlin                                                                          | JetBrains kotlin-lsp                                     | download after asking (~365 MB)                       |
| TypeScript, JavaScript                                                          | typescript-language-server with the project's TypeScript | npm                                                   |
| Vue, Svelte, Astro                                                              | Vue language tools, svelte-language-server, Astro        | npm                                                   |
| ESLint, Tailwind CSS                                                            | VS Code ESLint server, Tailwind CSS IntelliSense         | npm, when the project uses them                       |
| Python                                                                          | Pyright, plus Ruff when configured                       | npm (Ruff: your installation)                         |
| XML, `pom.xml`                                                                  | LemMinX with lemminx-maven                               | download (needs a JDK)                                |
| SQL                                                                             | Postgres language server, with your project's database   | npm                                                   |
| YAML, JSON, Shell, Dockerfile                                                   | yaml-language-server, VS Code JSON, bash and Dockerfile  | npm                                                   |
| Rust, Markdown                                                                  | rust-analyzer, marksman                                  | yours, otherwise download                             |
| PHP                                                                             | Phpactor                                                 | download, when PHP is installed                       |
| C, C++, Objective-C, Swift                                                      | clangd, sourcekit-lsp                                    | Xcode                                                 |
| Go, Ruby, C#, Dart, Zig, Lua, Elixir, Haskell, Scala, Terraform, OCaml, Clojure | gopls, ruby-lsp, csharp-ls, dart, zls, …                 | your installation; the status bar shows how to get it |

A server starts when the project needs it (a `pom.xml`, a `tsconfig.json`) or when you open a matching file. If a file
started it, it stops 10 minutes after you close the last such file, which saves memory. Plugins can add more
languages; see [docs/plugins.md](docs/plugins.md#language-servers). The full list of editor features and what is next
is in [docs/ide-roadmap.md](docs/ide-roadmap.md).

## Getting started

You need a Mac with Apple Silicon and [Claude Code](https://docs.claude.com/en/docs/claude-code).

**Preview build:** the [releases](https://github.com/rocketbase-io/stellwerk/releases) contain a DMG from the
development branch, signed and notarized by Apple: open the DMG and drag stellwerk to Applications.

**From source** (Node.js 22+ and pnpm):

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

Developed and tested on macOS (Apple Silicon). Linux and Windows builds are prepared but untested.

<br>

<div align="center">

<img src="resources/icon.png" width="40" alt="">

<sub><b>stellwerk</b> · built with Claude Code, for Claude Code.</sub>

</div>
