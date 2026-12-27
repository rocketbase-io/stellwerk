// Debugger im Editor (Debug Adapter Protocol). Java: java-debug in jdtls öffnet einen Debug-Server, Main verbindet sich
// (nur 127.0.0.1) und reicht durch; hier läuft das Protokoll: Start, Breakpoints, Anhalten, Schritte, Stack, Variablen,
// Konsole. Je Gruppe höchstens eine Sitzung.
import { useSyncExternalStore } from 'react'
import { t as tr } from '@shared/i18n'
import { monaco } from '../monaco'
import { javaCommand, mainMethods, type MainMethod } from '../lsp/session'
import { getGroup, modelOwner, revealLine } from '../state'
import { requestPane } from '../toolPanes'
import { nativePath, relIn } from '../lsp/paths'

export const DEBUG_PANE = 'debug'

// ---------- Breakpoints (je Projektordner, bleiben erhalten) ----------

const BP_KEY = 'stellwerk.debug.breakpoints'
type BpMap = Record<string, Record<string, number[]>>

let bps: BpMap = (() => {
  try {
    return JSON.parse(localStorage.getItem(BP_KEY) ?? '{}') as BpMap
  } catch {
    return {}
  }
})()

const listeners = new Set<() => void>()
let version = 0
function emit(): void {
  version++
  for (const l of listeners) l()
}

export function subscribeDebug(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useDebugVersion(): number {
  return useSyncExternalStore(subscribeDebug, () => version)
}

export function breakpointsOf(root: string, path: string): number[] {
  return bps[root]?.[path] ?? []
}

function saveBps(): void {
  localStorage.setItem(BP_KEY, JSON.stringify(bps))
  emit()
}

/** Zeilen der Breakpoints einer Datei setzen (nach Umschalten oder wenn sich Zeilen durch Bearbeiten verschieben). */
export function setBreakpoints(groupId: string, path: string, lines: number[]): void {
  const root = getGroup(groupId)?.root
  if (!root) return
  const next = [...new Set(lines)].sort((a, b) => a - b)
  const cur = breakpointsOf(root, path)
  if (cur.length === next.length && cur.every((l, i) => l === next[i])) return
  bps = { ...bps, [root]: { ...bps[root], [path]: next } }
  if (!next.length) delete bps[root][path]
  saveBps()
  const s = sessions.get(groupId)
  if (s?.configured) void s.sendBreakpoints(path)
}

export function toggleBreakpoint(groupId: string, path: string, line: number): void {
  const root = getGroup(groupId)?.root
  if (!root) return
  const cur = breakpointsOf(root, path)
  setBreakpoints(groupId, path, cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line])
}

// ---------- DAP ----------

export interface Frame {
  id: number
  name: string
  /** Pfad relativ zum Projekt (null: Bibliothek/JDK). */
  path: string | null
  source: string
  line: number
  col: number
}

export interface Variable {
  name: string
  value: string
  type?: string
  ref: number
  children?: Variable[]
  open?: boolean
}

export interface DebugState {
  name: string
  state: 'starting' | 'running' | 'stopped' | 'ended'
  noDebug: boolean
  threadId: number | null
  reason: string
  frames: Frame[]
  frame: number | null
  scopes: Variable[]
  console: { cat: string; text: string }[]
  error: string | null
}

const sessions = new Map<string, DebugSession>()
const views = new Map<string, DebugState>()

export function useDebug(groupId: string): DebugState | null {
  useDebugVersion()
  return views.get(groupId) ?? null
}

/** Stelle, an der der Debugger steht (für die Markierung im Editor). */
export function stoppedAt(groupId: string): { path: string; line: number } | null {
  const v = views.get(groupId)
  const f = v?.state === 'stopped' ? v.frames.find((x) => x.id === v.frame) : null
  return f?.path ? { path: f.path, line: f.line } : null
}

let nextId = 0
const byId = new Map<string, DebugSession>()

window.stellwerk.onDebugMessage((id, msg) => byId.get(id)?.receive(msg as DapMessage))
window.stellwerk.onDebugClosed((id) => byId.get(id)?.ended())

