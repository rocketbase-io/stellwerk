// Language Server im Editor: eine Sitzung je Gruppe und Server (Java, TypeScript, Python, YAML, Shell, Dockerfile,
// JSON, SQL – siehe `servers.ts`). Vervollständigung (mit Auto-Import), Hover, Parameterhilfe, Definition,
// Referenzen, Umbenennen, Gliederung, Quick Fixes (⌥↩), Imports ordnen (⌃⌥O) und Fehler. Main reicht die
// Nachrichten nur durch (`src/main/lsp/`).
import { useSyncExternalStore } from 'react'
import type { LspErrorCode, LspLang, TestRun } from '@shared/types'
import type { PluginLanguageServer, PluginLspKey } from '@shared/plugins'
import { onPluginsState } from '../../plugins/state'
import { t as tr } from '@shared/i18n'
import { monaco } from '../monaco'
import { getGroup, groupModels, modelOwner, notify, revealLine, setRenameHook } from '../state'
import { CLIENT_ID, LspClient } from './client'
import { findTests } from '../testLens'
import { requestPane } from '../toolPanes'
import * as L from './protocol'
import { editSteps, globMatches } from './textEdits'
import { applyWorkspaceEdit, needsDisk } from './workspaceEdit'
import { baseName } from '@shared/paths'
import { absIn, absOfUri, absOfUriPath, canonical, relIn, relOfUri, relOfUriPath, sameUriPath } from './paths'
import { IS_MAC } from '../../format'
import {
  projectServers,
  serverById,
  serverForLanguage,
  serversForLanguage,
  SERVERS,
  type ServerConfig,
} from './servers'

// ---------- Zustand je Gruppe und Server (für die Statuszeile) ----------

/** `offer`: großer Server noch nicht installiert – erst auf Klick laden (Kotlin, ~365 MB). */
/** `idle`: nach Leerlauf beendet (spart Speicher), startet beim nächsten Öffnen einer Datei wieder. */
export type LspState =
  'offer' | 'installing' | 'starting' | 'importing' | 'ready' | 'error' | 'stopped' | 'idle'
export interface LspUiStatus {
  state: LspState
  message?: string
  progress?: number
  code?: LspErrorCode
  /** Z. B. die verbundene Datenbank. */
  note?: string
}

const key = (groupId: string, lang: LspLang): string => `${groupId}:${lang}`
const statuses = new Map<string, LspUiStatus>()
const statusListeners = new Set<() => void>()
let statusVersion = 0

function setStatus(groupId: string, lang: LspLang, s: LspUiStatus): void {
  const prev = statuses.get(key(groupId, lang))
  statuses.set(key(groupId, lang), { ...s, note: s.note ?? (s.state === 'ready' ? prev?.note : undefined) })
  statusVersion++
  for (const l of statusListeners) l()
}

export function useLspStatus(groupId: string | null, lang: LspLang | null): LspUiStatus | null {
  useSyncExternalStore(
    (cb) => {
      statusListeners.add(cb)
      return () => statusListeners.delete(cb)
    },
    () => statusVersion,
  )
  return groupId && lang ? (statuses.get(key(groupId, lang)) ?? null) : null
}

// ---------- Sitzungen ----------

interface Doc {
  version: number
  /** Letzte Pull-Diagnose (TypeScript 7). */
  resultId?: string
  timer?: number
}

interface Session {
  groupId: string
  root: string
  cfg: ServerConfig
  client: LspClient
  ready: Promise<boolean>
  caps: Record<string, unknown>
  /** Beim Server geöffnete Dokumente (absoluter Pfad). */
  open: Map<string, Doc>
  /** Pfade aus dem Start (z. B. Vue-Plugin für den TypeScript-Server). */
  paths: Record<string, string>
  subs: Map<string, monaco.IDisposable>
}

const sessions = new Map<string, Session>()

/** Server ohne offene Datei nach dieser Zeit beenden – außer solche, die das Projekt ausmacht (Java, TypeScript …). */
const IDLE_MS =
  (import.meta.env.DEV && Number(localStorage.getItem('stellwerk.dev.lspIdleMs'))) || 10 * 60_000
const idleTimers = new Map<string, number>()
/** Gerade wegen Leerlauf beendet: das „stopped“ von Main nicht als „vom Nutzer beendet“ werten. */
const idling = new Set<string>()

function scheduleIdle(s: Session): void {
  const k = key(s.groupId, s.cfg.id)
  window.clearTimeout(idleTimers.get(k))
  if (s.open.size) return void idleTimers.delete(k)
  const files = getGroup(s.groupId)?.files ?? []
  if (s.cfg.proactive && files.some((f) => s.cfg.proactive!.test(f))) return
  idleTimers.set(
    k,
    window.setTimeout(() => {
      idleTimers.delete(k)
      if (sessions.get(k) !== s || s.open.size) return
      idling.add(k)
      closeSession(s)
      window.stellwerk.lspStop(s.groupId, s.cfg.id)
      setStatus(s.groupId, s.cfg.id, { state: 'idle' })
    }, IDLE_MS),
  )
}
/** Legende der semantischen Tokens je Server (gleich für alle Gruppen). */
const legends = new Map<LspLang, monaco.languages.SemanticTokensLegend>()
/**
 * Monaco fragt semantische Tokens einmal beim Anlegen des Modells ab – da kennt der Server die Datei oft noch nicht.
 * Dieses Ereignis lässt Monaco neu fragen, sobald er sie kennt (oder selbst ein Refresh verlangt).
 */
const semanticChanged = new monaco.Emitter<void>()
/** Dasselbe für Inlay Hints. */
const inlayChanged = new monaco.Emitter<void>()
/** Und für Code Lenses (Server meldet geänderte Verwendungen). */
const lensChanged = new monaco.Emitter<monaco.languages.CodeLensProvider>()
// Nur in der Entwicklung: Sitzungen für Tests über die Dev-Hooks (`js:`-Befehle).
if (import.meta.env.DEV) (window as unknown as { __lsp: unknown }).__lsp = { sessions, statuses, legends }
/** Letzte Diagnosen je Server und Datei (absoluter Pfad), auch für noch nicht offene Modelle. */
const diagnostics = new Map<string, L.Diagnostic[]>()
const diagKey = (lang: LspLang, path: string): string => `${lang}\0${path}`

const markerOwner = (lang: LspLang): string => `lsp-${lang}`
// „Absolut“ ist hier überall die Schlüsselform aus `paths.ts` (`C:/proj/a.ts` bzw. `/proj/a.ts`).
const absPath = (m: monaco.editor.ITextModel): string => absOfUriPath(m.uri.path)
const docUri = (abs: string): string => monaco.Uri.file(abs).toString()
const pathOf = (uri: string): string => absOfUri(uri) ?? absOfUriPath(monaco.Uri.parse(uri).path)
const isFileModel = (m: monaco.editor.ITextModel): boolean => !m.isDisposed() && m.uri.scheme !== 'jdt'

/** Zählt Neustarts: eine neue Client-Kennung lässt Main den alten Server beenden und neu starten. */
let generation = 0

