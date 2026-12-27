// Zustand der Editor-Sicht je Gruppe – außerhalb von React (wie die xterm-Registry), damit offene Dateien,
// ungespeicherte Änderungen und Cursor beim Umschalten erhalten bleiben.
import { useSyncExternalStore } from 'react'
import type { EditorConfig, FileImportMode, FileImportResult, FileReadResult, GitMark } from '@shared/types'
import { firstChangedLine, minimalEdit } from '@shared/textdiff'
import { monaco } from './monaco'
import { getSettings } from './settings'
import { t } from '@shared/i18n'
import { absIn } from './lsp/paths'

export type SidePanel = 'files' | 'search' | 'scripts'

/**
 * Diff-Ansicht eines Tabs: gegen den letzten Commit, gegen den Stand auf der Platte (Konflikt), gegen eine Revision
 * (`rev:<hash|branch>`, Verlauf und „Mit Branch vergleichen“) oder einen lokalen Stand (`local:<id>`).
 */
export type DiffKind = false | 'head' | 'disk' | `rev:${string}` | `local:${string}`

/** Woher die linke Seite eines Diffs kommt (Revision/lokaler Stand): Beschriftung, Pfad im Repo. */
export interface DiffSource {
  label: string
  /** Pfad der Datei in der Revision (relativ zum Repo) – nach Umbenennungen ein anderer. */
  repoPath?: string | null
}

/** Markdown und SVG: Text und Vorschau nebeneinander bzw. nur die Vorschau (ohne Angabe nur Text). */
export type FileView = 'split' | 'preview'

/** Hälfte der geteilten Ansicht. */
export type Pane = 'left' | 'right'

export interface OpenFile {
  path: string
  /** Vorschau-Tab (Einfachklick): wird durch die nächste Vorschau ersetzt. */
  preview: boolean
  diff: DiffKind
  diffSource?: DiffSource
  view?: FileView
}

export interface Reveal {
  path: string
  line: number
  col: number
  match: string
  at: number
  /** Editor fokussieren (nicht beim „Folgen“ – sonst verliert z. B. das Terminal-Panel den Fokus). */
  focus: boolean
  /** Sprung aus Zurück/Vorwärts – nicht erneut im Verlauf merken. */
  nav: boolean
}

export interface GroupEditor {
  groupId: string
  root: string
  files: string[]
  /** Von git ignorierte Dateien und Ordner (Ordner mit `/` am Ende), ausgegraut im Baum. */
  ignored: string[]
  filesLoaded: boolean
  marks: Record<string, GitMark>
  /** Zählt bei jeder Git-Änderung hoch (Diff/Ränder laden HEAD neu). */
  gitVersion: number
  open: OpenFile[]
  /** Datei in der linken (meist einzigen) Hälfte. */
  active: string | null
  /** Datei in der rechten Hälfte; null = nicht geteilt. Beide Hälften teilen sich die Reiter in `open`. */
  right: string | null
  /** Hälfte mit dem Fokus: dorthin öffnen Baum, Suche und Reiter; sie meinen auch Speichern, Statuszeile usw. */
  focus: Pane
  /** Zuletzt geöffnet, neueste zuerst (für ⌘P). */
  recent: string[]
  expanded: string[]
  panel: SidePanel
  /** Gerade von außen geänderte Dateien → Zeitpunkt (leuchten kurz im Baum auf, verschwinden von selbst). */
  flash: Record<string, number>
  /** Pfade mit ungespeicherten Änderungen. */
  dirty: string[]
  /** Auf der Platte geändert, während hier ungespeichert – Speichern wartet auf eine Entscheidung. */
  diskChanged: string[]
  /** Auf der Platte gelöscht. */
  deleted: string[]
  /** Nur lesend geöffnet (kein UTF-8). */
  readOnly: string[]
  /** Letzter Speicherfehler je Datei. */
  saveError: Record<string, string>
  /** Zeitpunkt des letzten Speicherns je Datei (unterdrückt das Aufleuchten durch das eigene Speichern). */
  savedAt: Record<string, number>
  /** Eben gespeichert (kurzes „gespeichert“ im Tab, verschwindet von selbst). */
  justSaved: string[]
  /** Nicht als Text darstellbar. */
  unreadable: Record<string, 'binary' | 'too-large'>
  /** Ein Fokus-/Sprung-Wunsch an den Editor. */
  reveal: Reveal | null
  /** Aufklappen + Hinscrollen im Baum. */
  revealInTree: { path: string; at: number } | null
  /** „Folgen“: von außen geänderte Dateien öffnen und zur Änderung springen. */
  follow: boolean
  /** Kurzer Hinweis unten im Editor (verschwindet von selbst). */
  notice: { text: string; at: number; error: boolean } | null
  /** Zählt geladene Modelle hoch (Modelle selbst liegen außerhalb des Zustands). */
  modelsVersion: number
}

/** Datei in der Hälfte mit dem Fokus. */
export const currentPath = (g: GroupEditor): string | null =>
  g.focus === 'right' && g.right ? g.right : g.active

const groups = new Map<string, GroupEditor>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

const PANEL_KEY = 'stellwerk.editor.panel'
export const FLASH_MS = 2600
const SAVED_MS = 1400
const NOTICE_MS = 4000

