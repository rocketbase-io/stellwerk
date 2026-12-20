// Einstieg des Plugin-Prozesses (utilityProcess, einer je Plugin). Lädt den Code des Plugins und reicht ihm den
// Kontext aus `shared/plugin-api.ts`. Alles, was stellwerk betrifft, geht als Aufruf an den Main (`api.ts`).
import { pathToFileURL } from 'node:url'
import { format } from 'node:util'
import type {
  ListProvider,
  PluginContext,
  PluginModule,
  ProjectInfo,
  TabInfo,
  WebviewMessage,
  ExecResult,
} from '@shared/plugin-api'
import { errorMessage, type HostInit, type HostMessage } from './protocol'

const port = process.parentPort
const post = (m: HostMessage): void => port.postMessage(m)

let seq = 0
const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
function call<T>(method: string, ...args: unknown[]): Promise<T> {
  const id = ++seq
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
    post({ t: 'call', id, method, args })
  })
}
const event = (name: string, ...args: unknown[]): void => post({ t: 'event', name, args })

const providers = new Map<string, ListProvider>()
const commands = new Map<string, (groupId: string | null) => void | Promise<void>>()
const webviews = new Map<string, ((m: WebviewMessage) => void)[]>()
const settingsListeners: ((v: Record<string, string | number | boolean>) => void)[] = []

function context(init: HostInit): PluginContext {
  return {
    id: init.id,
    lang: init.lang,
    dataDir: init.dataDir,
    t: (key, vars) =>
      (init.texts[key] ?? key).replace(/\{(\w+)\}/g, (all, k: string) =>
        vars && k in vars ? String(vars[k]) : all,
      ),
    views: {
      provide: (id, p) => void providers.set(id, p),
      refresh: (id) => event('view.refresh', id),
    },
    commands: { register: (id, run) => void commands.set(id, run) },
    webview: {
      post: (id, data, groupId) => event('webview.post', id, data, groupId),
      onMessage: (id, fn) => void webviews.set(id, [...(webviews.get(id) ?? []), fn]),
    },
    status: { set: (id, value) => event('status.set', id, value) },
    projects: {
      get: (id) => call<ProjectInfo | null>('projects.get', id),
      list: () => call<ProjectInfo[]>('projects.list'),
    },
    tabs: { list: () => call<TabInfo[]>('tabs.list') },
    exec: (cmd, args, opts) => call<ExecResult>('exec', cmd, args, opts ?? {}),
    ui: {
      openTerminal: (o) => call<void>('ui.openTerminal', o),
      confirm: (o) => call<boolean>('ui.confirm', o),
      openExternal: (url) => call<void>('ui.openExternal', url),
      saveFile: (o) => call<string | null>('ui.saveFile', o),
    },
    settings: {
      get: () => call('settings.get'),
      onChange: (fn) => void settingsListeners.push(fn),
    },
    storage: {
      get: (k) => call('storage.get', k),
      set: (k, v) => call<void>('storage.set', k, v),
    },
    secrets: {
      get: (k) => call<string | null>('secrets.get', k),
      set: (k, v) => call<void>('secrets.set', k, v),
    },
    log: (...args) => post({ t: 'log', text: format(...args) }),
  }
}

/** Aufrufe vom Main. */
const methods: Record<string, (...args: never[]) => unknown> = {
  'view.load': (id: string, req: never) => {
    const p = providers.get(id)
    if (!p) throw new Error(`no provider for view "${id}"`)
    return p.load(req)
  },
  'view.action': async (id: string, req: never) => {
    const p = providers.get(id)
    if (!p?.action) throw new Error(`view "${id}" has no actions`)
    await p.action(req)
  },
  'command.run': async (id: string, groupId: string | null) => {
    const run = commands.get(id)
    if (!run) throw new Error(`command "${id}" is not registered`)
    await run(groupId)
  },
}

const events: Record<string, (...args: never[]) => void> = {
  'webview.message': (id: string, msg: WebviewMessage) => {
    for (const fn of webviews.get(id) ?? []) fn(msg)
  },
  'settings.changed': (v: Record<string, string | number | boolean>) => {
    for (const fn of settingsListeners) fn(v)
  },
}

async function start(init: HostInit): Promise<void> {
  try {
    const mod = (await import(pathToFileURL(init.main).href)) as Partial<PluginModule> & {
      default?: Partial<PluginModule>
    }
    const activate = mod.activate ?? mod.default?.activate
    if (typeof activate !== 'function') throw new Error('the plugin exports no activate()')
    await activate(context(init))
    post({ t: 'ready' })
  } catch (e) {
    post({ t: 'log', text: e instanceof Error ? (e.stack ?? e.message) : String(e) })
    post({ t: 'fatal', error: errorMessage(e) })
  }
}

port.on('message', ({ data }: { data: HostMessage }) => {
  switch (data.t) {
    case 'init':
      void start(data.init)
      return
    case 'ping':
      post({ t: 'pong', id: data.id })
      return
    case 'result': {
      const w = waiting.get(data.id)
      waiting.delete(data.id)
      if (data.ok) w?.resolve(data.value)
      else w?.reject(new Error(data.error))
      return
    }
    case 'event':
      try {
        events[data.name]?.(...(data.args as never[]))
      } catch (e) {
        post({ t: 'log', text: errorMessage(e) })
      }
      return
    case 'call':
      void (async () => {
        try {
          const value = await methods[data.method](...(data.args as never[]))
          post({ t: 'result', id: data.id, ok: true, value })
        } catch (e) {
          post({ t: 'result', id: data.id, ok: false, error: errorMessage(e) })
        }
      })()
  }
})