interface DapMessage {
  seq: number
  type: 'request' | 'response' | 'event'
  command?: string
  event?: string
  request_seq?: number
  success?: boolean
  message?: string
  body?: Record<string, unknown>
  arguments?: unknown
}

class DebugSession {
  readonly id = `dbg-${++nextId}`
  private seq = 1
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
  configured = false
  private initialized: Promise<void>
  private markInitialized!: () => void

  constructor(
    readonly groupId: string,
    readonly root: string,
    private readonly view: DebugState,
  ) {
    this.initialized = new Promise((r) => (this.markInitialized = r))
    byId.set(this.id, this)
  }

  private update(p: Partial<DebugState>): void {
    Object.assign(this.view, p)
    views.set(this.groupId, { ...this.view })
    emit()
  }

  log(cat: string, text: string): void {
    const console = [...this.view.console, { cat, text }].slice(-2000)
    this.update({ console })
  }

  request<T = Record<string, unknown>>(command: string, args?: unknown): Promise<T> {
    const seq = this.seq++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(seq, { resolve: resolve as (v: unknown) => void, reject })
      window.stellwerk.debugSend(this.id, { seq, type: 'request', command, arguments: args })
    })
  }

  receive(m: DapMessage): void {
    if (m.type === 'response') {
      const p = this.pending.get(m.request_seq ?? -1)
      if (!p) return
      this.pending.delete(m.request_seq!)
      if (m.success) p.resolve(m.body ?? {})
      else p.reject(new Error(m.message ?? m.command ?? 'Fehler'))
      return
    }
    if (m.type === 'request') {
      // runInTerminal & Co. bieten wir nicht an.
      window.stellwerk.debugSend(this.id, {
        seq: this.seq++,
        type: 'response',
        request_seq: m.seq,
        command: m.command,
        success: false,
        message: 'not supported',
      })
      return
    }
    const b = m.body ?? {}
    switch (m.event) {
      case 'initialized':
        this.markInitialized()
        break
      case 'output':
        if (b.category !== 'telemetry') this.log(String(b.category ?? 'console'), String(b.output ?? ''))
        break
      case 'stopped':
        void this.onStopped(Number(b.threadId ?? this.view.threadId ?? 1), String(b.reason ?? ''))
        break
      case 'continued':
        this.update({ state: 'running', frames: [], frame: null, scopes: [] })
        break
      case 'terminated':
      case 'exited':
        if (m.event === 'exited') this.log('console', `\n[exit ${String(b.exitCode ?? '')}]\n`)
        if (m.event === 'terminated') this.ended()
        break
    }
  }

  ended(): void {
    if (this.view.state === 'ended') return
    for (const p of this.pending.values()) p.reject(new Error('beendet'))
    this.pending.clear()
    this.update({ state: 'ended', frames: [], frame: null, scopes: [] })
    window.stellwerk.debugClose(this.id)
    byId.delete(this.id)
    if (sessions.get(this.groupId) === this) sessions.delete(this.groupId)
  }

  private rel(path: unknown): string | null {
    return typeof path === 'string' ? relIn(this.root, path) : null
  }

  private async onStopped(threadId: number, reason: string): Promise<void> {
    this.update({ state: 'stopped', threadId, reason })
    try {
      const r = await this.request<{ stackFrames: Record<string, unknown>[] }>('stackTrace', {
        threadId,
        startFrame: 0,
        levels: 60,
      })
      const frames: Frame[] = r.stackFrames.map((f) => {
        const src = (f.source ?? {}) as { path?: string; name?: string }
        return {
          id: Number(f.id),
          name: String(f.name),
          path: this.rel(src.path),
          source: src.name ?? '',
          line: Number(f.line),
          col: Number(f.column ?? 1),
        }
      })
      this.update({ frames })
      const first = frames.find((f) => f.path) ?? frames[0]
      if (first) await this.selectFrame(first.id)
    } catch (e) {
      this.log('stderr', `${String(e)}\n`)
    }
  }

  async selectFrame(frameId: number): Promise<void> {
    const f = this.view.frames.find((x) => x.id === frameId)
    this.update({ frame: frameId })
    if (f?.path) revealLine(this.groupId, f.path, f.line, '', f.col)
    try {
      const r = await this.request<{ scopes: { name: string; variablesReference: number }[] }>('scopes', {
        frameId,
      })
      const scopes: Variable[] = r.scopes.map((s) => ({ name: s.name, value: '', ref: s.variablesReference }))
      // Erste Ebene (lokale Variablen) gleich aufklappen.
      if (scopes[0]) {
        scopes[0].children = await this.variables(scopes[0].ref)
        scopes[0].open = true
      }
      this.update({ scopes })
    } catch {
      this.update({ scopes: [] })
    }
  }

  async variables(ref: number): Promise<Variable[]> {
    const r = await this.request<{ variables: Record<string, unknown>[] }>('variables', {
      variablesReference: ref,
    })
    return r.variables.map((v) => ({
      name: String(v.name),
      value: String(v.value ?? ''),
      type: v.type ? String(v.type) : undefined,
      ref: Number(v.variablesReference ?? 0),
    }))
  }

  async expand(v: Variable): Promise<void> {
    if (v.open) v.open = false
    else {
      v.children ??= await this.variables(v.ref).catch(() => [])
      v.open = true
    }
    this.update({ scopes: [...this.view.scopes] })
  }

  async sendBreakpoints(path: string): Promise<void> {
    const lines = breakpointsOf(this.root, path)
    await this.request('setBreakpoints', {
      // Der Debugger vergleicht mit Pfaden des Systems (`C:\proj\src\A.java`).
      source: { path: nativePath(this.root, path), name: path.split('/').pop() },
      breakpoints: lines.map((line) => ({ line })),
      lines,
    }).catch(() => {})
  }

  async step(cmd: 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause'): Promise<void> {
    const threadId = this.view.threadId ?? 1
    if (cmd !== 'pause') this.update({ state: 'running', frames: [], frame: null, scopes: [] })
    await this.request(cmd, { threadId }).catch((e: unknown) => this.log('stderr', `${String(e)}\n`))
  }

  async evaluate(expression: string): Promise<void> {
    this.log('input', `> ${expression}\n`)
    try {
      const r = await this.request<{ result: string }>('evaluate', {
        expression,
        frameId: this.view.frame ?? undefined,
        context: 'repl',
      })
      this.log('result', `${r.result}\n`)
    } catch (e) {
      this.log('stderr', `${e instanceof Error ? e.message : String(e)}\n`)
    }
  }

  async stop(): Promise<void> {
    await Promise.race([
      this.request('disconnect', { terminateDebuggee: true, restart: false }).catch(() => {}),
      new Promise((r) => setTimeout(r, 1500)),
    ])
    this.ended()
  }

  /** Java: Debug-Server in jdtls öffnen, verbinden, initialisieren, starten. */
  async launchJava(m: MainMethod, noDebug: boolean): Promise<void> {
    const g = this.groupId
    const [[modulePaths, classPaths], javaExec, port] = await Promise.all([
      javaCommand<[string[], string[]]>(g, 'vscode.java.resolveClasspath', [m.mainClass, m.projectName]),
      javaCommand<string>(g, 'vscode.java.resolveJavaExecutable', [m.mainClass, m.projectName]).catch(
        () => undefined,
      ),
      javaCommand<number>(g, 'vscode.java.startDebugSession', []),
    ])
    if (!(await window.stellwerk.debugConnect(this.id, Number(port), g)))
      throw new Error('Debug-Server von jdtls nicht erreichbar')
    await this.request('initialize', {
      clientID: 'stellwerk',
      clientName: 'stellwerk',
      adapterID: 'java',
      pathFormat: 'path',
      linesStartAt1: true,
      columnsStartAt1: true,
      supportsVariableType: true,
      supportsVariablePaging: false,
      supportsRunInTerminalRequest: false,
      locale: navigator.language,
    })
    const launched = this.request('launch', {
      type: 'java',
      request: 'launch',
      name: m.mainClass,
      mainClass: m.mainClass,
      projectName: m.projectName,
      cwd: this.root,
      classPaths,
      modulePaths,
      javaExec,
      args: '',
      vmArgs: '',
      console: 'internalConsole',
      noDebug,
      stopOnEntry: false,
      encoding: 'UTF-8',
      env: {},
    })
    await Promise.race([this.initialized, launched])
    const files = Object.keys(bps[this.root] ?? {})
    if (!noDebug) for (const f of files) await this.sendBreakpoints(f)
    this.configured = true
    await this.request('configurationDone', {}).catch(() => {})
    await launched
    this.update({ state: 'running' })
  }
}