function blank(groupId: string, root: string): GroupEditor {
  let saved: {
    expanded?: string[]
    recent?: string[]
    open?: string[]
    active?: string | null
    right?: string | null
    follow?: boolean
  }
  try {
    saved = JSON.parse(localStorage.getItem(`stellwerk.editor.${groupId}`) ?? '{}')
  } catch {
    saved = {}
  }
  return {
    groupId,
    root,
    files: [],
    ignored: [],
    filesLoaded: false,
    marks: {},
    gitVersion: 0,
    open: (saved.open ?? []).map((path) => ({ path, preview: false, diff: false })),
    active: saved.active ?? null,
    right: saved.right && saved.open?.includes(saved.right) ? saved.right : null,
    focus: 'left',
    recent: saved.recent ?? [],
    expanded: saved.expanded ?? [],
    panel: (localStorage.getItem(PANEL_KEY) as SidePanel | null) ?? 'files',
    flash: {},
    dirty: [],
    diskChanged: [],
    deleted: [],
    readOnly: [],
    saveError: {},
    savedAt: {},
    justSaved: [],
    unreadable: {},
    reveal: null,
    revealInTree: null,
    follow: saved.follow ?? false,
    notice: null,
    modelsVersion: 0,
  }
}

function persist(g: GroupEditor): void {
  localStorage.setItem(
    `stellwerk.editor.${g.groupId}`,
    JSON.stringify({
      expanded: g.expanded,
      recent: g.recent.slice(0, 30),
      open: g.open.filter((f) => !f.preview).map((f) => f.path),
      active: g.active,
      right: g.right,
      follow: g.follow,
    }),
  )
}

export function getGroup(groupId: string): GroupEditor | undefined {
  return groups.get(groupId)
}

function update(groupId: string, fn: (g: GroupEditor) => Partial<GroupEditor>): void {
  const g = groups.get(groupId)
  if (!g) return
  const next = { ...g, ...fn(g) }
  // Rechts liegt immer eine offene Datei; ist sie zu, gibt es keine rechte Hälfte mehr.
  if (next.right && !next.open.some((f) => f.path === next.right)) next.right = null
  if (!next.right) next.focus = 'left'
  groups.set(groupId, next)
  persist(next)
  emit()
}

const without = <T>(list: T[], x: T): T[] => list.filter((y) => y !== x)
const withItem = <T>(list: T[], x: T): T[] => (list.includes(x) ? list : [...list, x])
const omit = <V>(rec: Record<string, V>, k: string): Record<string, V> => {
  if (!(k in rec)) return rec
  const next = { ...rec }
  delete next[k]
  return next
}

/** Hook: Zustand einer Gruppe (re-rendert bei jeder Änderung dieser Gruppe). */
export function useGroupEditor(groupId: string): GroupEditor | undefined {
  return useSyncExternalStore(subscribe, () => groups.get(groupId))
}

/** Hook: Gesamtzahl ungespeicherter Dateien einer Gruppe (oder aller). */
export function useDirtyCount(groupId: string | null): number {
  return useSyncExternalStore(subscribe, () => {
    if (groupId) return groups.get(groupId)?.dirty.length ?? 0
    let n = 0
    for (const g of groups.values()) n += g.dirty.length
    return n
  })
}

export const storeVersion = (): number => version

/** Kurzer Hinweis im Editor (z. B. Formatierfehler). */
export function notify(groupId: string, text: string, error = false): void {
  const at = Date.now()
  update(groupId, () => ({ notice: { text, at, error } }))
  window.setTimeout(() => update(groupId, (g) => (g.notice?.at === at ? { notice: null } : {})), NOTICE_MS)
}

// ---------- Laden ----------

const gitTimers = new Map<string, number>()
const listTimers = new Map<string, number>()

/** Gruppe öffnen (erstes Mal: Dateien/Git laden, Ordner beobachten). Mehrfachaufruf ist harmlos. */
export function ensureGroup(groupId: string, root: string): void {
  const g = groups.get(groupId)
  if (g && g.root === root) return
  if (g) closeGroup(groupId)
  groups.set(groupId, blank(groupId, root))
  emit()
  window.stellwerk.filesWatch(groupId)
  void reloadFiles(groupId)
  void reloadGit(groupId)
  const restored = groups.get(groupId)!
  for (const f of restored.open) void loadModel(groupId, f.path)
}

/** Gruppe freigeben. Ungespeichertes geht verloren – Main fragt vorher (Gruppe auflösen/löschen/Ordner). */
export function closeGroup(groupId: string): void {
  const g = groups.get(groupId)
  if (!g) return
  window.stellwerk.filesUnwatch(groupId)
  for (const f of g.open) disposeModel(groupId, f.path)
  groups.delete(groupId)
  reportUnsaved()
  emit()
}

async function reloadFiles(groupId: string): Promise<void> {
  try {
    const { files, ignored } = await window.stellwerk.filesList(groupId)
    update(groupId, () => ({ files, ignored, filesLoaded: true }))
  } catch {
    update(groupId, () => ({ filesLoaded: true }))
  }
}

async function reloadGit(groupId: string): Promise<void> {
  try {
    const marks = await window.stellwerk.gitStatus(groupId)
    update(groupId, (g) => ({ marks, gitVersion: g.gitVersion + 1 }))
  } catch {
    // Gruppe weg oder kein git
  }
}

function debounce(timers: Map<string, number>, id: string, ms: number, fn: () => void): void {
  const t = timers.get(id)
  if (t) window.clearTimeout(t)
  timers.set(
    id,
    window.setTimeout(() => {
      timers.delete(id)
      fn()
    }, ms),
  )
}

