# Contributing to stellwerk

Bug reports, ideas and pull requests are welcome, in English or German.

## Before you start

- **Bugs:** open an issue with the steps to reproduce it, your macOS version and the stellwerk version.
- **Small fixes:** send a pull request right away.
- **New features:** open an issue first, so we can agree on the direction before you invest time. Some things fit better
  as a [plugin](docs/plugins.md), which needs no change here.
- **Security problems:** please don't open a public issue, see [SECURITY.md](SECURITY.md).

## Set up

You need a Mac with Apple Silicon, Node.js 24 and pnpm.

```sh
pnpm install
pnpm dev        # runs next to an installed stellwerk, with its own app data
```

[docs/development.md](docs/development.md) describes the architecture, translations and styles. [CLAUDE.md](CLAUDE.md)
(German) lists conventions and pitfalls per area. Claude Code reads it automatically.

## Pull requests

1. Branch off `develop` and open the pull request against `develop`. `main` only receives releases.
2. These checks must pass. The CI runs the same ones:

   ```sh
   pnpm typecheck && pnpm lint && pnpm test && pnpm exec prettier --check .
   ```

3. Add tests for logic. They run on Linux without Electron, so keep logic separate from Electron APIs.
4. New dependencies need a permissive license. `pnpm build:licenses` (after a build) checks it.
5. Put UI texts into `src/shared/locales/`, always in both English and German. Ask for help if you don't speak one.
6. Write commit messages as one line in the style of [Conventional Commits](https://www.conventionalcommits.org), for
   example `fix(editor): keep the cursor when a file changes on disk`.
7. Say in the pull request what you tested by hand and what you did not.

Code written with Claude Code or other tools is fine. You are responsible for it: read it, understand it and test it.

## License

stellwerk is under the [MIT license](LICENSE). By contributing, you agree that your contribution is under it too and that
you have the right to submit it.
