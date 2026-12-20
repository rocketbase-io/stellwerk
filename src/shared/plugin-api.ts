/**
 * Plugin API of stellwerk, version 1. Types only – plugins import them with `import type`.
 * How to write a plugin: docs/plugins.md.
 */

export const API_VERSION = 1

// ---------- List views ----------

/** `ok` green, `running` green and pulsing, `waiting` yellow, `failed` red, `off` gray. */
export type ItemStatus = 'ok' | 'running' | 'waiting' | 'failed' | 'off'

export interface ListAction {
  id: string
  label: string
  /** Shown as a button in the row; other actions are in the context menu. */
  primary?: boolean
}

export interface ListItem {
  id: string
  title: string
  subtitle?: string
  status?: ItemStatus
  /** Milliseconds since epoch, shown as relative time. */
  time?: number
  /** Short text on the right, e.g. a duration. */
  badge?: string
  /** Opened in the browser on double click. */
  url?: string
  /** Can be expanded. Once open, its id is in `LoadRequest.expanded` and `children` should be filled. */
  expandable?: boolean
  children?: ListItem[]
  actions?: ListAction[]
}

export interface ListSection {
  id: string
  title?: string
  items: ListItem[]
}

export interface ListFilter {
  id: string
  label: string
  value: string
  options: { value: string; label: string }[]
}

export interface ViewModel {
  sections: ListSection[]
  filters?: ListFilter[]
  /** Shown above the list, or instead of it when there are no items. */
  message?: { kind: 'info' | 'error'; text: string; hint?: string }
  /** Reload after this time while the view is visible (at least 2000). */
  refreshMs?: number
}

export interface LoadRequest {
  /** Project of the view; null for views with scope "app". */
  groupId: string | null
  /** Ids of the expanded items. */
  expanded: string[]
  /** Chosen filter values by filter id. */
  filters: Record<string, string>
}

export interface ActionRequest {
  groupId: string | null
  itemId: string
  actionId: string
}

export interface ListProvider {
  load(req: LoadRequest): ViewModel | Promise<ViewModel>
  /** Reloads the view afterwards. Throw an error to show its message. */
  action?(req: ActionRequest): void | Promise<void>
}

// ---------- Context ----------

export interface ProjectInfo {
  id: string
  name: string
  folder: string
  branch: string | null
  remotes: RemoteInfo[]
}

export interface RemoteInfo {
  name: string
  /** Without credentials. */
  url: string
  host: string
  /** `owner/repo` (GitLab: including subgroups). */
  path: string
}

export interface TabInfo {
  id: string
  name: string
  folder: string
  projectId: string | null
  branch: string | null
  /** `none` = plain shell. */
  tool: string
  /** Claude status (`busy`, `idle`, `waiting`, …), null without Claude. */
  claudeStatus: string | null
  /** Process id of the shell. */
  pid: number | null
}

export interface ExecResult {
  /** Exit code; null when it did not start or ran into the timeout. */
  code: number | null
  stdout: string
  stderr: string
}

export interface WebviewMessage {
  groupId: string | null
  data: unknown
}

export interface PluginContext {
  readonly id: string
  /** Language of the app, e.g. `de`. */
  readonly lang: string
  /** Text from `locales/<lang>.json` (English as fallback), `{name}` is replaced from `vars`. */
  t(key: string, vars?: Record<string, string | number>): string

  readonly views: {
    provide(viewId: string, provider: ListProvider): void
    /** Ask open views to load again. */
    refresh(viewId: string): void
  }
  readonly commands: {
    /** `groupId` = project of the active tab. */
    register(commandId: string, run: (groupId: string | null) => void | Promise<void>): void
  }
  readonly webview: {
    /** Without `groupId` the message goes to all open instances of the view. */
    post(viewId: string, data: unknown, groupId?: string | null): void
    onMessage(viewId: string, listener: (msg: WebviewMessage) => void): void
  }
  readonly status: {
    /** null removes the item. */
    set(itemId: string, value: { text: string; level?: ItemStatus; tooltip?: string } | null): void
  }
  /** Permission `project:read`. */
  readonly projects: {
    get(groupId: string): Promise<ProjectInfo | null>
    list(): Promise<ProjectInfo[]>
  }
  /** Permission `tabs:read`. */
  readonly tabs: { list(): Promise<TabInfo[]> }
  /** Permission `exec:<command>`. Runs without a shell, with the PATH of the login shell. */
  exec(
    command: string,
    args: string[],
    opts?: { groupId?: string; timeoutMs?: number; input?: string },
  ): Promise<ExecResult>
  readonly ui: {
    /** Permission `terminal:create`. Opens a terminal in the project and runs the command in it. */
    openTerminal(opts: { groupId: string | null; command: string[]; name?: string }): Promise<void>
    confirm(opts: { message: string; detail?: string; ok: string }): Promise<boolean>
    /** https only. */
    openExternal(url: string): Promise<void>
    /**
     * Saves a file the user asked for (export). The user picks the folder; an existing file is never overwritten
     * (`name 2.ext` instead), and the file is shown in the Finder afterwards. `data` is text, or base64 with
     * `encoding: 'base64'`; at most 64 MB. Returns the path, or null when the user cancelled.
     */
    saveFile(opts: {
      name: string
      data: string
      encoding?: 'utf8' | 'base64'
      /** Starts in the folder of this project. */
      groupId?: string | null
    }): Promise<string | null>
  }
  /** Values of `contributes.settings`. Secrets are not included. */
  readonly settings: {
    get(): Promise<Record<string, string | number | boolean>>
    onChange(listener: (values: Record<string, string | number | boolean>) => void): void
  }
  /**
   * Folder for your own larger files, outside the project. Create it when you need it; it is deleted together with the
   * plugin.
   */
  readonly dataDir: string
  /** JSON values, at most 1 MB per plugin. */
  readonly storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
  }
  /** Permission `secrets`. Encrypted with the system keychain. */
  readonly secrets: {
    get(key: string): Promise<string | null>
    set(key: string, value: string | null): Promise<void>
  }
  /** Visible in the plugin management. */
  log(...args: unknown[]): void
}

export interface PluginModule {
  activate(ctx: PluginContext): void | Promise<void>
}