/** Änderungen auf der Platte einarbeiten (vom Watcher im Main-Prozess). */
window.stellwerk.onFilesChanged((e) => {
  const g = groups.get(e.groupId)
  if (!g) return
  if (e.listChanged) debounce(listTimers, e.groupId, 250, () => void reloadFiles(e.groupId))
  if (e.gitChanged) debounce(gitTimers, e.groupId, 350, () => void reloadGit(e.groupId))
  if (!e.paths.length) return
  const now = Date.now()
  // Eigenes Speichern löst auch Ereignisse aus – nicht aufleuchten lassen.
  const lit = e.paths.filter((p) => now - (g.savedAt[p] ?? 0) > 1500)
  if (lit.length) {
    const flash = { ...g.flash }
    for (const p of lit) flash[p] = now
    update(e.groupId, () => ({ flash }))
    window.setTimeout(() => {
      update(e.groupId, (x) => ({
        flash: Object.fromEntries(Object.entries(x.flash).filter(([, t]) => t !== now)),
      }))
    }, FLASH_MS)
  }
  // Folgen: nur bei wenigen Dateien (ein git checkout o. ä. soll nicht durch alle Dateien springen).
  const follow = g.follow && lit.length > 0 && lit.length <= 3 ? lit[lit.length - 1] : null
  for (const p of e.paths) {
    if (g.open.some((f) => f.path === p)) void syncFromDisk(e.groupId, p, p === follow)
  }
  if (follow && !g.open.some((f) => f.path === follow)) void followNew(e.groupId, follow)
})

/** Folgen: eine von außen geänderte, noch nicht offene Datei öffnen und zur Änderung gegenüber HEAD springen. */
async function followNew(groupId: string, path: string): Promise<void> {
  const g = groups.get(groupId)
  if (!g || /(^|\/)\.git\//.test(path)) return
  await loadModel(groupId, path, true)
  const e = getModel(groupId, path)
  if (!e) return
  openFile(groupId, path)
  let line = 1
  try {
    const head = await window.stellwerk.gitHead(groupId, path)
    if (head !== null) line = firstChangedLine(head, e.model.getValue()) ?? 1
  } catch {
    // ohne git: Anfang
  }
  setReveal(groupId, { path, line, col: 1, match: '', focus: false, nav: false })
}

// ---------- Modelle ----------

interface ModelEntry {
  model: monaco.editor.ITextModel
  savedVersion: number
  /** Inhalt laut Platte beim letzten Laden/Speichern. */
  diskContent: string
  /** Hash davon (wie Main ihn berechnet) – Speichern prüft, ob die Platte noch so aussieht. */
  diskHash: string
  bom: boolean
  config: EditorConfig
  viewState: monaco.editor.ICodeEditorViewState | null
  /** Zählt Lesevorgänge – eine ältere Antwort darf eine neuere nicht überschreiben. */
  readSeq: number
  sub: monaco.IDisposable
}

const models = new Map<string, ModelEntry>()
const loading = new Map<string, Promise<void>>()
const key = (groupId: string, path: string): string => `${groupId}\0${path}`
const autoSaveTimers = new Map<string, number>()

export function modelUri(root: string, path: string): monaco.Uri {
  return monaco.Uri.file(absIn(root, path))
}

/**
 * Uri für ein neues Modell. Zeigen zwei Gruppen auf denselben Ordner, bekommt die zweite ein eigenes Schema –
 * der Pfad (samt Endung) bleibt, sonst erkennt z. B. der TS-Worker die Sprache nicht mehr.
 */
function freeUri(groupId: string, root: string, path: string): monaco.Uri {
  const uri = modelUri(root, path)
  if (!monaco.editor.getModel(uri)) return uri
  return uri.with({ scheme: `stellwerk-${groupId.replace(/[^a-z0-9]/gi, '').toLowerCase()}` })
}

export function getModel(groupId: string, path: string): ModelEntry | undefined {
  return models.get(key(groupId, path))
}

/** Gruppe, Projektordner und relativer Pfad eines Modells (für Language Server); null = kein Datei-Modell. */
export function modelOwner(
  model: monaco.editor.ITextModel,
): { groupId: string; root: string; path: string } | null {
  for (const [k, e] of models) {
    if (e.model !== model) continue
    const [groupId, path] = k.split('\0')
    const g = groups.get(groupId)
    return g ? { groupId, root: g.root, path } : null
  }
  return null
}

/** Alle Datei-Modelle einer Gruppe. */
export function groupModels(groupId: string): { path: string; model: monaco.editor.ITextModel }[] {
  const out: { path: string; model: monaco.editor.ITextModel }[] = []
  for (const [k, e] of models) {
    const [g, path] = k.split('\0')
    if (g === groupId) out.push({ path, model: e.model })
  }
  return out
}

export const isDirty = (e: ModelEntry): boolean => e.model.getAlternativeVersionId() !== e.savedVersion

function setDirty(groupId: string, path: string, dirty: boolean): void {
  const g = groups.get(groupId)
  if (!g || g.dirty.includes(path) === dirty) return
  // Bearbeiten macht aus einer Vorschau einen festen Tab.
  update(groupId, (x) => ({
    dirty: dirty ? [...x.dirty, path] : without(x.dirty, path),
    open: dirty ? x.open.map((f) => (f.path === path ? { ...f, preview: false } : f)) : x.open,
  }))
  reportUnsaved()
}

function reportUnsaved(): void {
  const counts: Record<string, number> = {}
  for (const g of groups.values()) if (g.dirty.length) counts[g.groupId] = g.dirty.length
  window.stellwerk.setUnsaved(counts)
}

function applyRead(groupId: string, path: string, r: FileReadResult): string | null {
  if (r.kind === 'text') return r.content
  if (r.kind === 'binary' || r.kind === 'too-large') {
    const kind = r.kind
    update(groupId, (g) => ({ unreadable: { ...g.unreadable, [path]: kind } }))
  } else {
    update(groupId, (g) => ({ deleted: withItem(g.deleted, path) }))
  }
  return null
}

/** `.editorconfig` auf das Modell anwenden (Einrückung; Zeilenende nur bei leeren Dateien). */
function applyConfig(e: ModelEntry): void {
  const c = e.config
  const s = getSettings()
  const opts: monaco.editor.ITextModelUpdateOptions = {}
  if (c.indentStyle) opts.insertSpaces = c.indentStyle === 'space'
  const size = c.indentSize ?? c.tabWidth
  if (size) {
    opts.tabSize = c.tabWidth ?? size
    opts.indentSize = size
  }
  if (!c.indentStyle && !size) {
    // Ohne .editorconfig: Einrückung aus der Datei erkennen, sonst die Einstellung.
    e.model.detectIndentation(s.insertSpaces, s.tabSize)
  } else e.model.updateOptions(opts)
  if (c.endOfLine && e.model.getValueLength() === 0)
    e.model.setEOL(
      c.endOfLine === 'crlf' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
    )
}

/**
 * Modell laden. `background`: auch für Dateien, die (noch) nicht als Tab offen sind (Folgen, Ersetzen);
 * sonst wird ein Ergebnis verworfen, wenn der Tab inzwischen geschlossen wurde.
 */
export function loadModel(groupId: string, path: string, background = false): Promise<void> {
  const k = key(groupId, path)
  if (models.has(k)) return Promise.resolve()
  const pending = loading.get(k)
  if (pending) return pending
  const p = (async () => {
    const g = groups.get(groupId)
    if (!g) return
    let r: FileReadResult
    try {
      r = await window.stellwerk.filesRead(groupId, path)
    } catch {
      r = { kind: 'missing' }
    }
    const now = groups.get(groupId)
    // Inzwischen geschlossen (Tab oder Gruppe): kein verwaistes Modell anlegen.
    if (!now || now.root !== g.root || (!background && !now.open.some((f) => f.path === path))) return
    const content = applyRead(groupId, path, r)
    if (content === null || r.kind !== 'text' || models.has(k)) return
    const model = monaco.editor.createModel(content, undefined, freeUri(groupId, g.root, path))
    const entry: ModelEntry = {
      model,
      savedVersion: model.getAlternativeVersionId(),
      diskContent: content,
      diskHash: r.hash,
      bom: r.bom,
      config: {},
      viewState: null,
      readSeq: 0,
      sub: model.onDidChangeContent(() => {
        const dirty = isDirty(entry)
        setDirty(groupId, path, dirty)
        if (dirty) scheduleAutoSave(groupId, path)
      }),
    }
    models.set(k, entry)
    update(groupId, (x) => ({
      modelsVersion: x.modelsVersion + 1,
      readOnly: r.encoding === 'latin1' ? withItem(x.readOnly, path) : without(x.readOnly, path),
    }))
    applyConfig(entry)
    void window.stellwerk
      .filesEditorConfig(groupId, path)
      .then((config) => {
        if (models.get(k) !== entry) return
        entry.config = config
        applyConfig(entry)
      })
      .catch(() => undefined)
  })().finally(() => loading.delete(k))
  loading.set(k, p)
  return p
}

function disposeModel(groupId: string, path: string): void {
  const k = key(groupId, path)
  const e = models.get(k)
  if (!e) return
  e.sub.dispose()
  e.model.dispose()
  models.delete(k)
  const t = autoSaveTimers.get(k)
  if (t) window.clearTimeout(t)
  autoSaveTimers.delete(k)
  setDirty(groupId, path, false)
}

/** Ersetzt nur den geänderten Bereich – Cursor, Scrollposition und Undo bleiben erhalten. */
function replaceContent(e: ModelEntry, content: string): void {
  const edit = minimalEdit(e.model.getValue(), content)
  if (!edit) return
  const from = e.model.getPositionAt(edit.start)
  const to = e.model.getPositionAt(edit.end)
  e.model.pushEditOperations(
    [],
    [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: edit.text }],
    () => null,
  )
  e.model.pushStackElement()
}