function startSession(groupId: string, root: string, cfg: ServerConfig): Session {
  const lang = cfg.id
  const clientId = `${CLIENT_ID}-${++generation}`
  const client = new LspClient(groupId, lang)
  const s: Session = {
    groupId,
    root,
    cfg,
    client,
    ready: Promise.resolve(false),
    caps: {},
    open: new Map(),
    paths: {},
    subs: new Map(),
  }
  sessions.set(key(groupId, lang), s)
  wireClient(s)
  const files = getGroup(groupId)?.files ?? []
  s.ready = (async () => {
    setStatus(groupId, lang, { state: 'starting' })
    const r = await window.stellwerk.lspStart(groupId, lang, clientId)
    if (sessions.get(key(groupId, lang)) !== s) return false
    if (!r.ok) {
      setStatus(groupId, lang, { state: 'error', code: r.code, message: r.message })
      return false
    }
    s.paths = r.paths ?? {}
    try {
      const init = await client.request<{ capabilities?: Record<string, unknown> }>(
        'initialize',
        L.initializeParams(
          root,
          r.rootUri,
          cfg.initOptions?.(root, r.rootUri, files, r.paths ?? {}),
          r.pid ?? null,
        ),
      )
      s.caps = init?.capabilities ?? {}
      ensureSemanticProvider(cfg, s.caps)
    } catch (e) {
      setStatus(groupId, lang, { state: 'error', code: 'crash', message: String(e) })
      return false
    }
    client.notify('initialized', {})
    client.notify('workspace/didChangeConfiguration', { settings: cfg.settings(root, files) })
    // Java meldet „bereit“ selbst, sobald das Projekt eingelesen ist.
    if (lang === 'java') {
      if (statuses.get(key(groupId, lang))?.state === 'starting')
        setStatus(groupId, lang, { state: 'importing', note: r.note })
    } else setStatus(groupId, lang, { state: 'ready', note: r.note })
    return true
  })()
  void s.ready.then((ok) => {
    if (!ok) return
    for (const { model } of groupModels(groupId))
      if (isFileModel(model) && cfg.monacoLangs.includes(model.getLanguageId())) openDoc(s, model)
  })
  return s
}

function wireClient(s: Session): void {
  const { client, groupId } = s
  const lang = s.cfg.id
  client.onNotification('textDocument/publishDiagnostics', (p) => {
    const { uri, diagnostics: list } = p as { uri: string; diagnostics: L.Diagnostic[] }
    storeDiagnostics(s, canonical(s.root, pathOf(uri)), list)
  })
  if (lang === 'java') {
    client.onNotification('language/status', (p) => {
      const { type, message } = p as { type: string; message: string }
      if (type === 'Started') {
        setStatus(groupId, lang, { state: 'ready' })
        linkSpring(groupId)
      } else if (type === 'Error') setStatus(groupId, lang, { state: 'error', code: 'crash', message })
      else if (statuses.get(key(groupId, lang))?.state !== 'ready' && type === 'Starting')
        setStatus(groupId, lang, { state: 'importing', message })
    })
    client.onNotification('language/progressReport', (p) => {
      const r = p as {
        task?: string
        status?: string
        workDone?: number
        totalWork?: number
        complete?: boolean
      }
      if (statuses.get(key(groupId, lang))?.state === 'ready' || r.complete) return
      setStatus(groupId, lang, {
        state: 'importing',
        message: [r.task, r.status].filter(Boolean).join(' – '),
        progress: r.totalWork ? Math.round(((r.workDone ?? 0) / r.totalWork) * 100) : undefined,
      })
    })
  }
  for (const m of [
    'window/logMessage',
    'window/showMessage',
    'language/eventNotification',
    'language/actionableNotification',
    '$/progress',
    'telemetry/event',
    '$/logTrace',
  ])
    client.onNotification(m, () => {})
  if (lang === 'java')
    // Rückrufe der Spring-Erweiterungen in jdtls (Classpath geändert …) gehen an den Spring-Server.
    client.onRequest('workspace/executeClientCommand', async (p) => {
      const sp = sessions.get(key(groupId, 'spring'))
      if (!sp || !(await sp.ready)) return null
      const { command, arguments: args } = p as { command: string; arguments?: unknown[] }
      return sp.client.request('workspace/executeCommand', { command, arguments: args ?? [] })
    })
  if (lang === 'spring') wireSpring(s)
  if (lang === 'vue') wireVue(s)
  client.onRequest('workspace/configuration', (p) => {
    const files = getGroup(groupId)?.files ?? []
    return (p as { items: { section?: string; scopeUri?: string }[] }).items.map((i) =>
      L.configSection(s.cfg.settings(s.root, files, i.scopeUri ? pathOf(i.scopeUri) : undefined), i.section),
    )
  })
  for (const m of ['xml/executeClientCommand', 'xml/actionableNotification']) client.onRequest(m, () => null)
  // ESLint fragt nach Dingen, die nur VS Code anzeigt (Ausgabefenster, Dokumentation) – freundlich bestätigen.
  for (const m of ['eslint/openDoc', 'eslint/confirmESLintExecution', 'eslint/noLibrary', 'eslint/noConfig'])
    client.onRequest(m, () => ({}))
  client.onRequest('client/registerCapability', () => null)
  client.onRequest('client/unregisterCapability', () => null)
  client.onRequest('window/workDoneProgress/create', () => null)
  client.onRequest('window/showMessageRequest', () => null)
  client.onRequest('workspace/workspaceFolders', () => [{ uri: docUri(s.root), name: baseName(s.root) }])
  client.onRequest('workspace/applyEdit', async (p) => ({
    applied: await applyEdit(s, (p as { edit: L.WorkspaceEdit }).edit),
  }))
  client.onRequest('workspace/diagnostic/refresh', () => {
    for (const abs of s.open.keys()) schedulePull(s, abs, 50)
    return null
  })
  client.onRequest('workspace/semanticTokens/refresh', () => {
    refreshSemantic()
    return null
  })
  client.onRequest('workspace/inlayHint/refresh', () => {
    refreshSemantic()
    return null
  })
  client.onRequest('workspace/codeLens/refresh', () => {
    lensChanged.fire(undefined as unknown as monaco.languages.CodeLensProvider)
    return null
  })
}

// ---------- Vue ⇄ TypeScript ----------

/**
 * Vue 3 fragt TypeScript-Wissen über `tsserver/request` an; der TypeScript-Server (mit Vue-Plugin) beantwortet es über
 * `typescript.tsserverRequest`. Fehlt ihm das Plugin (Vue-Server eben erst installiert), wird er neu gestartet.
 */
function wireVue(s: Session): void {
  const { client, groupId, root } = s
  client.onNotification('tsserver/request', (p) => {
    // vscode-jsonrpc verpackt ein Array als Parameter noch einmal: [[id, Befehl, Argumente]].
    const [[id, command, args]] = p as [[number, string, unknown]]
    void (async () => {
      const ts = sessions.get(key(groupId, 'typescript'))
      const body =
        ts && (await ts.ready)
          ? await ts.client
              .request<{ body?: unknown } | null>('workspace/executeCommand', {
                command: 'typescript.tsserverRequest',
                arguments: [command, args, { isAsync: true, lowPriority: true }],
              })
              .then((r) => r?.body ?? null)
              .catch(() => null)
          : null
      client.notify('tsserver/response', [[id, body]])
    })()
  })
  void s.ready.then((ok) => {
    if (!ok) return
    const ts = sessions.get(key(groupId, 'typescript'))
    if (!ts) startOrOffer(groupId, root, serverById('typescript'))
    else void ts.ready.then(() => !ts.paths.vuePlugin && restartServer(groupId, root, 'typescript'))
  })
}

// ---------- Spring Boot ⇄ jdtls ----------

/** Anfragen des Spring-Servers, die jdtls (mit den Spring-Erweiterungen) beantwortet: Methode → jdtls-Befehl. */
const SPRING_TO_JDT: Record<string, string> = {
  'sts/javaType': 'sts.java.type',
  'sts/javadocHoverLink': 'sts.java.javadocHoverLink',
  'sts/javaLocation': 'sts.java.location',
  'sts/javadoc': 'sts.java.javadoc',
  'sts/javaSearchTypes': 'sts.java.search.types',
  'sts/javaSearchPackages': 'sts.java.search.packages',
  'sts/javaSubTypes': 'sts.java.hierarchy.subtypes',
  'sts/javaSuperTypes': 'sts.java.hierarchy.supertypes',
  'sts/javaCodeComplete': 'sts.java.code.completions',
  'sts/project/gav': 'sts.project.gav',
}

/** jdtls der Gruppe, sobald er das Projekt eingelesen hat (sonst null). */
async function javaFor(groupId: string): Promise<Session | null> {
  const j = sessions.get(key(groupId, 'java'))
  return j && (await j.ready) ? j : null
}