/** Java-Hauptklasse ausführen bzw. debuggen (Code Lens über `main`). Eine laufende Sitzung der Gruppe endet vorher. */
export async function startJava(groupId: string, m: MainMethod, noDebug: boolean): Promise<void> {
  const root = getGroup(groupId)?.root
  if (!root) return
  await sessions.get(groupId)?.stop()
  const view: DebugState = {
    name: m.mainClass.split('.').pop() ?? m.mainClass,
    state: 'starting',
    noDebug,
    threadId: null,
    reason: '',
    frames: [],
    frame: null,
    scopes: [],
    console: [],
    error: null,
  }
  const s = new DebugSession(groupId, root, view)
  sessions.set(groupId, s)
  views.set(groupId, { ...view })
  emit()
  requestPane(groupId, DEBUG_PANE)
  try {
    await s.launchJava(m, noDebug)
  } catch (e) {
    view.error = e instanceof Error ? e.message : String(e)
    s.ended()
  }
}

/** Steuerung aus Ansicht und Tastenkürzeln. */
export function debugAction(
  groupId: string,
  a: 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop',
): void {
  const s = sessions.get(groupId)
  if (!s) return
  if (a === 'stop') void s.stop()
  else void s.step(a)
}

export function selectFrame(groupId: string, frameId: number): void {
  void sessions.get(groupId)?.selectFrame(frameId)
}