async function syncFromDisk(groupId: string, path: string, follow = false): Promise<void> {
  const e = getModel(groupId, path)
  const seq = e ? ++e.readSeq : 0
  let r: FileReadResult
  try {
    r = await window.stellwerk.filesRead(groupId, path)
  } catch {
    return
  }
  if (e && (seq !== e.readSeq || getModel(groupId, path) !== e)) return
  if (!e) {
    // Noch nicht geladen (z. B. war gelöscht oder binär) → neu versuchen.
    update(groupId, (g) => ({ deleted: without(g.deleted, path), unreadable: omit(g.unreadable, path) }))
    void loadModel(groupId, path)
    return
  }
  if (r.kind !== 'text') {
    if (r.kind === 'missing') update(groupId, (g) => ({ deleted: withItem(g.deleted, path) }))
    return
  }
  update(groupId, (g) => ({ deleted: without(g.deleted, path) }))
  if (r.hash === e.diskHash) return
  const before = e.model.getValue()
  e.diskContent = r.content
  e.diskHash = r.hash
  if (r.content === before) {
    e.savedVersion = e.model.getAlternativeVersionId()
    setDirty(groupId, path, false)
    return
  }
  if (isDirty(e)) {
    update(groupId, (g) => ({ diskChanged: withItem(g.diskChanged, path) }))
    return
  }
  // Lokaler Verlauf: Stand davor und den von außen (Claude) – so lässt sich jede Änderung zurückholen.
  void window.stellwerk
    .historyRecord(groupId, path, before, 'save')
    .then(() => window.stellwerk.historyRecord(groupId, path, r.content, 'external'))
    .catch(() => {})
  replaceContent(e, r.content)
  e.savedVersion = e.model.getAlternativeVersionId()
  setDirty(groupId, path, false)
  if (follow) {
    const g = groups.get(groupId)
    if (g && currentPath(g) !== path) openFile(groupId, path)
    const line = firstChangedLine(before, r.content) ?? 1
    setReveal(groupId, { path, line, col: 1, match: '', focus: false, nav: false })
  }
}

