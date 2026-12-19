# Writing plugins

A plugin adds views, commands, status items, themes or language servers to stellwerk. It is a folder with a manifest,
`stellwerk.plugin.json`, and, if it needs code, a JavaScript module. Themes and language servers need no code.

Load a folder under **Plugins › Load from Folder…** and use _Reload_ in the plugin management after a change. The log
there shows `ctx.log()`, output and errors.

## Security

A plugin with code runs in its own process with **your user rights**, like an extension in VS Code. The permissions in
the manifest limit what it can ask stellwerk for. They do not restrict what the code can do on the computer. Only the
interfaces (`webview` and `url`) are isolated.

Plugins cannot reach terminal input and output, Claude's transcripts and settings, or the text stellwerk gives to
Claude sessions.

## Manifest

```json
{
  "id": "acme.jira",
  "version": "1.0.0",
  "apiVersion": 1,
  "name": "Jira",
  "description": "%description%",
  "author": "Acme",
  "main": "main.mjs",
  "permissions": ["project:read", "secrets"],
  "contributes": {
    "views": [
      { "id": "board", "type": "webview", "title": "Jira", "icon": "ticket", "entry": "ui/index.html" }
    ],
    "commands": [{ "id": "refresh", "title": "%refresh%" }],
    "statusItems": [{ "id": "open", "view": "board" }],
    "settings": [
      { "key": "baseUrl", "type": "string", "title": "Address" },
      { "key": "token", "type": "secret", "title": "API token" }
    ]
  }
}
```

- `id` is `publisher.name` in lower case. It must not change between versions.
- `main` is an ES module (`.mjs`) or CommonJS (`.cjs`) that exports `activate(ctx)`. Leave it out for themes and
  embedded websites. Bundle dependencies: nothing is installed.
- `activation`: without it, the process starts when a view opens or a command runs. `"startup"` starts it with the app.
- Texts like `%refresh%` come from `locales/<lang>.json`, a flat JSON file (`pt-BR` falls back to `pt`).
  English is the fallback.
- `icon`: `plug`, `ci`, `server`, `chart`, `ticket`, `list`, `globe` or `database`.
- Setting types: `string`, `number`, `boolean`, `select` (with `options`) and `secret`.

| Permission        | Allows                                                            |
| ----------------- | ----------------------------------------------------------------- |
| `project:read`    | `ctx.projects`: name, folder, branch and remotes (no credentials) |
| `tabs:read`       | `ctx.tabs`: name, folder, Claude status and shell process id      |
| `exec:<command>`  | `ctx.exec()` for this one program                                 |
| `terminal:create` | `ctx.ui.openTerminal()`                                           |
| `secrets`         | `ctx.secrets` and settings of type `secret`                       |

Secrets are encrypted with the macOS keychain. Because stellwerk is not signed with an Apple certificate yet, macOS asks
for access again after every app update. Only the plugin waits for the answer, and a refusal looks like a secret that is
not set.

If a new version asks for more permissions, the plugin stays off until the user agrees.

The whole API with comments is in [`src/shared/plugin-api.ts`](../src/shared/plugin-api.ts).

## Views

`scope: "project"` puts a view as an icon into the row below each project in the sidebar, next to times and settings;
your `title` is its tooltip and stands in the header while the view is open. `scope: "app"` adds an entry at the bottom
of the sidebar, for things that do not belong to one project. Users can hide such an entry. `"when": { "remoteHosts": ["gitlab.com"] }` shows a project view only where a Git remote
matches.

| `type`    | Use it for                  | You provide                       |
| --------- | --------------------------- | --------------------------------- |
| `list`    | pipelines, servers, tickets | data; stellwerk draws it          |
| `webview` | boards, charts, forms       | your own HTML, CSS and JavaScript |
| `url`     | an existing web app         | only an address                   |

### List