function wireSpring(s: Session): void {
  const { client, groupId } = s
  const viaJdt = async (command: string, args: unknown[]): Promise<unknown> => {
    const j = await javaFor(groupId)
    if (!j) throw new Error('jdtls läuft nicht')
    return j.client.request('workspace/executeCommand', { command, arguments: args })
  }
  for (const [method, command] of Object.entries(SPRING_TO_JDT))
    client.onRequest(method, (p) => viaJdt(command, [p]))
  client.onRequest('sts/addClasspathListener', (p) =>
    viaJdt('sts.java.addClasspathListener', [(p as { callbackCommandId: string }).callbackCommandId]),
  )
  client.onRequest('sts/removeClasspathListener', (p) =>
    viaJdt('sts.java.removeClasspathListener', [(p as { callbackCommandId: string }).callbackCommandId]),
  )
  // Nur in VS Code sichtbar (Hervorhebungen von Live-Daten, Cursor setzen, Fortschritt).
  client.onRequest('sts/moveCursor', () => ({ applied: true }))
  for (const m of ['sts/highlight', 'sts/progress', 'sts/liveprocess/updated', 'sts/spring/index/updated'])
    client.onNotification(m, () => {})
  void s.ready.then((ok) => ok && linkSpring(groupId))
}

/** Gekoppelt (je Spring-Sitzung einmal): Spring darf jetzt Classpath-Beobachter bei jdtls anmelden. */
const springLinked = new WeakSet<Session>()

/** Erst wenn beide laufen und jdtls das Projekt kennt: Classpath-Abgleich einschalten. */
function linkSpring(groupId: string): void {
  const sp = sessions.get(key(groupId, 'spring'))
  const j = sessions.get(key(groupId, 'java'))
  if (!sp || !j || springLinked.has(sp) || statuses.get(key(groupId, 'java'))?.state !== 'ready') return
  void sp.ready.then((ok) => {
    if (!ok || springLinked.has(sp) || sessions.get(key(groupId, 'spring')) !== sp) return
    springLinked.add(sp)
    void sp.client
      .request('workspace/executeCommand', {
        command: 'sts.vscode-spring-boot.enableClasspathListening',
        arguments: [true],
      })
      .catch(() => springLinked.delete(sp))
  })
}

window.stellwerk.onLspStatus((st) => {
  const k = key(st.groupId, st.lang)
  if (st.state === 'installing')
    setStatus(st.groupId, st.lang, { state: 'installing', progress: st.progress })
  else if (st.state === 'starting') setStatus(st.groupId, st.lang, { state: 'starting', message: st.message })
  else if (st.state === 'error') {
    setStatus(st.groupId, st.lang, { state: 'error', code: st.code, message: st.message })
    const s = sessions.get(k)
    if (s) closeSession(s)
  } else if (st.state === 'stopped') {
    // Leerlauf: bleibt startbereit.
    if (idling.delete(k)) return
    // Absichtlich beendet (Gruppe zu): Sitzung verwerfen.
    const s = sessions.get(k)
    if (s) closeSession(s)
    setStatus(st.groupId, st.lang, { state: 'stopped' })
  }
})

/** Beim Öffnen des Projekts im Editor: Server mit erkanntem Projekt (Maven/Gradle, tsconfig) gleich starten. */
export function ensureProjectServers(groupId: string, root: string, files: readonly string[]): void {
  for (const cfg of projectServers(files)) startOrOffer(groupId, root, cfg)
}

const waitingForFiles = new Set<string>()

/** Wartet (höchstens eine Minute), bis die Dateiliste der Gruppe geladen ist. */
async function filesLoaded(groupId: string): Promise<void> {
  for (let i = 0; i < 120 && !getGroup(groupId)?.filesLoaded; i++)
    await new Promise((r) => setTimeout(r, 500))
}

/** Nutzt das Projekt den Zusatzserver (ESLint-Konfiguration, Tailwind)? Je Gruppe einmal geprüft. */
const applicable = new Map<string, boolean | 'checking'>()

/** Läuft gerade die Rückfrage „schon installiert?“ (nicht doppelt fragen). */
const checking = new Set<string>()

/**
 * Laufende Sitzung oder neu starten – außer der Nutzer hat ihn beendet, er ist nicht startbar (kein Node/JDK) oder
 * er ist groß und noch nicht installiert: dann bietet die Statuszeile ihn an (Kotlin, oft nur für Gradle-Skripte).
 */
function startOrOffer(groupId: string, root: string, cfg: ServerConfig): Session | null {
  const k = key(groupId, cfg.id)
  const running = sessions.get(k)
  if (running) return running
  const st = statuses.get(k)?.state
  if (st === 'stopped' || st === 'error' || st === 'offer') return null
  if (cfg.requires) {
    const fits = applicable.get(k)
    // Dateiliste noch nicht geladen (offene Dateien werden beim Start vorher wiederhergestellt): warten statt mit
    // leerer Liste „passt nicht“ zu merken.
    if (fits === undefined && !getGroup(groupId)?.filesLoaded) {
      if (!waitingForFiles.has(k)) {
        waitingForFiles.add(k)
        void filesLoaded(groupId).then(() => {
          waitingForFiles.delete(k)
          startOrOffer(groupId, root, cfg)
        })
      }
      return null
    }
    if (fits === undefined) {
      // Einmal je Gruppe prüfen, ob das Projekt ihn nutzt; danach (wenn ja) hier weiter.
      applicable.set(k, 'checking')
      const files = getGroup(groupId)?.files ?? []
      const read = async (rel: string): Promise<string | null> => {
        const r = await window.stellwerk.filesRead(groupId, rel).catch(() => null)
        return r?.kind === 'text' ? r.content : null
      }
      void Promise.resolve(cfg.requires(files, read)).then((ok) => {
        applicable.set(k, ok)
        if (ok) startOrOffer(groupId, root, cfg)
      })
      return null
    }
    if (fits !== true) return null
  }
  if (!cfg.askBeforeInstall) return startSession(groupId, root, cfg)
  if (checking.has(k)) return null
  checking.add(k)
  void window.stellwerk
    .lspInstalled(cfg.id, groupId)
    .then((installed) => {
      if (sessions.has(k)) return
      if (installed) startSession(groupId, root, cfg)
      else setStatus(groupId, cfg.id, { state: 'offer' })
    })
    .finally(() => checking.delete(k))
  return null
}

/** Neu starten (z. B. nach geänderter pom.xml, oder wenn er hängt). */
export function restartServer(groupId: string, root: string, lang: LspLang): void {
  const s = sessions.get(key(groupId, lang))
  if (s) closeSession(s)
  startSession(groupId, root, serverById(lang))
}

/** Beenden; startet erst wieder über „Starten“. */
export function stopServer(groupId: string, lang: LspLang): void {
  const s = sessions.get(key(groupId, lang))
  if (s) closeSession(s)
  window.stellwerk.lspStop(groupId, lang)
  setStatus(groupId, lang, { state: 'stopped' })
}

function closeSession(s: Session): void {
  window.clearTimeout(idleTimers.get(key(s.groupId, s.cfg.id)))
  if (sessions.get(key(s.groupId, s.cfg.id)) === s) sessions.delete(key(s.groupId, s.cfg.id))
  for (const d of s.subs.values()) d.dispose()
  for (const d of s.open.values()) window.clearTimeout(d.timer)
  for (const k of [...diagnostics.keys()])
    if (k.startsWith(diagKey(s.cfg.id, `${absIn(s.root, '')}/`))) diagnostics.delete(k)
  for (const cb of diagListeners) cb()
  s.client.dispose()
}

// ---------- Eingebaute Monaco-Dienste ----------

/**
 * TypeScript/JavaScript und JSON kommen vom Language Server; Monacos eigene Dienste dafür liefern nur
 * Vorschläge, Hover und Fehler ohne Projektkontext (und zeigten alles doppelt). Monaco liest diese Einstellung
 * nur, wenn das erste Modell der Sprache entsteht – deshalb hier, vor dem ersten Modell. Färbung, Faltung und
 * Formatierung bleiben eingebaut.
 */
