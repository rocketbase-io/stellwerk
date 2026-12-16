// Java im Editor über Eclipse jdtls: Vervollständigung (mit Auto-Import), Hover, Parameterhilfe, Definition,
// Referenzen, Gliederung, Quick Fixes (⌥↩), Imports ordnen (⌃⌥O) und Fehler. Ein Server je Gruppe, gestartet beim
// ersten offenen .java. Main reicht die Nachrichten nur durch (`src/main/lsp/`).
import { useSyncExternalStore } from 'react'
import type { LspStatus } from '@shared/types'
import { monaco } from '../monaco'
import { groupModels, modelOwner, notify, revealLine } from '../state'
import { CLIENT_ID, LspClient } from './client'
import * as L from './protocol'

// ---------- Zustand je Gruppe (für die Statuszeile) ----------

export type JavaState = 'installing' | 'starting' | 'importing' | 'ready' | 'error' | 'stopped'
export interface JavaStatus {
  state: JavaState
  message?: string
  progress?: number
  code?: LspStatus['code']
}

const statuses = new Map<string, JavaStatus>()
const statusListeners = new Set<() => void>()
let statusVersion = 0

function setStatus(groupId: string, s: JavaStatus): void {
  statuses.set(groupId, s)
  statusVersion++
  for (const l of statusListeners) l()
}

export function useJavaStatus(groupId: string | null): JavaStatus | null {
  useSyncExternalStore(
    (cb) => {
      statusListeners.add(cb)
      return () => statusListeners.delete(cb)
    },
    () => statusVersion,
  )
  return groupId ? (statuses.get(groupId) ?? null) : null
}

// ---------- Sitzung je Gruppe ----------

interface Session {
  groupId: string
  root: string
  client: LspClient
  ready: Promise<boolean>
  /** Beim Server geöffnete Dokumente: Pfad (absolut) → Version. */
  open: Map<string, number>
  subs: Map<string, monaco.IDisposable>
}

const sessions = new Map<string, Session>()
/** Letzte Diagnosen je Datei (absoluter Pfad), auch für noch nicht offene Modelle. */
const diagnostics = new Map<string, L.Diagnostic[]>()

const MARKER_OWNER = 'jdtls'
const absPath = (m: monaco.editor.ITextModel): string => m.uri.path
const docUri = (abs: string): string => monaco.Uri.file(abs).toString()
const pathOf = (uri: string): string => monaco.Uri.parse(uri).path

const isJava = (m: monaco.editor.ITextModel): boolean => m.getLanguageId() === 'java' && !m.isDisposed()

function sessionFor(model: monaco.editor.ITextModel): Session | null {
  const owner = modelOwner(model)
  return owner ? (sessions.get(owner.groupId) ?? null) : null
}

/** Zählt Neustarts: eine neue Client-Kennung lässt Main den alten Server beenden und neu starten. */
let generation = 0

function startSession(groupId: string, root: string): Session {
  const clientId = `${CLIENT_ID}-${++generation}`
  const client = new LspClient(groupId, 'java')
  const s: Session = {
    groupId,
    root,
    client,
    ready: Promise.resolve(false),
    open: new Map(),
    subs: new Map(),
  }
  sessions.set(groupId, s)
  wireClient(s)
  s.ready = (async () => {
    setStatus(groupId, { state: 'starting' })
    const r = await window.stellwerk.lspStart(groupId, 'java', clientId)
    if (!r.ok) {
      setStatus(groupId, { state: 'error', code: r.code, message: r.message })
      return false
    }
    try {
      await client.request('initialize', L.initializeParams(root, r.rootUri))
    } catch (e) {
      setStatus(groupId, { state: 'error', code: 'crash', message: String(e) })
      return false
    }
    client.notify('initialized', {})
    client.notify('workspace/didChangeConfiguration', { settings: L.SETTINGS })
    if (statuses.get(groupId)?.state === 'starting') setStatus(groupId, { state: 'importing' })
    return true
  })()
  void s.ready.then((ok) => {
    if (!ok) return
    for (const { model } of groupModels(groupId)) if (isJava(model)) openDoc(s, model)
  })
  return s
}