```js
export function activate(ctx) {
  ctx.views.provide('pipelines', {
    async load({ groupId, expanded, filters }) {
      const project = await ctx.projects.get(groupId)
      const r = await ctx.exec('glab', ['ci', 'list', '--output', 'json'], { groupId })
      if (r.code !== 0) return { sections: [], message: { kind: 'error', text: r.stderr } }
      return {
        sections: [
          {
            id: 'all',
            title: project.name,
            items: JSON.parse(r.stdout).map((p) => ({
              id: String(p.id),
              title: p.ref,
              status: p.status === 'success' ? 'ok' : p.status === 'running' ? 'running' : 'failed',
              time: Date.parse(p.created_at),
              url: p.web_url,
              actions: [{ id: 'retry', label: 'Retry', primary: p.status === 'failed' }],
            })),
          },
        ],
        refreshMs: 30000,
      }
    },
    async action({ groupId, itemId, actionId }) {
      if (actionId === 'retry') await ctx.exec('glab', ['ci', 'retry', itemId], { groupId })
    },
  })
}
```

`load` runs when the view opens, after actions, after `ctx.views.refresh()` and every `refreshMs` while it is visible.
An item with `expandable: true` can be opened; its id is then in `expanded`, and `children` should be filled.
The bundled [GitHub plugin](../plugins/github) is a complete example.

### Webview

The page runs in a frame with its own origin. It has no network access, no Node and no access to stellwerk. It only
talks to the code of its plugin, which keeps tokens and makes requests. Inline scripts and `eval` are blocked.

```html
<!doctype html>
<link rel="stylesheet" href="/__stellwerk.css" />
<script src="/__stellwerk.js"></script>
<script src="board.js" defer></script>
<main></main>
```

```js
// ui/board.js
stellwerk.onMessage((issues) => {
  document.querySelector('main').textContent = issues.map((i) => i.key).join(', ')
})
stellwerk.ready.then(({ mode, lang, groupId }) => stellwerk.post({ type: 'load' }))
```

```js
// main.mjs
export function activate(ctx) {
  ctx.webview.onMessage('board', async ({ groupId, data }) => {
    const { baseUrl } = await ctx.settings.get()
    const token = await ctx.secrets.get('token')
    const r = await fetch(`${baseUrl}/rest/api/3/search`, { headers: { authorization: `Bearer ${token}` } })
    ctx.webview.post('board', (await r.json()).issues, groupId)
  })
}
```

The page cannot download files. To export something, send it to the plugin code and call
`ctx.ui.saveFile({ name: 'diagram.svg', data, groupId })` (text, or base64 with `encoding: 'base64'`): the user picks a
folder, an existing file is never overwritten, and the Finder shows the result. No permission is needed.

`/__stellwerk.js` sets the colors of the current theme as CSS variables (`--bg`, `--surface`, `--text`, `--muted`,
`--line`, `--accent`, `--green`, `--wait`, `--red`, `--viz-1` to `--viz-7` …) and updates them. `/__stellwerk.css` is an
optional base style. The bundled [Resources plugin](../plugins/resources) is a complete example.

### Embedded website

No code needed:

```json
{
  "id": "acme.tracker",
  "version": "1.0.0",
  "apiVersion": 1,
  "name": "Tracker",
  "permissions": ["project:read"],
  "contributes": {
    "views": [
      {
        "id": "web",
        "type": "url",
        "title": "Tracker",
        "icon": "globe",
        "url": "https://tracker.acme.com/projects/{project.name}",
        "hosts": ["tracker.acme.com", "*.login.acme.com"]
      }
    ]
  }
}
```

Placeholders are `{settings.<key>}` and `{project.name|branch|repo|host}`. A setting may also be the start of the address
(`"{settings.baseUrl}/board"`). Links to hosts that are not in `hosts` open in the browser, so list the hosts of the
login, too. Each plugin has its own lasting session. Some providers, Google among them, refuse logins in embedded
browsers.

## Language servers

A plugin can add a language server for the editor without any code. stellwerk starts it once per project, like the
built-in ones, and shows its state in the status bar.

```json
{
  "id": "acme.zig",
  "version": "1.0.0",
  "apiVersion": 1,
  "name": "Zig",
  "permissions": ["exec:zls"],
  "contributes": {
    "languageServers": [
      {
        "id": "zls",
        "name": "Zig",
        "languages": ["zig"],
        "extensions": [".zig", ".zon"],
        "command": "zls",
        "args": [],
        "rootPatterns": ["build.zig"],
        "settings": {},
        "initializationOptions": {}
      }
    ]
  }
}
```

- `command` is a program name that stellwerk finds in the `PATH` of the login shell. It needs the permission
  `exec:<command>`; without it the entry is skipped. The server speaks LSP over stdin and stdout.