export function expandVariable(groupId: string, v: Variable): void {
  void sessions.get(groupId)?.expand(v)
}

export function evaluate(groupId: string, expr: string): void {
  void sessions.get(groupId)?.evaluate(expr)
}

export function closeDebug(groupId: string): void {
  if (sessions.has(groupId)) return
  views.delete(groupId)
  emit()
}

export const isDebugging = (groupId: string): boolean => !!sessions.get(groupId)

// ---------- Code Lens über main-Methoden ----------

let lensRegistered = false

/** „▶ Ausführen | Debuggen“ über `public static void main` (jdtls kennt die Hauptklassen). */
export function registerDebugLens(): void {
  if (lensRegistered) return
  lensRegistered = true
  monaco.editor.registerCommand(
    'stellwerk.debug.startJava',
    (_a, groupId: string, m: MainMethod, noDebug: boolean) => startJava(groupId, m, noDebug),
  )
  monaco.languages.registerCodeLensProvider('java', {
    provideCodeLenses: async (model) => {
      const owner = modelOwner(model)
      if (!owner) return { lenses: [], dispose: () => {} }
      const mains = await mainMethods(model)
      const lenses = mains.flatMap((m, i) => [
        {
          id: `run-${i}`,
          range: new monaco.Range(m.line, 1, m.line, 1),
          command: {
            id: 'stellwerk.debug.startJava',
            title: `▶ ${tr('editor:debug.run')}`,
            arguments: [owner.groupId, m, true],
          },
        },
        {
          id: `debug-${i}`,
          range: new monaco.Range(m.line, 1, m.line, 1),
          command: {
            id: 'stellwerk.debug.startJava',
            title: `🐞 ${tr('editor:debug.debug')}`,
            arguments: [owner.groupId, m, false],
          },
        },
      ])
      return { lenses, dispose: () => {} }
    },
  })
}