function wireClient(s: Session): void {
  const { client, groupId } = s
  client.onNotification('textDocument/publishDiagnostics', (p) => {
    const { uri, diagnostics: list } = p as { uri: string; diagnostics: L.Diagnostic[] }
    const path = pathOf(uri)
    diagnostics.set(path, list)
    for (const { model } of groupModels(groupId)) if (absPath(model) === path) applyDiagnostics(model, list)
  })
  client.onNotification('language/status', (p) => {
    const { type, message } = p as { type: string; message: string }
    if (type === 'Started') setStatus(groupId, { state: 'ready' })
    else if (type === 'Error') setStatus(groupId, { state: 'error', code: 'crash', message })
    else if (statuses.get(groupId)?.state !== 'ready' && type === 'Starting')
      setStatus(groupId, { state: 'importing', message })
  })
  client.onNotification('language/progressReport', (p) => {
    const r = p as {
      task?: string
      subTask?: string
      status?: string
      workDone?: number
      totalWork?: number
      complete?: boolean
    }
    if (statuses.get(groupId)?.state === 'ready' || r.complete) return
    setStatus(groupId, {
      state: 'importing',
      message: [r.task, r.status].filter(Boolean).join(' – '),
      progress: r.totalWork ? Math.round(((r.workDone ?? 0) / r.totalWork) * 100) : undefined,
    })
  })
  for (const m of [
    'window/logMessage',
    'window/showMessage',
    'language/eventNotification',
    'language/actionableNotification',
    '$/progress',
    'telemetry/event',
  ])
    client.onNotification(m, () => {})
  client.onRequest('workspace/configuration', (p) =>
    (p as { items: { section?: string }[] }).items.map((i) => L.configSection(i.section)),
  )
  client.onRequest('client/registerCapability', () => null)
  client.onRequest('client/unregisterCapability', () => null)
  client.onRequest('window/workDoneProgress/create', () => null)
  client.onRequest('window/showMessageRequest', () => null)
  client.onRequest('workspace/workspaceFolders', () => [
    { uri: docUri(s.root), name: s.root.split('/').pop() },
  ])
  client.onRequest('workspace/applyEdit', (p) => ({
    applied: applyWorkspaceEdit((p as { edit: L.WorkspaceEdit }).edit),
  }))
}

window.stellwerk.onLspStatus((st) => {
  if (st.lang !== 'java') return
  if (st.state === 'installing') setStatus(st.groupId, { state: 'installing', progress: st.progress })
  else if (st.state === 'starting') setStatus(st.groupId, { state: 'starting', message: st.message })
  else if (st.state === 'error') setStatus(st.groupId, { state: 'error', code: st.code, message: st.message })
  else if (st.state === 'stopped') {
    const s = sessions.get(st.groupId)
    // Absichtlich beendet (Gruppe zu) oder abgestürzt: Sitzung verwerfen, beim nächsten .java neu starten.
    if (s) closeSession(s)
    setStatus(st.groupId, { state: 'stopped' })
  }
})