- `languages` are editor language ids. If one does not exist yet, stellwerk adds it for `extensions` and `filenames`
  (without syntax colouring beyond what the server sends as semantic tokens).
- `rootPatterns`: file names that mark a project. The server then starts as soon as the project opens in the editor,
  otherwise with the first matching file.
- `settings` answers `workspace/configuration`, `initializationOptions` goes into `initialize`.

## Themes

Themes cannot be chosen at the moment: stellwerk has one fixed look for the time being. The format below stays valid.

A theme sits on a built-in style, which defines layout and fonts, and changes colors. `bg`, `text` and `accent` are
required per mode; everything else is derived from them.

```json
{
  "id": "acme.themes",
  "version": "1.0.0",
  "apiVersion": 1,
  "name": "Acme Themes",
  "contributes": {
    "themes": [
      {
        "id": "dracula",
        "label": "Dracula",
        "extends": "app-classic",
        "dark": {
          "colors": { "bg": "#282a36", "text": "#f8f8f2", "accent": "#bd93f9" },
          "terminal": { "red": "#ff5555", "green": "#50fa7b", "brightBlue": "#d6acff" },
          "editor": { "editor.lineHighlightBackground": "#44475a" }
        }
      }
    ]
  }
}
```

- `extends`: `app-classic`, `app-ide` or `app-web` (`terminal-modern`, the former name of `app-ide`, still works). A
  missing mode falls back to that style.
- `colors`: `bg`, `text`, `accent`, `surface` (terminal and editor), `bg-side`, `bg-hover`, `bg-active`, `bg-deep`,
  `bg-pop`, `line`, `text-strong`, `text-soft`, `muted`, `faint`, `blue`, `cyan`, `magenta`, `seg-track`, `seg-on`,
  `seg-on-line`.
- `terminal`: names from xterm. `editor`: color names from VS Code themes.
- Signal colors (green, yellow, red, coral) are fixed, because they carry the status of a session. A mode on whose
  background they would have less than 3:1 contrast is rejected. The plugin management says why.

## Publishing

Attach the packed plugin as **`stellwerk-plugin.tgz`** to a GitHub release of a public repository. `npm pack` works:

```sh
mv "$(npm pack)" stellwerk-plugin.tgz
gh release create v1.0.0 stellwerk-plugin.tgz
```

Users install it in the plugin management by entering `owner/repo`. stellwerk always takes the latest release, shows
source and permissions first, and updates only on request. Archives with links or paths outside the folder are refused.

### Monorepos

If the repository holds more than one thing, tag each plugin release as `<name>-v<version>` and install it with
`owner/repo#<name>`. stellwerk then takes the newest published release whose tag starts with `<name>-v` followed by a
digit and that has `stellwerk-plugin.tgz` attached. Drafts and prereleases are skipped.

```sh
# in apps/stellwerk-plugin, after the build wrote dist/
tar -czf stellwerk-plugin.tgz -C dist .
gh release create stellwerk-plugin-v1.0.0 stellwerk-plugin.tgz --title "stellwerk plugin 1.0.0" --latest=false
```

Users enter `acme/mono#stellwerk-plugin`. `--latest=false` keeps the app's own release marked as the latest.

### Private repositories

Private repositories work for anyone who can read them and is signed in to the GitHub CLI (`gh auth login`). stellwerk
first asks GitHub without credentials. Only if the repository is not visible does it ask again with the token from
`gh auth token`. The token goes to `api.github.com` and nowhere else; the download it redirects to is fetched without
it.

## Bundled plugins

`plugins/<name>/` holds the plugins that ship with the app. `scripts/build-plugins.mjs` bundles `src/main.ts` with its
dependencies and copies manifest, `locales/` and `ui/` to `out/plugins/`. A plugin with `ui-src/main.ts` also gets
`ui/app.js` and `ui/app.css` bundled from it, for interfaces that need libraries; code that both sides use goes in
`shared/`. Every `src/**/*.worker.ts` becomes its own `<name>.worker.mjs` next to `main.mjs`, for work in a child process
or thread. It runs as part of `pnpm dev` and `pnpm build`; after a change during `pnpm dev`, run `pnpm build:plugins` and
reload the plugin. Bundled plugins only use the public API and import nothing from `src/` except types. Their libraries
are devDependencies of the app, because they end up in the bundle.