/** Banner „auf der Platte geändert“: Platteninhalt übernehmen (eigene Änderungen verwerfen). */
export function takeDiskVersion(groupId: string, path: string): void {
  const e = getModel(groupId, path)
  if (!e) return
  replaceContent(e, e.diskContent)
  e.savedVersion = e.model.getAlternativeVersionId()
  setDirty(groupId, path, false)
  update(groupId, (g) => ({
    diskChanged: without(g.diskChanged, path),
    saveError: omit(g.saveError, path),
    open: g.open.map((f) => (f.path === path && f.diff === 'disk' ? { ...f, diff: false } : f)),
  }))
}

/**
 * Banner: eigene Version behalten. Ab jetzt beruht sie auf dem aktuellen Plattenstand – das nächste
 * Speichern überschreibt ihn bewusst.
 */
export function keepMine(groupId: string, path: string): void {
  update(groupId, (g) => ({
    diskChanged: without(g.diskChanged, path),
    deleted: without(g.deleted, path),
    open: g.open.map((f) => (f.path === path && f.diff === 'disk' ? { ...f, diff: false } : f)),
  }))
}

/** Inhalt laut Platte (für den Vergleich „meins ↔ Platte“). */
export function diskContentOf(groupId: string, path: string): string | null {
  return getModel(groupId, path)?.diskContent ?? null
}

export type SaveResult = 'ok' | 'conflict' | 'error' | 'skipped'

/** Text der Datei durch `next` ersetzen, so dass es rückgängig gemacht werden kann. */
function editTo(e: ModelEntry, next: string): void {
  const edit = minimalEdit(e.model.getValue(), next)
  if (!edit) return
  const from = e.model.getPositionAt(edit.start)
  const to = e.model.getPositionAt(edit.end)
  e.model.pushEditOperations(
    [],
    [{ range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column), text: edit.text }],
    () => null,
  )
}

/** Vor dem Speichern: Formatierer des Projekts (Spotless, Biome, Prettier) und .editorconfig. */
async function prepareSave(groupId: string, path: string, e: ModelEntry, format: boolean): Promise<void> {
  const c = e.config
  if (format) {
    try {
      const formatted = await window.stellwerk.filesFormat(groupId, path, e.model.getValue())
      if (formatted !== null && getModel(groupId, path) === e) editTo(e, formatted)
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          : ''
      // Dateitypen, die der Formatierer nicht kennt, still überspringen.
      if (!/No parser could be inferred/i.test(msg)) notify(groupId, msg, true)
    }
  }
  if (c.trimTrailingWhitespace || c.insertFinalNewline) {
    const eol = e.model.getEOL()
    let text = e.model.getValue()
    if (c.trimTrailingWhitespace) text = text.replace(/[ \t]+(?=\r?\n|$)/g, '')
    if (c.insertFinalNewline && text.length && !text.endsWith(eol)) text += eol
    editTo(e, text)
  }
}

/** „Dokument formatieren“: Formatierer des Projekts. none = keiner (dann formatiert Monaco selbst, nur auf Befehl). */
export async function formatWithPrettier(groupId: string, path: string): Promise<'done' | 'none' | 'error'> {
  const e = getModel(groupId, path)
  if (!e) return 'none'
  try {
    const formatted = await window.stellwerk.filesFormat(groupId, path, e.model.getValue())
    if (formatted === null) return 'none'
    if (getModel(groupId, path) === e) {
      editTo(e, formatted)
      e.model.pushStackElement()
    }
    return 'done'
  } catch (err) {
    const msg = errText(err)
    if (/No parser could be inferred/i.test(msg)) return 'none'
    notify(groupId, msg, true)
    return 'error'
  }
}

/**
 * Speichern. Hat sich die Datei auf der Platte inzwischen geändert (z. B. durch Claude), wird nichts
 * geschrieben – der Banner bietet Vergleichen/Übernehmen/Überschreiben an. `force` = bewusst überschreiben.
 */
export async function save(
  groupId: string,
  path: string,
  opts: { force?: boolean; auto?: boolean } = {},
): Promise<SaveResult> {
  const e = getModel(groupId, path)
  const g = groups.get(groupId)
  if (!e || !g) return 'skipped'
  if (g.readOnly.includes(path)) {
    notify(groupId, t('editor:errors.readOnlySave'), true)
    return 'error'
  }
  if (g.diskChanged.includes(path) && !opts.force) {
    if (!opts.auto) notify(groupId, t('editor:errors.decideFirst'), true)
    return 'conflict'
  }
  const s = getSettings()
  if (!opts.auto) await prepareSave(groupId, path, e, s.formatOnSave)
  const content = e.model.getValue()
  const versionAtSave = e.model.getAlternativeVersionId()
  update(groupId, (x) => ({ savedAt: { ...x.savedAt, [path]: Date.now() } }))
  let result: Awaited<ReturnType<typeof window.stellwerk.filesWrite>>
  try {
    const gone = groups.get(groupId)?.deleted.includes(path)
    result = await window.stellwerk.filesWrite(groupId, path, content, {
      expectedHash: opts.force || gone ? null : e.diskHash,
      bom: e.bom,
    })
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : String(err)
    update(groupId, (x) => ({
      savedAt: { ...x.savedAt, [path]: 0 },
      saveError: { ...x.saveError, [path]: msg },
    }))
    return 'error'
  }
  if (!result.ok) {
    // Zwischen letztem Lesen und Speichern geändert: Plattenstand holen – mit eigenen Änderungen wartet der
    // Banner auf eine Entscheidung, ohne wird der neue Stand einfach übernommen.
    update(groupId, (x) => ({ savedAt: { ...x.savedAt, [path]: 0 } }))
    await syncFromDisk(groupId, path)
    return 'conflict'
  }
  e.diskContent = content
  e.diskHash = result.hash
  e.savedVersion = versionAtSave
  setDirty(groupId, path, e.model.getAlternativeVersionId() !== versionAtSave)
  update(groupId, (x) => ({
    savedAt: { ...x.savedAt, [path]: Date.now() },
    justSaved: [...without(x.justSaved, path), path],
    diskChanged: without(x.diskChanged, path),
    deleted: without(x.deleted, path),
    saveError: omit(x.saveError, path),
  }))
  window.setTimeout(() => update(groupId, (x) => ({ justSaved: without(x.justSaved, path) })), SAVED_MS)
  return 'ok'
}