/** Build-Dateien, an denen ein Java-Projekt zu erkennen ist (irgendwo im Projektordner). */
const BUILD_FILE = /(^|\/)(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/

/**
 * Proaktiv beim Öffnen des Projekts im Editor: hat es Maven/Gradle-Dateien, startet jdtls gleich und liest das
 * Projekt ein, nicht erst beim ersten .java.
 */
export function ensureJava(groupId: string, root: string, files: readonly string[]): void {
  if (sessions.has(groupId) || statuses.get(groupId)?.state === 'stopped') return
  if (files.some((f) => BUILD_FILE.test(f))) startSession(groupId, root)
}

export const isJavaProject = (files: readonly string[]): boolean => files.some((f) => BUILD_FILE.test(f))

/** Neu starten (z. B. nach geänderter pom.xml oder wenn er hängt). */
export function restartJava(groupId: string, root: string): void {
  const s = sessions.get(groupId)
  if (s) closeSession(s)
  startSession(groupId, root)
}

/** Beenden; startet erst wieder über „Starten“ oder `restartJava`. */
export function stopJava(groupId: string): void {
  const s = sessions.get(groupId)
  if (s) closeSession(s)
  window.stellwerk.lspStop(groupId, 'java')
  setStatus(groupId, { state: 'stopped' })
}

function closeSession(s: Session): void {
  sessions.delete(s.groupId)
  for (const d of s.subs.values()) d.dispose()
  s.client.dispose()
}

// ---------- Dokumente ----------

function openDoc(s: Session, model: monaco.editor.ITextModel): void {
  const abs = absPath(model)
  if (s.open.has(abs) || model.isDisposed()) return
  let version = 1
  s.open.set(abs, version)
  s.client.notify('textDocument/didOpen', {
    textDocument: { uri: docUri(abs), languageId: 'java', version, text: model.getValue() },
  })
  const prev = diagnostics.get(abs)
  if (prev) applyDiagnostics(model, prev)
  s.subs.get(abs)?.dispose()
  s.subs.set(
    abs,
    model.onDidChangeContent((e) => {
      if (!s.open.has(abs)) return
      version++
      s.open.set(abs, version)
      s.client.notify('textDocument/didChange', {
        textDocument: { uri: docUri(abs), version },
        // Monaco liefert die Änderungen vom Dokumentende her – in dieser Reihenfolge anwendbar.
        contentChanges: e.changes.map((c) => ({ range: L.toLspRange(c.range), text: c.text })),
      })
    }),
  )
}

function closeDoc(s: Session, model: monaco.editor.ITextModel): void {
  const abs = absPath(model)
  // Dieselbe Datei kann (zweite Gruppe, Umbenennen) noch in einem anderen Modell offen sein.
  if (groupModels(s.groupId).some((x) => x.model !== model && absPath(x.model) === abs)) return
  s.subs.get(abs)?.dispose()
  s.subs.delete(abs)
  if (!s.open.delete(abs)) return
  s.client.notify('textDocument/didClose', { textDocument: { uri: docUri(abs) } })
}

function track(model: monaco.editor.ITextModel): void {
  if (!isJava(model) || model.uri.scheme === 'jdt') return
  // Das Modell ist beim Anlegen noch nicht in `state` eingetragen – kurz warten.
  window.setTimeout(() => {
    if (model.isDisposed() || !isJava(model)) return
    const owner = modelOwner(model)
    if (!owner) return
    if (!sessions.has(owner.groupId) && statuses.get(owner.groupId)?.state === 'stopped') return
    const s = sessions.get(owner.groupId) ?? startSession(owner.groupId, owner.root)
    void s.ready.then((ok) => ok && sessions.get(owner.groupId) === s && openDoc(s, model))
  }, 0)
}

function applyDiagnostics(model: monaco.editor.ITextModel, list: L.Diagnostic[]): void {
  if (model.isDisposed()) return
  monaco.editor.setModelMarkers(model, MARKER_OWNER, list.map(L.toMarker))
}

// ---------- Bearbeitungen vom Server ----------

/** Wendet eine WorkspaceEdit auf offene Modelle an; nicht offene Dateien bleiben unberührt (dann false). */
function applyWorkspaceEdit(edit: L.WorkspaceEdit): boolean {
  let all = true
  for (const [uri, edits] of L.editsByUri(edit)) {
    const path = pathOf(uri)
    const model = monaco.editor.getModels().find((m) => m.uri.path === path && m.uri.scheme !== 'jdt')
    if (!model) {
      all = false
      continue
    }
    model.pushEditOperations(
      [],
      edits.map((e) => ({ range: L.toRange(e.range), text: e.newText })),
      () => null,
    )
  }
  return all
}

// ---------- Monaco-Anbindung ----------

const EXEC = 'stellwerk.lsp.java.exec'

async function provide<T>(
  model: monaco.editor.ITextModel,
  fn: (s: Session, uri: string) => Promise<T | null>,
): Promise<T | null> {
  const s = sessionFor(model)
  if (!s || !(await s.ready) || !s.open.has(absPath(model))) return null
  try {
    return await fn(s, docUri(absPath(model)))
  } catch {
    return null
  }
}

/** Quelltext einer Bibliotheksklasse (jdt://…) als nur lesbares Modell – für Vorschau (⌥F12) und Hover. */
async function libraryModel(s: Session, uri: string): Promise<monaco.Uri> {
  const u = monaco.Uri.parse(uri)
  if (u.scheme !== 'jdt' || monaco.editor.getModel(u)) return u
  const text = await s.client.request<string | null>('java/classFileContents', { uri })
  if (text && !monaco.editor.getModel(u)) monaco.editor.createModel(text, 'java', u)
  return u
}

async function toLocations(
  s: Session,
  res: L.Location | L.Location[] | L.LocationLink[] | null,
): Promise<monaco.languages.Location[]> {
  const list = !res ? [] : Array.isArray(res) ? res : [res]
  const out: monaco.languages.Location[] = []
  for (const l of list) {
    const uri = 'targetUri' in l ? l.targetUri : l.uri
    const range = 'targetUri' in l ? l.targetSelectionRange : l.range
    out.push({ uri: await libraryModel(s, uri), range: L.toRange(range) })
  }
  return out
}

let registered = false

/** Einmal beim Start: Modelle beobachten und die Provider für Java anmelden. */
export function registerJava(): void {
  if (registered) return
  registered = true
  monaco.editor.getModels().forEach(track)
  monaco.editor.onDidCreateModel(track)
  monaco.editor.onDidChangeModelLanguage(({ model }) => track(model))
  monaco.editor.onWillDisposeModel((model) => {
    if (model.getLanguageId() !== 'java') return
    for (const s of sessions.values()) if (s.open.has(absPath(model))) closeDoc(s, model)
  })

  // Andere Datei des Projekts aus „Gehe zu Definition“ (⌘-Klick): als Tab öffnen.
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selection) {
      if (resource.scheme === 'jdt') return false
      for (const s of sessions.values()) {
        if (!resource.path.startsWith(`${s.root}/`)) continue
        const pos =
          selection && 'startLineNumber' in selection
            ? { line: selection.startLineNumber, col: selection.startColumn }
            : selection
              ? { line: selection.lineNumber, col: selection.column }
              : { line: 1, col: 1 }
        revealLine(s.groupId, resource.path.slice(s.root.length + 1), pos.line, '', pos.col)
        return true
      }
      return false
    },
  })

  monaco.editor.registerCommand(EXEC, (_acc, groupId: string, cmd: L.Command) => {
    const s = sessions.get(groupId)
    if (!s) return
    if (cmd.command === 'java.apply.workspaceEdit' && cmd.arguments?.[0]) {
      applyWorkspaceEdit(cmd.arguments[0] as L.WorkspaceEdit)
      return
    }
    void s.client
      .request('workspace/executeCommand', { command: cmd.command, arguments: cmd.arguments ?? [] })
      .catch((e: unknown) => notify(groupId, String(e), true))
  })

  // IntelliJ-Gewohnheiten: ⌥↩ Quick Fix, ⌃⌥O Imports ordnen.
  monaco.editor.addKeybindingRules([
    {
      keybinding: monaco.KeyMod.Alt | monaco.KeyCode.Enter,
      command: 'editor.action.quickFix',
      when: 'textInputFocus && !editorReadonly && editorHasCodeActionsProvider',
    },
    {
      keybinding: monaco.KeyMod.WinCtrl | monaco.KeyMod.Alt | monaco.KeyCode.KeyO,
      command: 'editor.action.organizeImports',
      when: 'textInputFocus && !editorReadonly && editorLangId == java',
    },
  ])

  const lsp = new WeakMap<monaco.languages.CompletionItem, { item: L.CompletionItem; groupId: string }>()

  monaco.languages.registerCompletionItemProvider('java', {
    triggerCharacters: ['.', '@', '#', '*', ':'],
    provideCompletionItems: (model, position, ctx, token) =>
      provide(model, async (s, uri) => {
        const res = await s.client.request<L.CompletionList | L.CompletionItem[] | null>(
          'textDocument/completion',
          {
            textDocument: { uri },
            position: L.toLspPosition(position),
            context: { triggerKind: ctx.triggerKind + 1, triggerCharacter: ctx.triggerCharacter },
          },
          token,
        )
        if (!res) return null
        const items = Array.isArray(res) ? res : res.items
        const word = model.getWordUntilPosition(position)
        const fallback = new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          position.column,
        )
        const suggestions = items.map((it) => {
          const m = L.toCompletion(it, fallback)
          if (m.command) m.command = L.mapCommand(m.command, s.groupId, EXEC)
          lsp.set(m, { item: it, groupId: s.groupId })
          return m
        })
        return { suggestions, incomplete: !Array.isArray(res) && res.isIncomplete }
      }),
    resolveCompletionItem: async (item, token) => {
      const src = lsp.get(item)
      const s = src && sessions.get(src.groupId)
      if (!src || !s) return item
      try {
        const r = await s.client.request<L.CompletionItem>('completionItem/resolve', src.item, token)
        if (!r) return item
        if (r.documentation) item.documentation = L.toDoc(r.documentation)
        if (r.detail) item.detail = r.detail
        if (r.additionalTextEdits)
          item.additionalTextEdits = r.additionalTextEdits.map((e) => ({
            range: L.toRange(e.range),
            text: e.newText,
          }))
      } catch {
        // ohne Details weiter
      }
      return item
    },
  })

  monaco.languages.registerHoverProvider('java', {
    provideHover: (model, position, token) =>
      provide(model, async (s, uri) => {
        const r = await s.client.request<L.Hover | null>(
          'textDocument/hover',
          { textDocument: { uri }, position: L.toLspPosition(position) },
          token,
        )
        return r ? L.toHover(r) : null
      }),
  })

  monaco.languages.registerSignatureHelpProvider('java', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [')'],
    provideSignatureHelp: (model, position, token) =>
      provide(model, async (s, uri) => {
        const r = await s.client.request<L.SignatureHelp | null>(
          'textDocument/signatureHelp',
          { textDocument: { uri }, position: L.toLspPosition(position) },
          token,
        )
        return r?.signatures.length ? { value: L.toSignatureHelp(r), dispose: () => {} } : null
      }),
  })

  monaco.languages.registerDefinitionProvider('java', {
    provideDefinition: (model, position, token) =>
      provide(model, async (s, uri) =>
        toLocations(
          s,
          await s.client.request(
            'textDocument/definition',
            { textDocument: { uri }, position: L.toLspPosition(position) },
            token,
          ),
        ),
      ),
  })

  monaco.languages.registerImplementationProvider('java', {
    provideImplementation: (model, position, token) =>
      provide(model, async (s, uri) =>
        toLocations(
          s,
          await s.client.request(
            'textDocument/implementation',
            { textDocument: { uri }, position: L.toLspPosition(position) },
            token,
          ),
        ),
      ),
  })

  monaco.languages.registerReferenceProvider('java', {
    provideReferences: (model, position, ctx, token) =>
      provide(model, async (s, uri) =>
        toLocations(
          s,
          await s.client.request(
            'textDocument/references',
            {
              textDocument: { uri },
              position: L.toLspPosition(position),
              context: { includeDeclaration: ctx.includeDeclaration },
            },
            token,
          ),
        ),
      ),
  })

  monaco.languages.registerDocumentSymbolProvider('java', {
    provideDocumentSymbols: (model, token) =>
      provide(model, async (s, uri) => {
        const r = await s.client.request<L.DocumentSymbol[] | null>(
          'textDocument/documentSymbol',
          { textDocument: { uri } },
          token,
        )
        return r ? r.filter((x) => 'range' in x).map(L.toSymbol) : null
      }),
  })

  monaco.languages.registerCodeActionProvider(
    'java',
    {
      provideCodeActions: async (model, range, ctx, token) => {
        const res = await provide(model, async (s, uri) => {
          const r = await s.client.request<(L.Command | L.CodeAction)[] | null>(
            'textDocument/codeAction',
            {
              textDocument: { uri },
              range: L.toLspRange(range),
              context: {
                // Originale Diagnosen zurückgeben: jdtls braucht `code`/`data` für seine Quick Fixes.
                diagnostics: ctx.markers
                  .map((m) => diagnostics.get(absPath(model))?.find((d) => L.sameDiagnostic(d, m)))
                  .filter((d): d is L.Diagnostic => !!d),
                only: ctx.only ? [ctx.only] : undefined,
                triggerKind: ctx.trigger,
              },
            },
            token,
          )
          return (r ?? []).map((a) => L.toCodeAction(a, s.groupId, EXEC, model))
        })
        return { actions: res ?? [], dispose: () => {} }
      },
    },
    { providedCodeActionKinds: ['quickfix', 'refactor', 'source', 'source.organizeImports'] },
  )
}