function quietBuiltins(): void {
  const tsMode = {
    completionItems: false,
    hovers: false,
    documentSymbols: false,
    definitions: false,
    references: false,
    documentHighlights: false,
    rename: false,
    diagnostics: false,
    documentRangeFormattingEdits: true,
    signatureHelp: false,
    onTypeFormattingEdits: true,
    codeActions: false,
    inlayHints: false,
  }
  monaco.typescript.typescriptDefaults.setModeConfiguration(tsMode)
  monaco.typescript.javascriptDefaults.setModeConfiguration(tsMode)
  monaco.json.jsonDefaults.setModeConfiguration({
    documentFormattingEdits: true,
    documentRangeFormattingEdits: true,
    completionItems: false,
    hovers: false,
    documentSymbols: false,
    tokens: true,
    colors: true,
    foldingRanges: true,
    diagnostics: false,
    selectionRanges: true,
  })
}

// ---------- Dokumente ----------

const diagListeners = new Set<() => void>()
export function onDiagnostics(cb: () => void): () => void {
  diagListeners.add(cb)
  return () => diagListeners.delete(cb)
}

/** Diagnosen aller Dateien unter `root`, auch geschlossener – Java, Rust, Go, Python melden das ganze Projekt. */
export function diagnosticsUnder(root: string): { path: string; source: string; list: L.Diagnostic[] }[] {
  const out: { path: string; source: string; list: L.Diagnostic[] }[] = []
  for (const [k, list] of diagnostics) {
    const [lang, abs] = k.split('\0')
    const path = list.length ? relIn(root, abs) : null
    if (path) out.push({ path, source: lang, list })
  }
  return out
}

function storeDiagnostics(s: Session, path: string, list: L.Diagnostic[]): void {
  if (list.length) diagnostics.set(diagKey(s.cfg.id, path), list)
  else diagnostics.delete(diagKey(s.cfg.id, path))
  for (const cb of diagListeners) cb()
  for (const { model } of groupModels(s.groupId))
    if (absPath(model) === path) applyDiagnostics(s.cfg.id, model, list)
}

function applyDiagnostics(lang: LspLang, model: monaco.editor.ITextModel, list: L.Diagnostic[]): void {
  if (model.isDisposed()) return
  monaco.editor.setModelMarkers(model, markerOwner(lang), list.map(L.toMarker))
}

/** Pull-Diagnosen (Server mit `diagnosticProvider`, z. B. TypeScript 7): kurz nach Öffnen/Tippen abfragen. */
function schedulePull(s: Session, abs: string, delay = 300): void {
  if (!s.caps.diagnosticProvider) return
  const doc = s.open.get(abs)
  if (!doc) return
  window.clearTimeout(doc.timer)
  doc.timer = window.setTimeout(() => {
    void s.client
      .request<L.DocumentDiagnosticReport | null>('textDocument/diagnostic', {
        textDocument: { uri: docUri(abs) },
        previousResultId: doc.resultId,
      })
      .then((r) => {
        if (!r || !s.open.has(abs)) return
        doc.resultId = r.resultId
        if (r.kind === 'full') storeDiagnostics(s, abs, r.items)
      })
      .catch(() => {})
  }, delay)
}

function openDoc(s: Session, model: monaco.editor.ITextModel): void {
  const abs = absPath(model)
  if (s.open.has(abs) || model.isDisposed() || (s.cfg.accepts && !s.cfg.accepts(abs))) return
  // .vue beim TypeScript-Server nur mit Vue-Plugin (sonst versteht er die Datei nicht).
  if (s.cfg.id === 'typescript' && abs.endsWith('.vue') && !s.paths.vuePlugin) return
  const doc: Doc = { version: 1 }
  s.open.set(abs, doc)
  scheduleIdle(s)
  s.client.notify('textDocument/didOpen', {
    textDocument: {
      uri: docUri(abs),
      languageId: s.cfg.languageId(abs),
      version: doc.version,
      text: model.getValue(),
    },
  })
  const prev = diagnostics.get(diagKey(s.cfg.id, abs))
  if (prev) applyDiagnostics(s.cfg.id, model, prev)
  if (s.caps.semanticTokensProvider || s.caps.inlayHintProvider) refreshSemantic()
  schedulePull(s, abs, 100)
  s.subs.get(abs)?.dispose()
  s.subs.set(
    abs,
    model.onDidChangeContent((e) => {
      if (s.open.get(abs) !== doc) return
      doc.version++
      s.client.notify('textDocument/didChange', {
        textDocument: { uri: docUri(abs), version: doc.version },
        // Eine Änderung: als Bereich (schnell). Mehrere auf einmal (Quick Fix, Mehrfachcursor) oder ein Austausch
        // des ganzen Texts: vollständig senden – die Bereiche beziehen sich alle auf den Stand davor, LSP wendet
        // sie aber nacheinander an; in falscher Reihenfolge liefen Editor und Server auseinander.
        contentChanges:
          e.changes.length === 1 && !e.isFlush
            ? [{ range: L.toLspRange(e.changes[0].range), text: e.changes[0].text }]
            : [{ text: model.getValue() }],
      })
      schedulePull(s, abs)
    }),
  )
}

function closeDoc(s: Session, model: monaco.editor.ITextModel): void {
  const abs = absPath(model)
  // Dieselbe Datei kann (zweite Gruppe, Umbenennen) noch in einem anderen Modell offen sein.
  if (groupModels(s.groupId).some((x) => x.model !== model && absPath(x.model) === abs)) return
  s.subs.get(abs)?.dispose()
  s.subs.delete(abs)
  const doc = s.open.get(abs)
  if (!doc) return
  window.clearTimeout(doc.timer)
  s.open.delete(abs)
  s.client.notify('textDocument/didClose', { textDocument: { uri: docUri(abs) } })
  scheduleIdle(s)
}

function track(model: monaco.editor.ITextModel): void {
  if (!isFileModel(model) || !serversForLanguage(model.getLanguageId()).length) return
  // Das Modell ist beim Anlegen noch nicht in `state` eingetragen – kurz warten.
  window.setTimeout(() => {
    if (!isFileModel(model)) return
    const owner = modelOwner(model)
    if (!owner) return
    // Alle Server der Sprache (TypeScript, dazu ESLint und Tailwind, wenn das Projekt sie nutzt).
    for (const cfg of serversForLanguage(model.getLanguageId())) {
      const k = key(owner.groupId, cfg.id)
      const s = startOrOffer(owner.groupId, owner.root, cfg)
      // Ohne Sitzung (angeboten, beendet, noch geprüft): später öffnet `startSession` alle Modelle der Gruppe.
      void s?.ready.then((ok) => ok && sessions.get(k) === s && openDoc(s, model))
    }
  }, 0)
}

// ---------- Bearbeitungen vom Server ----------

/** Änderung des Servers anwenden und sagen, was geschah. false = nichts oder nicht alles geändert. */
async function applyEdit(s: Session, edit: L.WorkspaceEdit, quiet = false): Promise<boolean> {
  if (!editSteps(edit).length) return true
  const r = await applyWorkspaceEdit(s.groupId, s.root, edit)
  if (r.outside) notify(s.groupId, tr('editor:lsp.editOutside'), true)
  else if (r.failed.length)
    notify(s.groupId, tr('editor:lsp.editFailed', { files: r.failed.slice(0, 3).join(', ') }), true)
  else if (!quiet && r.files.length > 1)
    notify(s.groupId, tr('editor:lsp.editDone', { count: r.files.length }))
  return !r.outside && !r.failed.length
}

// ---------- Datei umbenennen oder verschieben: Importe anpassen ----------

interface FileOperationFilter {
  pattern: { glob: string; matches?: 'file' | 'folder' }
}
const fileFilters = (s: Session, op: 'willRename' | 'didRename'): FileOperationFilter[] =>
  (s.caps.workspace as { fileOperations?: Record<string, { filters?: FileOperationFilter[] }> } | undefined)
    ?.fileOperations?.[op]?.filters ?? []

/** So lange darf ein Server über die Importe nachdenken; danach wird ohne sie umbenannt. */
const RENAME_TIMEOUT = 15_000

function renameTargets(groupId: string, from: string, op: 'willRename' | 'didRename'): Session[] {
  const folder = !getGroup(groupId)?.files.includes(from)
  return [...sessions.values()].filter(
    (s) =>
      s.groupId === groupId &&
      fileFilters(s, op).some(
        (f) =>
          (!f.pattern.matches || (f.pattern.matches === 'folder') === folder) &&
          globMatches(f.pattern.glob, absIn(s.root, from)),
      ),
  )
}