/** Alle ungespeicherten Dateien einer Gruppe (oder aller Gruppen) speichern. true = alles gespeichert. */
export async function saveAll(groupId: string | null): Promise<boolean> {
  let ok = true
  for (const g of groupId ? [groups.get(groupId)].filter(Boolean) : [...groups.values()]) {
    for (const path of [...g!.dirty]) if ((await save(g!.groupId, path)) !== 'ok') ok = false
  }
  return ok
}

window.stellwerk.onSaveAll(({ id, groupId }) => {
  void saveAll(groupId).then((ok) => window.stellwerk.saveAllDone(id, ok))
})

function scheduleAutoSave(groupId: string, path: string): void {
  if (getSettings().autoSave !== 'delay') return
  debounce(autoSaveTimers, key(groupId, path), 1000, () => {
    const e = getModel(groupId, path)
    if (e && isDirty(e)) void save(groupId, path, { auto: true })
  })
}

// ---------- Tabs ----------

/**
 * Datei öffnen. `pin` = fester Tab (Doppelklick, Bearbeiten); sonst Vorschau, die die bisherige Vorschau
 * ersetzt – außer diese hat ungespeicherte Änderungen.
 */
export function openFile(groupId: string, path: string, pin = false): void {
  const g = groups.get(groupId)
  if (!g) return
  const existing = g.open.find((f) => f.path === path)
  let open: OpenFile[]
  let replaced: string | null = null
  if (existing) {
    open = g.open.map((f) => (f.path === path && pin ? { ...f, preview: false } : f))
  } else {
    const other = g.focus === 'right' ? g.active : g.right
    const preview = g.open.find((f) => f.preview && !g.dirty.includes(f.path) && f.path !== other)
    const entry: OpenFile = { path, preview: !pin, diff: false }
    if (preview) {
      open = g.open.map((f) => (f === preview ? entry : f))
      replaced = preview.path
    } else {
      const cur = currentPath(g)
      const at = cur ? g.open.findIndex((f) => f.path === cur) + 1 : g.open.length
      open = [...g.open.slice(0, at), entry, ...g.open.slice(at)]
    }
  }
  update(groupId, (x) => ({
    open,
    ...inFocus(x, path),
    recent: [path, ...x.recent.filter((p) => p !== path)].slice(0, 30),
  }))
  if (replaced) disposeModel(groupId, replaced)
  void loadModel(groupId, path)
}

export function pinFile(groupId: string, path: string): void {
  update(groupId, (g) => ({ open: g.open.map((f) => (f.path === path ? { ...f, preview: false } : f)) }))
}

export function setActive(groupId: string, path: string): void {
  update(groupId, (g) => inFocus(g, path))
}

const inFocus = (g: GroupEditor, path: string): Partial<GroupEditor> =>
  g.focus === 'right' && g.right ? { right: path } : { active: path }

// ---------- Geteilte Ansicht ----------

/** Datei rechts daneben zeigen (dauerhaft geöffnet) und dorthin wechseln. */
export function openRight(groupId: string, path: string): void {
  const g = groups.get(groupId)
  if (!g) return
  // Ohne Datei links gibt es noch nichts zu teilen.
  if (!g.active) return openFile(groupId, path, true)
  const known = g.open.some((f) => f.path === path)
  update(groupId, (x) => ({
    open: known
      ? x.open.map((f) => (f.path === path ? { ...f, preview: false } : f))
      : [...x.open, { path, preview: false, diff: false }],
    right: path,
    focus: 'right',
    recent: [path, ...x.recent.filter((p) => p !== path)].slice(0, 30),
  }))
  void loadModel(groupId, path)
}

/** Teilung aufheben; die Dateien bleiben als Reiter offen. */
export function closeRight(groupId: string): void {
  update(groupId, () => ({ right: null }))
}

export function focusPane(groupId: string, focus: Pane): void {
  const g = groups.get(groupId)
  if (g && g.focus !== focus && (focus === 'left' || g.right)) update(groupId, () => ({ focus }))
}

/** Vorschau einer Markdown- oder SVG-Datei umschalten. */
export function setFileView(groupId: string, path: string, view: FileView | undefined): void {
  update(groupId, (g) => ({ open: g.open.map((f) => (f.path === path ? { ...f, view } : f)) }))
}

/** Nächster/vorheriger Editor-Tab (⌃Tab, ⌘⇧[ ]). */
export function cycleActive(groupId: string, delta: number): void {
  const g = groups.get(groupId)
  if (!g || !g.open.length) return
  const i = g.open.findIndex((f) => f.path === currentPath(g))
  const next = g.open[(i + delta + g.open.length) % g.open.length]
  setActive(groupId, next.path)
}

/** Schließt ohne Rückfrage (die UI fragt vorher bei ungespeicherten Änderungen). */
export function closeFile(groupId: string, path: string): void {
  const g = groups.get(groupId)
  if (!g) return
  const idx = g.open.findIndex((f) => f.path === path)
  if (idx < 0) return
  const open = g.open.filter((f) => f.path !== path)
  const active = g.active === path ? (open[idx]?.path ?? open[idx - 1]?.path ?? null) : g.active
  disposeModel(groupId, path)
  update(groupId, (x) => ({
    open,
    active,
    diskChanged: without(x.diskChanged, path),
    deleted: without(x.deleted, path),
    readOnly: without(x.readOnly, path),
    saveError: omit(x.saveError, path),
    unreadable: omit(x.unreadable, path),
  }))
}

