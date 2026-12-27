# Editor: what the IDE can do and what is next

The editor aims at the everyday parts of IntelliJ for the projects we work on (Spring Boot with Maven, TypeScript with
React or Astro), with Claude doing much of the typing. Architecture notes live in `CLAUDE.md`.

## Done

**Language servers.** All open source. They are downloaded on first use with a fixed version and a checksum. Where you
already have a toolchain, stellwerk uses that instead.

| Language                                                                    | Server                                                                                                |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Java                                                                        | Eclipse jdtls (with Lombok)                                                                           |
| Spring Boot                                                                 | Spring Tools (application.yml/.properties, beans, mappings)                                           |
| Kotlin                                                                      | JetBrains kotlin-lsp (asks before the 365 MB download)                                                |
| TypeScript/JavaScript                                                       | typescript-language-server with the project's tsserver                                                |
| Vue, Svelte, Astro                                                          | Vue language tools (via the tsserver plugin), svelte-language-server, Astro                           |
| ESLint, Tailwind CSS                                                        | as extra servers when the project uses them                                                           |
| Python                                                                      | Pyright                                                                                               |
| Rust, Go, C/C++, Swift                                                      | rust-analyzer, gopls, clangd, sourcekit-lsp                                                           |
| PHP                                                                         | Phpactor (when PHP is installed)                                                                      |
| Ruby, C#, Dart, Zig, Lua, Elixir, Haskell, Scala, Terraform, OCaml, Clojure | the server of your own toolchain (ruby-lsp, csharp-ls, dart, zls, …), with an install hint if missing |
| Python lint                                                                 | Ruff, next to Pyright, when the project configures it                                                 |
| XML and pom.xml                                                             | LemMinX with lemminx-maven                                                                            |
| SQL                                                                         | Postgres language server, connected to the project's database                                         |
| YAML, JSON, Shell, Dockerfile, Markdown                                     | yaml-language-server, vscode-json, bash-language-server, dockerfile-language-server, marksman         |

Plugins can add more language servers through `contributes.languageServers` (see `docs/plugins.md`).

Servers start only when the project or an open file needs them. Servers that a file started (not the project) stop 10
minutes after its last file closes and start again with the next one.

**Builders.** The scripts panel lists the tasks of npm/pnpm/yarn/bun, Maven, Gradle (wrapper first), Make, just, Cargo,
Go and Composer, also in subfolders of a monorepo, and runs them in a terminal of the project.

**Editor features.**

- Completion with auto import, hover and parameter help.
- Go to definition, references and rename.
- Quick fixes and Optimize Imports.
- Inlay hints and semantic colouring.
- Symbol search (⌘O).
- Call and type hierarchy (⌃⌥H, ⌃H).
- Code lens: usages above declarations, “▶ Run” above tests (JUnit, Vitest, Jest, pytest).
- Formatting with the project's own formatter (Spotless, Biome, Prettier).
- Renaming or moving a file updates the imports. Refactorings also change closed files and create new ones.
- Problems of the whole project: TypeScript through `tsc --noEmit`, other languages through their server. ESLint still
  covers open files only.
- Run profiles per project: start, stop, output, and a preview of the interface with Chrome's DevTools. Console and
  network errors, a picture or the output go to a Claude session on request.
- Split editor, search limited to certain files, preview of Markdown, SVG, HTML, CSV/TSV as a table, images and PDF (with search), image and PDF diff.

**Git in the editor.**

- Show changes against HEAD.
- Revert selected lines or the whole file.
- Stage the file.
- Annotate (blame).
- File history, compare with a branch.
- Local history: every save, and every change made outside the editor, such as by Claude.

**Debugger.** For Java through java-debug in jdtls:

- Run or debug from the code lens above `main`.
- Breakpoints, which move with edits.
- Step over, into and out, resume, stop.
- Call stack, variables, console with expression evaluation.

## Open

- **Debugging tests and Spring Boot run configurations.** Debug a JUnit test from its code lens (needs
  vscode-java-test's runner), and set program arguments, VM options and profiles per main class.
- **Debugging Node.js and Python.** js-debug (DAP server from vscode-js-debug) and debugpy. The DAP side in
  `editor/debug/` is ready. What is missing is starting the adapter and handling child sessions (js-debug).
- **Conditional breakpoints and logpoints, watches.**
- **Test results as a tree**, with “run failed again” and coverage. Today the output is in the terminal.
- **Git:** merge editor with three columns, cherry-pick, revert and reset from the history, pull requests.
- **Own keyboard shortcuts and snippets, TODO list, automatic updates of the app.**
- **Spring Boot live data.** Live hovers and metrics from a running app (Spring Tools can do it over JMX).
- **TOML.** The npm build of taplo has no language server. The binary from GitHub has one.
- **Go without gopls.** stellwerk only shows the `go install` hint. It could run it itself when Go is present.
- **CSS, SCSS and HTML** still use Monaco's built-in services. These are the same libraries as the VS Code servers, so
  a language server would add little.