/** tsserver kennt ein Projekt erst, wenn daraus eine Datei offen ist: für die Dauer von `fn` eine öffnen. */
async function withOpenFile<T>(s: Session, under: string, fn: () => Promise<T>): Promise<T> {
  const rel = getGroup(s.groupId)?.files.find(
    (f) => (f === under || f.startsWith(`${under}/`)) && /\.(m|c)?[jt]sx?$/.test(f),
  )
  const abs = absIn(s.root, rel ?? '')
  if (s.cfg.id !== 'typescript' || !rel || s.open.has(abs)) return fn()
  const file = await window.stellwerk.filesRead(s.groupId, rel).catch(() => null)
  if (file?.kind !== 'text') return fn()
  s.client.notify('textDocument/didOpen', {
    textDocument: { uri: docUri(abs), languageId: s.cfg.languageId(abs), version: 1, text: file.content },
  })
  try {
    return await fn()
  } finally {
    // Inzwischen richtig geöffnet? Dann gehört das Dokument dem Editor.
    if (!s.open.has(abs)) s.client.notify('textDocument/didClose', { textDocument: { uri: docUri(abs) } })
  }
}

setRenameHook({
  async before(groupId, from, to) {
    for (const s of renameTargets(groupId, from, 'willRename')) {
      const files = [{ oldUri: docUri(absIn(s.root, from)), newUri: docUri(absIn(s.root, to)) }]
      const edit = await withOpenFile(s, from, () =>
        Promise.race([
          s.client.request<L.WorkspaceEdit | null>('workspace/willRenameFiles', { files }),
          new Promise<null>((r) => window.setTimeout(() => r(null), RENAME_TIMEOUT)),
        ]),
      ).catch(() => null)
      if (!edit) continue
      // Das Umbenennen selbst macht gleich `renamePath`.
      const moves = (c: unknown): boolean => (c as { kind?: string }).kind === 'rename'
      const rest = { ...edit, documentChanges: edit.documentChanges?.filter((c) => !moves(c)) }
      const count = new Set(editSteps(rest).map((x) => ('uri' in x ? x.uri : x.newUri))).size
      if (count && (await applyEdit(s, rest, true)))
        notify(groupId, tr('editor:lsp.importsUpdated', { count }))
    }
  },
  after(groupId, from, to) {
    for (const s of sessions.values())
      if (s.groupId === groupId && fileFilters(s, 'didRename').length)
        s.client.notify('workspace/didRenameFiles', {
          files: [{ oldUri: docUri(absIn(s.root, from)), newUri: docUri(absIn(s.root, to)) }],
        })
  },
})

// ---------- Monaco-Anbindung ----------

const EXEC = 'stellwerk.lsp.exec'
const OPTIMIZE_IMPORTS = 'stellwerk.lsp.optimizeImports'
const RUN_TEST = 'stellwerk.runTest'
const SHOW_REFS = 'stellwerk.lsp.showReferences'

/**
 * Anfrage an den Server `cfg` für dieses Modell – null, wenn er für die Gruppe nicht läuft, die Datei nicht kennt
 * oder die Fähigkeit `cap` nicht hat (mehrere Server je Sprache: TypeScript, ESLint, Tailwind).
 */
async function provide<T>(
  cfg: ServerConfig,
  model: monaco.editor.ITextModel,
  cap: string | null,
  fn: (s: Session, uri: string) => Promise<T | null>,
): Promise<T | null> {
  const owner = modelOwner(model)
  const s = owner ? sessions.get(key(owner.groupId, cfg.id)) : undefined
  if (!s || !(await s.ready) || !s.open.has(absPath(model))) return null
  if (cap && !s.caps[cap]) return null
  try {
    return await fn(s, docUri(absPath(model)))
  } catch {
    return null
  }
}

/** Quelltext einer Java-Bibliotheksklasse (jdt://…) als nur lesbares Modell – für Vorschau (⌥F12) und Hover. */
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

const pos = (p: monaco.IPosition): L.Position => L.toLspPosition(p)

let registered = false

/** Einmal beim Start: Modelle beobachten und die Provider aller Server anmelden. */
export function registerLsp(): void {
  if (registered) return
  registered = true
  quietBuiltins()

  // ⌃⌥O wie „Optimize Imports“ in IntelliJ: unbenutzte entfernen und ordnen. typescript-language-server trennt
  // beides (sein „Organize Imports“ sortiert nur), die anderen Server erledigen es in einer Aktion.
  monaco.editor.registerCommand(OPTIMIZE_IMPORTS, () => {
    const ed = monaco.editor.getEditors().find((e) => e.hasTextFocus())
    const model = ed?.getModel()
    if (!ed || !model) return
    if (serverForLanguage(model.getLanguageId())?.id === 'typescript') {
      ed.trigger('lsp', 'editor.action.codeAction', { kind: 'source.removeUnusedImports', apply: 'first' })
      window.setTimeout(() => ed.trigger('lsp', 'editor.action.organizeImports', null), 400)
    } else ed.trigger('lsp', 'editor.action.organizeImports', null)
  })
  monaco.editor.getModels().forEach(track)
  monaco.editor.onDidCreateModel(track)
  monaco.editor.onDidChangeModelLanguage(({ model }) => track(model))
  monaco.editor.onWillDisposeModel((model) => {
    for (const s of sessions.values()) if (s.open.has(absPath(model))) closeDoc(s, model)
  })

  // Andere Datei des Projekts aus „Gehe zu Definition“ (⌘-Klick): als Tab öffnen.
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selection) {
      if (resource.scheme === 'jdt') return false
      for (const s of sessions.values()) {
        const rel = relOfUriPath(s.root, resource.path)
        if (!rel) continue
        const at =
          selection && 'startLineNumber' in selection
            ? { line: selection.startLineNumber, col: selection.startColumn }
            : selection
              ? { line: selection.lineNumber, col: selection.column }
              : { line: 1, col: 1 }
        revealLine(s.groupId, rel, at.line, '', at.col)
        return true
      }
      return false
    },
  })

  monaco.editor.registerCommand(EXEC, (_acc, groupId: string, lang: LspLang, cmd: L.Command) => {
    const s = sessions.get(key(groupId, lang))
    if (!s) return
    const execute = (c: L.Command): void =>
      void s.client
        .request('workspace/executeCommand', { command: c.command, arguments: c.arguments ?? [] })
        .catch((e: unknown) => notify(groupId, String(e), true))
    if (cmd.command === 'java.apply.workspaceEdit' && cmd.arguments?.[0])
      return void applyEdit(s, cmd.arguments[0] as L.WorkspaceEdit)
    if (cmd.command === L.APPLY_EDIT) {
      const [edit, then] = cmd.arguments as [L.WorkspaceEdit, L.Command | undefined]
      return void applyEdit(s, edit).then((ok) => ok && then && execute(then))
    }
    execute(cmd)
  })

  // IntelliJ-Gewohnheiten: ⌥↩ Quick Fix, ⌃⌥O Imports ordnen, ⇧F6 Umbenennen.
  monaco.editor.addKeybindingRules([
    {
      keybinding: monaco.KeyMod.Alt | monaco.KeyCode.Enter,
      command: 'editor.action.quickFix',
      when: 'textInputFocus && !editorReadonly && editorHasCodeActionsProvider',
    },
    {
      // ⌃⌥O; außerhalb von macOS ist `WinCtrl` die Windows-Taste, dort wie in IntelliJ Strg+Alt+O.
      keybinding:
        (IS_MAC ? monaco.KeyMod.WinCtrl : monaco.KeyMod.CtrlCmd) | monaco.KeyMod.Alt | monaco.KeyCode.KeyO,
      command: OPTIMIZE_IMPORTS,
      when: 'textInputFocus && !editorReadonly',
    },
    {
      keybinding: monaco.KeyMod.Shift | monaco.KeyCode.F6,
      command: 'editor.action.rename',
      when: 'editorHasRenameProvider && editorTextFocus && !editorReadonly',
    },
  ])

  for (const cfg of SERVERS) for (const lang of cfg.monacoLangs) registerProviders(lang, cfg)
  registerTestLens()
  void import('../debug/debug').then((d) => d.registerDebugLens())
  onPluginsState((st) => syncPluginServers(st.languageServers))

  // „3 Verwendungen“ über Deklarationen (jdtls, TypeScript): Klick zeigt die Fundstellen wie ⇧F12.
  monaco.editor.registerCommand(SHOW_REFS, (_acc, uri: string, at: L.Position) => {
    const ed = monaco.editor.getEditors().find((e) => {
      const m = e.getModel()
      return !!m && sameUriPath(m.uri.path, monaco.Uri.parse(uri).path)
    })
    if (!ed) return
    const p = L.toRange({ start: at, end: at })
    ed.setPosition({ lineNumber: p.startLineNumber, column: p.startColumn })
    void ed.getAction('editor.action.referenceSearch.trigger')?.run()
  })
}