export function moveFile(groupId: string, path: string, toIndex: number): void {
  update(groupId, (g) => {
    const from = g.open.findIndex((f) => f.path === path)
    if (from < 0) return {}
    const open = [...g.open]
    const [f] = open.splice(from, 1)
    open.splice(Math.max(0, Math.min(toIndex, open.length)), 0, f)
    return { open }
  })
}

/** Diff-Ansicht umschalten (`kind` = gegen HEAD oder gegen die Platte). */
/** Datei (dauerhaft) öffnen und ihre Änderungen gegenüber dem letzten Commit zeigen. */
export function showDiff(groupId: string, path: string): void {
  openFile(groupId, path, true)
  update(groupId, (g) => ({ open: g.open.map((f) => (f.path === path ? { ...f, diff: 'head' } : f)) }))
}

/** Datei gegen eine Revision oder einen lokalen Stand vergleichen (Verlauf, Branch). */
export function showDiffAgainst(
  groupId: string,
  path: string,
  diff: `rev:${string}` | `local:${string}`,
  source: DiffSource,
): void {
  openFile(groupId, path, true)
  update(groupId, (g) => ({
    open: g.open.map((f) => (f.path === path ? { ...f, diff, diffSource: source } : f)),
  }))
}

export function toggleDiff(groupId: string, path: string, kind: Exclude<DiffKind, false> = 'head'): void {
  update(groupId, (g) => ({
    open: g.open.map((f) => (f.path === path ? { ...f, diff: f.diff === kind ? false : kind } : f)),
  }))
}

export function saveViewState(
  groupId: string,
  path: string,
  vs: monaco.editor.ICodeEditorViewState | null,
): void {
  const e = getModel(groupId, path)
  if (e) e.viewState = vs
}

export function setFollow(groupId: string, follow: boolean): void {
  update(groupId, () => ({ follow }))
}

export function dismissSaveError(groupId: string, path: string): void {
  update(groupId, (g) => ({ saveError: omit(g.saveError, path) }))
}

// ---------- Dateien anlegen, umbenennen, löschen ----------

const under = (p: string, prefix: string): boolean => p === prefix || p.startsWith(`${prefix}/`)
const moved = (p: string, from: string, to: string): string => (p === from ? to : to + p.slice(from.length))

const errText = (err: unknown): string =>
  err instanceof Error
    ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : String(err)

export async function createPath(groupId: string, rel: string, kind: 'file' | 'dir'): Promise<boolean> {
  try {
    await window.stellwerk.filesCreate(groupId, rel, kind)
  } catch (err) {
    notify(groupId, errText(err), true)
    return false
  }
  await reloadFiles(groupId)
  if (kind === 'file') openFile(groupId, rel, true)
  revealInTree(groupId, rel, kind === 'dir')
  return true
}

/** Dateien aus dem Finder nach `dir` kopieren; `ask` entscheidet, wenn es Namen dort schon gibt (null = abbrechen). */
export async function importFiles(
  groupId: string,
  dir: string,
  files: File[] | 'copied',
  ask: (names: string[]) => Promise<FileImportMode | null>,
): Promise<string[]> {
  let added: FileImportResult['added'] = []
  // 'copied' = im Dateimanager kopierte Dateien, die das Einfügen nicht mitbrachte (Linux).
  const run = (mode?: FileImportMode): Promise<FileImportResult> =>
    files === 'copied'
      ? window.stellwerk.filesImportCopied(groupId, dir, mode)
      : window.stellwerk.filesImport(groupId, dir, files, mode)
  try {
    let r = await run()
    if (r.exists.length) {
      const mode = await ask(r.exists)
      if (!mode) return []
      r = await run(mode)
    }
    added = r.added
    if (files === 'copied' && !added.length) return []
  } catch (err) {
    notify(groupId, errText(err), true)
  }
  await reloadFiles(groupId)
  const rel = (name: string): string => (dir ? `${dir}/${name}` : name)
  const last = added.at(-1)
  if (last) revealInTree(groupId, rel(last.name))
  return added.filter((a) => a.isDir).map((a) => rel(a.name))
}

/**
 * Fragt die Sprachserver vor dem Umbenennen nach Folgeänderungen (Importe) und meldet es ihnen danach. `lsp/session.ts`
 * trägt sich hier ein – es baut auf diesem Modul auf, nicht umgekehrt.
 */
export interface RenameHook {
  before(groupId: string, from: string, to: string): Promise<void>
  after(groupId: string, from: string, to: string): void
}
let renameHook: RenameHook | null = null
export const setRenameHook = (h: RenameHook): void => {
  renameHook = h
}

/** Umbenennen/Verschieben durch den Nutzer: Importe in anderen Dateien ziehen mit. */
export async function renamePath(groupId: string, from: string, to: string): Promise<boolean> {
  if (from === to) return true
  // Gibt es das Ziel schon, scheitert das Umbenennen – dann auch keine Importe ändern.
  const taken =
    from.toLowerCase() !== to.toLowerCase() && groups.get(groupId)?.files.some((f) => under(f, to))
  if (!taken) await renameHook?.before(groupId, from, to)
  if (!(await moveOnDisk(groupId, from, to))) return false
  renameHook?.after(groupId, from, to)
  revealInTree(groupId, to)
  return true
}