/**
 * Sprachserver aus Plugins: als Server-Konfiguration ergänzen (Provider anmelden, unbekannte Sprachen bei Monaco
 * anlegen) bzw. entfernen, wenn das Plugin aus ist – dann laufen seine Sitzungen auch nicht weiter.
 */
function syncPluginServers(list: PluginLanguageServer[]): void {
  const keys = new Set(list.map((l) => l.key))
  for (let i = SERVERS.length - 1; i >= 0; i--) {
    const cfg = SERVERS[i]
    if (!cfg.id.startsWith('plugin:') || keys.has(cfg.id as PluginLspKey)) continue
    SERVERS.splice(i, 1)
    for (const s of [...sessions.values()]) if (s.cfg.id === cfg.id) stopServer(s.groupId, cfg.id)
  }
  for (const l of list) {
    if (SERVERS.some((c) => c.id === l.key)) continue
    const known = new Set(monaco.languages.getLanguages().map((x) => x.id))
    for (const id of l.languages)
      if (!known.has(id))
        monaco.languages.register({
          id,
          extensions: l.extensions,
          filenames: l.filenames,
          aliases: [l.name, id],
        })
    const rx = l.rootPatterns.map((p) => p.replace(/[.+]/g, '\\$&')).join('|')
    const cfg: ServerConfig = {
      id: l.key,
      name: l.name,
      monacoLangs: l.languages,
      languageId: () => l.languages[0],
      proactive: rx ? new RegExp(`(^|/)(${rx})$`) : undefined,
      triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '(', ' '],
      signatureTriggers: ['(', ','],
      settings: () => l.settings,
      initOptions: () => l.initializationOptions,
    }
    SERVERS.push(cfg)
    for (const lang of cfg.monacoLangs) registerProviders(lang, cfg)
  }
  monaco.editor.getModels().forEach(track)
}

/** „▶ Ausführen“ über Testklassen und -methoden (JUnit, Vitest/Jest, pytest) – startet ein Terminal der Gruppe. */
function registerTestLens(): void {
  monaco.editor.registerCommand(RUN_TEST, async (_acc, groupId: string, rel: string, run: TestRun) => {
    const id = await window.stellwerk.runTest(groupId, rel, run).catch(() => null)
    if (id) requestPane(groupId, id)
    else notify(groupId, tr('editor:tests.noTool'), true)
  })
  for (const language of ['java', 'kotlin', 'typescript', 'javascript', 'python'])
    monaco.languages.registerCodeLensProvider(language, {
      provideCodeLenses: (model) => {
        const owner = modelOwner(model)
        const abs = absPath(model)
        const rel = owner && relIn(owner.root, abs)
        if (!owner || !rel) return { lenses: [], dispose: () => {} }
        const lenses = findTests(abs, model.getValue()).map((t, i) => ({
          id: `test-${i}`,
          range: new monaco.Range(t.line, 1, t.line, 1),
          command: {
            id: RUN_TEST,
            title: t.group ? `▶ ${tr('editor:tests.runAll')}` : `▶ ${tr('editor:tests.run')}`,
            arguments: [owner.groupId, rel, t.run],
          },
        }))
        return { lenses, dispose: () => {} }
      },
    })
}

/**
 * Semantische Färbung (Felder, Parameter, Typen, Methoden …), wo der Server sie liefert (Java, TypeScript).
 * Monaco liest die Legende eines Providers einmal und merkt sie sich – deshalb erst anmelden, wenn der erste Server
 * der Sprache läuft und seine Legende bekannt ist (alle Server einer Sprache sind dieselben).
 */
function ensureSemanticProvider(cfg: ServerConfig, caps: Record<string, unknown>): void {
  const sem = caps.semanticTokensProvider as
    { legend: monaco.languages.SemanticTokensLegend; full?: unknown } | undefined
  // Zusatzserver (Spring, ESLint …) nie: Monaco nimmt je Sprache nur einen Provider, der Hauptserver färbt.
  if (!sem?.full || legends.has(cfg.id) || cfg.secondary) return
  legends.set(cfg.id, sem.legend)
  for (const language of cfg.monacoLangs)
    monaco.languages.registerDocumentSemanticTokensProvider(language, {
      getLegend: () => sem.legend,
      provideDocumentSemanticTokens: (model, _lastResultId, token) =>
        provide(cfg, model, 'semanticTokensProvider', async (s, uri) => {
          const r = await s.client.request<{ data: number[]; resultId?: string } | null>(
            'textDocument/semanticTokens/full',
            { textDocument: { uri } },
            token,
          )
          return r ? { data: Uint32Array.from(r.data), resultId: r.resultId } : null
        }),
      releaseDocumentSemanticTokens: () => {},
      onDidChange: semanticChanged.event,
    })
}

function registerProviders(language: string, cfg: ServerConfig): void {
  // Code Lenses der Hauptserver (Verwendungen, Implementierungen); Zusatzserver nicht (Spring würde Live-Daten zeigen).
  if (!cfg.secondary)
    monaco.languages.registerCodeLensProvider(language, {
      onDidChange: lensChanged.event,
      provideCodeLenses: async (model, token) => {
        const r = await provide(cfg, model, 'codeLensProvider', (s, uri) =>
          s.client.request<L.CodeLens[] | null>('textDocument/codeLens', { textDocument: { uri } }, token),
        )
        const lenses = (r ?? []).map((l, i) => ({
          id: `lsp-${i}`,
          range: L.toRange(l.range),
          command: l.command ? lensCommand(l.command) : undefined,
          lsp: l,
        }))
        return { lenses, dispose: () => {} }
      },
      resolveCodeLens: async (model, lens, token) => {
        const raw = (lens as typeof lens & { lsp?: L.CodeLens }).lsp
        if (!raw || raw.command) return lens
        const r = await provide(cfg, model, 'codeLensProvider', (s) =>
          (s.caps.codeLensProvider as { resolveProvider?: boolean } | undefined)?.resolveProvider
            ? s.client.request<L.CodeLens | null>('codeLens/resolve', raw, token)
            : Promise.resolve(null),
        )
        if (r?.command) lens.command = lensCommand(r.command)
        return lens
      },
    })
  // Inlay Hints (Parameternamen bei Literalen u. a.), wo der Server sie liefert.
  monaco.languages.registerInlayHintsProvider(language, {
    onDidChangeInlayHints: inlayChanged.event,
    provideInlayHints: async (model, range, token) => {
      const hints = await provide(cfg, model, 'inlayHintProvider', async (s, uri) => {
        const r = await s.client.request<L.InlayHint[] | null>(
          'textDocument/inlayHint',
          { textDocument: { uri }, range: L.toLspRange(range) },
          token,
        )
        return (r ?? []).map(L.toInlayHint)
      })
      return { hints: hints ?? [], dispose: () => {} }
    },
  })

  const origin = new WeakMap<monaco.languages.CompletionItem, { item: L.CompletionItem; s: Session }>()
  const cmd = (c: monaco.languages.Command | undefined, s: Session): monaco.languages.Command | undefined =>
    c ? L.mapCommand(c, [s.groupId, s.cfg.id], EXEC) : undefined

  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: cfg.triggerCharacters,
    provideCompletionItems: (model, position, ctx, token) =>
      provide(cfg, model, 'completionProvider', async (s, uri) => {
        const res = await s.client.request<L.CompletionList | L.CompletionItem[] | null>(
          'textDocument/completion',
          {
            textDocument: { uri },
            position: pos(position),
            context: { triggerKind: ctx.triggerKind + 1, triggerCharacter: ctx.triggerCharacter },
          },
          token,
        )
        if (!res) return null
        const items = Array.isArray(res) ? res : L.withItemDefaults(res)
        const word = model.getWordUntilPosition(position)
        const fallback = new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          position.column,
        )
        const suggestions = items
          .map((it) => {
            const m = L.toCompletion(it, fallback)
            m.command = cmd(m.command, s)
            origin.set(m, { item: it, s })
            return m
          })
          // Monaco nimmt nur Bereiche in der Zeile des Cursors (Spring schreibt für bestehende YAML-Schlüssel
          // mehrzeilig um) – die übrigen fielen mit Warnung weg.
          .filter((m) => L.onCursorLine(m.range, position.lineNumber))
        return { suggestions, incomplete: !Array.isArray(res) && res.isIncomplete }
      }),
    resolveCompletionItem: async (item, token) => {
      const src = origin.get(item)
      if (
        !src ||
        !(src.s.caps.completionProvider as { resolveProvider?: boolean } | undefined)?.resolveProvider
      )
        return item
      try {
        const r = await src.s.client.request<L.CompletionItem>('completionItem/resolve', src.item, token)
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

  monaco.languages.registerHoverProvider(language, {
    provideHover: (model, position, token) =>
      provide(cfg, model, 'hoverProvider', async (s, uri) => {
        const r = await s.client.request<L.Hover | null>(
          'textDocument/hover',
          { textDocument: { uri }, position: pos(position) },
          token,
        )
        return r ? L.toHover(r) : null
      }),
  })

  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: cfg.signatureTriggers ?? ['(', ','],
    signatureHelpRetriggerCharacters: [')'],
    provideSignatureHelp: (model, position, token) =>
      provide(cfg, model, 'signatureHelpProvider', async (s, uri) => {
        const r = await s.client.request<L.SignatureHelp | null>(
          'textDocument/signatureHelp',
          { textDocument: { uri }, position: pos(position) },
          token,
        )
        return r?.signatures.length ? { value: L.toSignatureHelp(r), dispose: () => {} } : null
      }),
  })

  const locations =
    (method: string, cap: string, extra?: (ctx: never) => unknown) =>
    (model: monaco.editor.ITextModel, position: monaco.Position, a: unknown, b?: unknown) =>
      provide(cfg, model, cap, async (s, uri) => {
        const token = (b ?? a) as monaco.CancellationToken
        const params = {
          textDocument: { uri },
          position: pos(position),
          ...(extra && b ? (extra(a as never) as object) : {}),
        }
        return toLocations(s, await s.client.request(method, params, token))
      })

  monaco.languages.registerDefinitionProvider(language, {
    provideDefinition: locations('textDocument/definition', 'definitionProvider'),
  })
  monaco.languages.registerTypeDefinitionProvider(language, {
    provideTypeDefinition: locations('textDocument/typeDefinition', 'typeDefinitionProvider'),
  })
  monaco.languages.registerImplementationProvider(language, {
    provideImplementation: locations('textDocument/implementation', 'implementationProvider'),
  })
  monaco.languages.registerReferenceProvider(language, {
    provideReferences: locations(
      'textDocument/references',
      'referencesProvider',
      (ctx: monaco.languages.ReferenceContext) => ({
        context: { includeDeclaration: ctx.includeDeclaration },
      }),
    ),
  })

  monaco.languages.registerDocumentHighlightProvider(language, {
    provideDocumentHighlights: (model, position, token) =>
      provide(cfg, model, 'documentHighlightProvider', async (s, uri) => {
        const r = await s.client.request<{ range: L.Range; kind?: number }[] | null>(
          'textDocument/documentHighlight',
          { textDocument: { uri }, position: pos(position) },
          token,
        )
        return (r ?? []).map((h) => ({ range: L.toRange(h.range), kind: (h.kind ?? 1) - 1 }))
      }),
  })

  monaco.languages.registerDocumentSymbolProvider(language, {
    provideDocumentSymbols: (model, token) =>
      provide(cfg, model, 'documentSymbolProvider', async (s, uri) => {
        const r = await s.client.request<L.DocumentSymbol[] | null>(
          'textDocument/documentSymbol',
          { textDocument: { uri } },
          token,
        )
        return r ? r.filter((x) => 'range' in x).map(L.toSymbol) : null
      }),
  })

  monaco.languages.registerRenameProvider(language, {
    provideRenameEdits: async (model, position, newName, token) => {
      const owner = modelOwner(model)
      const s = owner ? sessions.get(key(owner.groupId, cfg.id)) : undefined
      if (!s || !(await s.ready) || !s.open.has(absPath(model)) || !s.caps.renameProvider) return null
      const edit = await s.client.request<L.WorkspaceEdit | null>(
        'textDocument/rename',
        { textDocument: { uri: docUri(absPath(model)) }, position: pos(position), newName },
        token,
      )
      if (!edit) return null
      // Nur offene Dateien: Monaco ändert sie (ein ⌘Z je Datei). Sonst selbst, auch auf der Platte.
      if (!needsDisk(s.groupId, s.root, edit)) return L.toMonacoEdit(edit, model)
      await applyEdit(s, edit)
      return { edits: [] }
    },
    resolveRenameLocation: async (model, position, token) => {
      // Server ohne Umbenennen (ESLint, Tailwind): nicht zuständig – Monaco fragt den nächsten.
      const owner = modelOwner(model)
      if (!owner || !sessions.get(key(owner.groupId, cfg.id))?.caps.renameProvider) return null
      const word = model.getWordAtPosition(position)
      const fallback = word
        ? {
            range: new monaco.Range(
              position.lineNumber,
              word.startColumn,
              position.lineNumber,
              word.endColumn,
            ),
            text: word.word,
          }
        : null
      const r = await provide(cfg, model, 'renameProvider', (s, uri) =>
        (s.caps.renameProvider as { prepareProvider?: boolean } | undefined)?.prepareProvider
          ? s.client.request<L.Range | { range: L.Range; placeholder: string } | null>(
              'textDocument/prepareRename',
              { textDocument: { uri }, position: pos(position) },
              token,
            )
          : Promise.resolve(null),
      )
      if (r && 'start' in r) return { range: L.toRange(r), text: model.getValueInRange(L.toRange(r)) }
      if (r && 'range' in r) return { range: L.toRange(r.range), text: r.placeholder }
      return (
        fallback ?? {
          range: new monaco.Range(1, 1, 1, 1),
          text: '',
          rejectReason: tr('editor:lsp.nothingToRename'),
        }
      )
    },
  })

  monaco.languages.registerCodeActionProvider(
    language,
    {
      provideCodeActions: async (model, range, ctx, token) => {
        const res = await provide(cfg, model, 'codeActionProvider', async (s, uri) => {
          const r = await s.client.request<(L.Command | L.CodeAction)[] | null>(
            'textDocument/codeAction',
            {
              textDocument: { uri },
              range: L.toLspRange(range),
              context: {
                // Originale Diagnosen zurückgeben: Server brauchen `code`/`data` für ihre Quick Fixes.
                diagnostics: ctx.markers
                  .map((m) =>
                    diagnostics.get(diagKey(s.cfg.id, absPath(model)))?.find((d) => L.sameDiagnostic(d, m)),
                  )
                  .filter((d): d is L.Diagnostic => !!d),
                only: ctx.only ? [ctx.only] : undefined,
                triggerKind: ctx.trigger,
              },
            },
            token,
          )
          return (r ?? []).map((a) =>
            L.toCodeAction(a, [s.groupId, s.cfg.id], EXEC, model, (e) => needsDisk(s.groupId, s.root, e)),
          )
        })
        return { actions: res ?? [], dispose: () => {} }
      },
    },
    { providedCodeActionKinds: ['quickfix', 'refactor', 'source', 'source.organizeImports'] },
  )
}