/** Nur umbenennen. Offene Dateien wandern mit – samt ungespeicherten Änderungen. */
export async function moveOnDisk(groupId: string, from: string, to: string): Promise<boolean> {
  try {
    await window.stellwerk.filesRename(groupId, from, to)
  } catch (err) {
    notify(groupId, errText(err), true)
    return false
  }
  const g = groups.get(groupId)
  if (!g) return false
  for (const f of g.open.filter((x) => under(x.path, from))) {
    const old = getModel(groupId, f.path)
    if (!old) continue
    const next = moved(f.path, from, to)
    const model = monaco.editor.createModel(old.model.getValue(), undefined, freeUri(groupId, g.root, next))
    const wasDirty = isDirty(old)
    const entry: ModelEntry = {
      ...old,
      model,
      savedVersion: wasDirty ? -1 : model.getAlternativeVersionId(),
      readSeq: 0,
      sub: model.onDidChangeContent(() => {
        const dirty = isDirty(entry)
        setDirty(groupId, next, dirty)
        if (dirty) scheduleAutoSave(groupId, next)
      }),
    }
    entry.viewState = old.viewState
    models.set(key(groupId, next), entry)
    old.sub.dispose()
    old.model.dispose()
    models.delete(key(groupId, f.path))
    applyConfig(entry)
  }
  const map = (p: string): string => (under(p, from) ? moved(p, from, to) : p)
  update(groupId, (x) => ({
    open: x.open.map((f) => ({ ...f, path: map(f.path) })),
    active: x.active ? map(x.active) : null,
    right: x.right ? map(x.right) : null,
    recent: x.recent.map(map),
    dirty: x.dirty.map(map),
    expanded: x.expanded.map(map),
    modelsVersion: x.modelsVersion + 1,
  }))
  reportUnsaved()
  await reloadFiles(groupId)
  return true
}

/** In den Papierkorb. Offene Dateien darunter werden geschlossen (Ungespeichertes fragt die UI vorher). */
export async function trashPath(groupId: string, rel: string): Promise<boolean> {
  try {
    await window.stellwerk.filesTrash(groupId, rel)
  } catch (err) {
    notify(groupId, errText(err), true)
    return false
  }
  const g = groups.get(groupId)
  for (const f of g?.open.filter((x) => under(x.path, rel)) ?? []) closeFile(groupId, f.path)
  await reloadFiles(groupId)
  return true
}

// ---------- Baum / Panels ----------

export function toggleDir(groupId: string, dir: string, open?: boolean): void {
  update(groupId, (g) => {
    const isOpen = g.expanded.includes(dir)
    const want = open ?? !isOpen
    if (want === isOpen) return {}
    return { expanded: want ? [...g.expanded, dir] : without(g.expanded, dir) }
  })
}

export function collapseAll(groupId: string): void {
  update(groupId, () => ({ expanded: [] }))
}

/** Datei oder Ordner im Baum zeigen: Eltern aufklappen, Dateien-Panel öffnen, hinscrollen. */
export function revealInTree(groupId: string, path: string, isDir = false): void {
  const parts = path.split('/')
  const dirs: string[] = []
  for (let i = 1; i < parts.length + (isDir ? 1 : 0); i++) dirs.push(parts.slice(0, i).join('/'))
  localStorage.setItem(PANEL_KEY, 'files')
  update(groupId, (g) => ({
    panel: 'files',
    expanded: [...new Set([...g.expanded, ...dirs])],
    revealInTree: { path, at: Date.now() },
  }))
}

export function setPanel(groupId: string, panel: SidePanel): void {
  localStorage.setItem(PANEL_KEY, panel)
  update(groupId, () => ({ panel }))
}

function setReveal(groupId: string, r: Omit<Reveal, 'at'>): void {
  update(groupId, () => ({ reveal: { ...r, at: Date.now() } }))
}

/** Datei öffnen und zur Zeile springen; `match` (Suchtreffer) wird in der Zeile markiert. */
export function revealLine(groupId: string, path: string, line: number, match = '', col = 0): void {
  openFile(groupId, path)
  setReveal(groupId, { path, line, col, match, focus: true, nav: false })
}

// ---------- Zurück / Vorwärts ----------

export interface NavLoc {
  path: string
  line: number
  col: number
}

const navBack = new Map<string, NavLoc[]>()
const navFwd = new Map<string, NavLoc[]>()
const NAV_MAX = 50

const sameLoc = (a: NavLoc | undefined, b: NavLoc): boolean =>
  !!a && a.path === b.path && Math.abs(a.line - b.line) < 3

/** Eine Stelle merken, von der weggesprungen wird (Dateiwechsel, Sprung > 10 Zeilen). */
export function recordNav(groupId: string, loc: NavLoc): void {
  const back = navBack.get(groupId) ?? []
  if (sameLoc(back[back.length - 1], loc)) return
  back.push(loc)
  if (back.length > NAV_MAX) back.shift()
  navBack.set(groupId, back)
  navFwd.set(groupId, [])
}

function jump(
  groupId: string,
  from: Map<string, NavLoc[]>,
  to: Map<string, NavLoc[]>,
  here: NavLoc | null,
): void {
  const g = groups.get(groupId)
  const stack = from.get(groupId) ?? []
  let loc = stack.pop()
  // Dateien, die nicht mehr existieren, überspringen.
  while (loc && g && !g.files.includes(loc.path) && !g.open.some((f) => f.path === loc!.path))
    loc = stack.pop()
  if (!loc) return
  if (here) to.set(groupId, [...(to.get(groupId) ?? []), here])
  openFile(groupId, loc.path)
  setReveal(groupId, { ...loc, match: '', focus: true, nav: true })
}

export const goBack = (groupId: string, here: NavLoc | null): void => jump(groupId, navBack, navFwd, here)
export const goForward = (groupId: string, here: NavLoc | null): void => jump(groupId, navFwd, navBack, here)

// Nur in der Entwicklung: Zugriff für Tests über die Dev-Hooks (`js:`-Befehle).
if (import.meta.env.DEV)
  (window as unknown as { __editor: unknown }).__editor = {
    getGroup,
    save,
    saveAll,
    openFile,
    closeFile,
    getModel,
    revealLine,
    openRight,
    renamePath,
    setFileView,
  }