/** „3 references | 1 implementation“ (jdtls, TypeScript) in der Sprache der Oberfläche. */
function lensTitle(title: string): string {
  return title
    .split(' | ')
    .map((part) => {
      const m = /^(\d+) (references?|implementations?)$/.exec(part.trim())
      if (!m) return part
      return tr(m[2].startsWith('ref') ? 'editor:lens.usages' : 'editor:lens.implementations', {
        count: Number(m[1]),
      })
    })
    .join(' · ')
}

/** Befehl einer Code Lens: „Verwendungen“ öffnen die Referenzsuche, unbekannte Befehle zeigen nur den Text. */
function lensCommand(c: L.Command): monaco.languages.Command {
  const [uri, at] = (c.arguments ?? []) as [unknown, unknown]
  c = { ...c, title: lensTitle(c.title) }
  if (
    /show\.?references|show\.?implementations|showReferences/i.test(c.command) &&
    typeof uri === 'string' &&
    at
  )
    return { id: SHOW_REFS, title: c.title, arguments: [uri, at] }
  return { id: '', title: c.title }
}

// ---------- Symbolsuche im Projekt (⌘O) ----------

export interface SymbolHit {
  name: string
  kind: number
  container: string
  /** Pfad relativ zum Projekt. */
  path: string
  line: number
  col: number
  lang: LspLang
}

/** `workspace/symbol` bei allen laufenden Servern der Gruppe; Treffer außerhalb des Projekts fallen weg. */
export async function searchSymbols(groupId: string, query: string): Promise<SymbolHit[]> {
  const out: SymbolHit[] = []
  await Promise.all(
    [...sessions.values()]
      .filter((s) => s.groupId === groupId && s.caps.workspaceSymbolProvider)
      .map(async (s) => {
        if (!(await s.ready)) return
        try {
          const r = await s.client.request<L.WorkspaceSymbol[] | null>('workspace/symbol', { query })
          for (const sym of r ?? []) {
            const path = relOfUri(s.root, sym.location.uri)
            if (!path) continue
            const start = sym.location.range?.start
            out.push({
              name: sym.name,
              kind: sym.kind,
              container: sym.containerName ?? '',
              path,
              line: (start?.line ?? 0) + 1,
              col: (start?.character ?? 0) + 1,
              lang: s.cfg.id,
            })
          }
        } catch {
          // Server antwortet nicht – andere Treffer trotzdem zeigen
        }
      }),
  )
  return out
}

export const openSymbol = (groupId: string, hit: SymbolHit): void =>
  revealLine(groupId, hit.path, hit.line, '', hit.col)

let semanticTimer = 0
/** Monaco neu nach semantischen Tokens und Inlay Hints fragen lassen (gebündelt, z. B. beim Öffnen vieler Dateien). */
function refreshSemantic(): void {
  window.clearTimeout(semanticTimer)
  semanticTimer = window.setTimeout(() => {
    semanticChanged.fire()
    inlayChanged.fire()
  }, 300)
}

// ---------- Aufruf- und Typhierarchie ----------

/** Eintrag einer Hierarchie (LSP `CallHierarchyItem` bzw. `TypeHierarchyItem`, gleich aufgebaut). */
export interface HierarchyItem {
  name: string
  kind: number
  detail?: string
  uri: string
  range: L.Range
  selectionRange: L.Range
  data?: unknown
}

export type HierarchyKind = 'call' | 'type'
/** Aufrufe: wer ruft (`in`) bzw. was wird gerufen (`out`); Typen: Obertypen (`in`) bzw. Untertypen (`out`). */
export type HierarchyDir = 'in' | 'out'

export interface HierarchyRoot {
  groupId: string
  root: string
  lang: LspLang
  kind: HierarchyKind
  items: HierarchyItem[]
}

/** Hierarchie an der Cursorposition vorbereiten – beim ersten Server der Sprache, der sie kann. */
export async function prepareHierarchy(
  model: monaco.editor.ITextModel,
  position: monaco.IPosition,
  kind: HierarchyKind,
): Promise<HierarchyRoot | null> {
  const owner = modelOwner(model)
  if (!owner) return null
  const cap = kind === 'call' ? 'callHierarchyProvider' : 'typeHierarchyProvider'
  for (const cfg of serversForLanguage(model.getLanguageId())) {
    const items = await provide(cfg, model, cap, (s, uri) =>
      s.client.request<HierarchyItem[] | null>(
        kind === 'call' ? 'textDocument/prepareCallHierarchy' : 'textDocument/prepareTypeHierarchy',
        { textDocument: { uri }, position: pos(position) },
      ),
    )
    if (items?.length) return { groupId: owner.groupId, root: owner.root, lang: cfg.id, kind, items }
  }
  return null
}

/** Nächste Ebene: Aufrufer/Aufgerufene (mit den Stellen der Aufrufe) bzw. Ober-/Untertypen. */
export async function hierarchyChildren(
  h: Pick<HierarchyRoot, 'groupId' | 'lang' | 'kind'>,
  dir: HierarchyDir,
  item: HierarchyItem,
): Promise<{ item: HierarchyItem; ranges: L.Range[] }[]> {
  const s = sessions.get(key(h.groupId, h.lang))
  if (!s || !(await s.ready)) return []
  try {
    if (h.kind === 'type') {
      const r = await s.client.request<HierarchyItem[] | null>(
        dir === 'in' ? 'typeHierarchy/supertypes' : 'typeHierarchy/subtypes',
        { item },
      )
      return (r ?? []).map((i) => ({ item: i, ranges: [] }))
    }
    if (dir === 'in') {
      const r = await s.client.request<{ from: HierarchyItem; fromRanges: L.Range[] }[] | null>(
        'callHierarchy/incomingCalls',
        { item },
      )
      return (r ?? []).map((c) => ({ item: c.from, ranges: c.fromRanges }))
    }
    const r = await s.client.request<{ to: HierarchyItem; fromRanges: L.Range[] }[] | null>(
      'callHierarchy/outgoingCalls',
      { item },
    )
    return (r ?? []).map((c) => ({ item: c.to, ranges: c.fromRanges }))
  } catch {
    return []
  }
}

/** Pfad relativ zum Projekt, wenn der Eintrag im Projekt liegt (Bibliotheken: null). */
export function projectPath(root: string, uri: string): string | null {
  return relOfUri(root, uri)
}

// ---------- Debugger (java-debug in jdtls) ----------

/** Befehl an jdtls (`workspace/executeCommand`), sobald er läuft; sonst Fehler. */
export async function javaCommand<T>(groupId: string, command: string, args: unknown[]): Promise<T> {
  const j = sessions.get(key(groupId, 'java'))
  if (!j || !(await j.ready)) throw new Error('jdtls läuft nicht')
  return j.client.request<T>('workspace/executeCommand', { command, arguments: args })
}

export interface MainMethod {
  mainClass: string
  projectName: string
  /** Zeile (ab 1) der main-Methode. */
  line: number
}

/** `main`-Methoden einer Java-Datei (für „▶ Ausführen | Debuggen“). */
export async function mainMethods(model: monaco.editor.ITextModel): Promise<MainMethod[]> {
  const owner = modelOwner(model)
  if (!owner || model.getLanguageId() !== 'java') return []
  const s = sessions.get(key(owner.groupId, 'java'))
  if (!s || !(await s.ready) || statuses.get(key(owner.groupId, 'java'))?.state !== 'ready') return []
  try {
    const r = await s.client.request<{ mainClass: string; projectName: string; range?: L.Range }[] | null>(
      'workspace/executeCommand',
      {
        command: 'vscode.java.resolveMainMethod',
        arguments: [docUri(absPath(model))],
      },
    )
    return (r ?? []).map((m) => ({
      mainClass: m.mainClass,
      projectName: m.projectName,
      line: (m.range?.start.line ?? 0) + 1,
    }))
  } catch {
    return []
  }
}
