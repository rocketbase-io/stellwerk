// Zustand der Editor-Sicht je Gruppe – außerhalb von React (wie die xterm-Registry), damit offene Dateien,
// ungespeicherte Änderungen und Cursor beim Umschalten erhalten bleiben.
import { useSyncExternalStore } from 'react'
import type { FileReadResult, GitMark } from '@shared/types'
import { monaco } from './monaco'

export type SidePanel = 'files' | 'search' | 'scripts'

export interface OpenFile {
  path: string
  /** Vorschau-Tab (Einfachklick): wird durch die nächste Vorschau ersetzt. */
  preview: boolean
  /** Diff gegen HEAD statt normalem Editor. */
  diff: boolean
}

export interface GroupEditor {
  groupId: string
  root: string
  files: string[]
  filesLoaded: boolean
  marks: Record<string, GitMark>
  open: OpenFile[]
  active: string | null
  /** Zuletzt geöffnet, neueste zuerst (für ⌘P). */
  recent: string[]
  expanded: string[]
  panel: SidePanel
  /** Gerade von außen geänderte Dateien → Zeitpunkt (leuchten kurz im Baum auf, verschwinden von selbst). */
  flash: Record<string, number>
  /** Pfade mit ungespeicherten Änderungen. */
  dirty: string[]
  /** Auf der Platte geändert, während hier ungespeichert. */
  diskChanged: string[]
  /** Auf der Platte gelöscht. */
  deleted: string[]
  /** Zeitpunkt des letzten Speicherns je Datei (unterdrückt das Aufleuchten durch das eigene Speichern). */
  savedAt: Record<string, number>
  /** Eben gespeichert (kurzes „gespeichert“ im Tab, verschwindet von selbst). */
  justSaved: string[]
  /** Nicht als Text darstellbar. */
  unreadable: Record<string, 'binary' | 'too-large'>
  /** Ein Fokus-/Sprung-Wunsch an den Editor (Zeile aus der Suche). */
  reveal: { path: string; line: number; match: string; at: number } | null
  /** Aufklappen + Hinscrollen im Baum. */
  revealInTree: { path: string; at: number } | null
  /** Zählt geladene Modelle hoch (Modelle selbst liegen außerhalb des Zustands). */
  modelsVersion: number
}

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

function blank(groupId: string, root: string): GroupEditor {
  let saved: { expanded?: string[]; recent?: string[]; open?: string[]; active?: string | null }
  try {
    saved = JSON.parse(localStorage.getItem(`stellwerk.editor.${groupId}`) ?? '{}')
  } catch {
    saved = {}
  }
  return {
    groupId,
    root,
    files: [],
    filesLoaded: false,
    marks: {},
    open: (saved.open ?? []).map((path) => ({ path, preview: false, diff: false })),
    active: saved.active ?? null,
    recent: saved.recent ?? [],
    expanded: saved.expanded ?? [],
    panel: (localStorage.getItem(PANEL_KEY) as SidePanel | null) ?? 'files',
    flash: {},
    dirty: [],
    diskChanged: [],
    deleted: [],
    savedAt: {},
    justSaved: [],
    unreadable: {},
    reveal: null,
    revealInTree: null,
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
  groups.set(groupId, next)
  persist(next)
  emit()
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

export function closeGroup(groupId: string): void {
  const g = groups.get(groupId)
  if (!g) return
  window.stellwerk.filesUnwatch(groupId)
  for (const f of g.open) disposeModel(groupId, f.path)
  groups.delete(groupId)
  emit()
}

async function reloadFiles(groupId: string): Promise<void> {
  try {
    const files = await window.stellwerk.filesList(groupId)
    update(groupId, () => ({ files, filesLoaded: true }))
  } catch {
    update(groupId, () => ({ filesLoaded: true }))
  }
}

async function reloadGit(groupId: string): Promise<void> {
  try {
    const marks = await window.stellwerk.gitStatus(groupId)
    update(groupId, () => ({ marks }))
  } catch {
    // Gruppe weg oder kein git
  }
}

function debounce(timers: Map<string, number>, groupId: string, ms: number, fn: () => void): void {
  const t = timers.get(groupId)
  if (t) window.clearTimeout(t)
  timers.set(
    groupId,
    window.setTimeout(() => {
      timers.delete(groupId)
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
  if (e.paths.length) {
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
    for (const p of e.paths) if (g.open.some((f) => f.path === p)) void syncFromDisk(e.groupId, p)
  }
})

// ---------- Modelle ----------

interface ModelEntry {
  model: monaco.editor.ITextModel
  savedVersion: number
  /** Inhalt laut Platte beim letzten Laden/Speichern. */
  diskContent: string
  viewState: monaco.editor.ICodeEditorViewState | null
  sub: monaco.IDisposable
}

const models = new Map<string, ModelEntry>()
const loading = new Map<string, Promise<void>>()
const key = (groupId: string, path: string): string => `${groupId}\0${path}`

export function modelUri(root: string, path: string): monaco.Uri {
  return monaco.Uri.file(`${root}/${path}`)
}

export function getModel(groupId: string, path: string): ModelEntry | undefined {
  return models.get(key(groupId, path))
}

function setDirty(groupId: string, path: string, dirty: boolean): void {
  const g = groups.get(groupId)
  if (!g || g.dirty.includes(path) === dirty) return
  // Bearbeiten macht aus einer Vorschau einen festen Tab.
  update(groupId, (x) => ({
    dirty: dirty ? [...x.dirty, path] : x.dirty.filter((p) => p !== path),
    open: dirty ? x.open.map((f) => (f.path === path ? { ...f, preview: false } : f)) : x.open,
  }))
  reportUnsaved()
}

function reportUnsaved(): void {
  let n = 0
  for (const g of groups.values()) n += g.dirty.length
  window.stellwerk.setUnsaved(n)
}

function applyRead(groupId: string, path: string, r: FileReadResult): string | null {
  if (r.kind === 'text') return r.content
  if (r.kind === 'binary' || r.kind === 'too-large') {
    const kind = r.kind
    update(groupId, (g) => ({ unreadable: { ...g.unreadable, [path]: kind } }))
  } else {
    update(groupId, (g) => ({ deleted: g.deleted.includes(path) ? g.deleted : [...g.deleted, path] }))
  }
  return null
}

export function loadModel(groupId: string, path: string): Promise<void> {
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
    const content = applyRead(groupId, path, r)
    if (content === null || models.has(k)) return
    const uri = modelUri(g.root, path)
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, undefined, uri)
    const entry: ModelEntry = {
      model,
      savedVersion: model.getAlternativeVersionId(),
      diskContent: content,
      viewState: null,
      sub: model.onDidChangeContent(() => {
        setDirty(groupId, path, model.getAlternativeVersionId() !== entry.savedVersion)
      }),
    }
    models.set(k, entry)
    update(groupId, (x) => ({ modelsVersion: x.modelsVersion + 1 }))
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
  setDirty(groupId, path, false)
}

/** Ersetzt den Inhalt so, dass Undo und Cursor möglichst erhalten bleiben. */
function replaceContent(e: ModelEntry, content: string): void {
  e.model.pushEditOperations([], [{ range: e.model.getFullModelRange(), text: content }], () => null)
  e.model.pushStackElement()
}

async function syncFromDisk(groupId: string, path: string): Promise<void> {
  const e = getModel(groupId, path)
  let r: FileReadResult
  try {
    r = await window.stellwerk.filesRead(groupId, path)
  } catch {
    return
  }
  if (!e) {
    // Noch nicht geladen (z. B. war gelöscht oder binär) → neu versuchen.
    update(groupId, (g) => ({
      deleted: g.deleted.filter((p) => p !== path),
      unreadable: Object.fromEntries(Object.entries(g.unreadable).filter(([p]) => p !== path)),
    }))
    void loadModel(groupId, path)
    return
  }
  if (r.kind !== 'text') {
    if (r.kind === 'missing')
      update(groupId, (g) => ({ deleted: g.deleted.includes(path) ? g.deleted : [...g.deleted, path] }))
    return
  }
  update(groupId, (g) => ({ deleted: g.deleted.filter((p) => p !== path) }))
  if (r.content === e.diskContent) return
  e.diskContent = r.content
  if (r.content === e.model.getValue()) {
    e.savedVersion = e.model.getAlternativeVersionId()
    setDirty(groupId, path, false)
    return
  }
  const dirty = e.model.getAlternativeVersionId() !== e.savedVersion
  if (dirty) {
    update(groupId, (g) => ({
      diskChanged: g.diskChanged.includes(path) ? g.diskChanged : [...g.diskChanged, path],
    }))
    return
  }
  replaceContent(e, r.content)
  e.savedVersion = e.model.getAlternativeVersionId()
  setDirty(groupId, path, false)
}

/** Banner „auf der Platte geändert“: Platteninhalt übernehmen. */
export function takeDiskVersion(groupId: string, path: string): void {
  const e = getModel(groupId, path)
  if (!e) return
  replaceContent(e, e.diskContent)
  e.savedVersion = e.model.getAlternativeVersionId()
  setDirty(groupId, path, false)
  update(groupId, (g) => ({ diskChanged: g.diskChanged.filter((p) => p !== path) }))
}

/** Banner: eigene Version behalten (wird beim nächsten Speichern geschrieben). */
export function keepMine(groupId: string, path: string): void {
  update(groupId, (g) => ({
    diskChanged: g.diskChanged.filter((p) => p !== path),
    deleted: g.deleted.filter((p) => p !== path),
  }))
}

export async function save(groupId: string, path: string): Promise<boolean> {
  const e = getModel(groupId, path)
  if (!e) return false
  const content = e.model.getValue()
  const versionAtSave = e.model.getAlternativeVersionId()
  update(groupId, (g) => ({ savedAt: { ...g.savedAt, [path]: Date.now() } }))
  try {
    await window.stellwerk.filesWrite(groupId, path, content)
  } catch (err) {
    console.error('[stellwerk] Speichern fehlgeschlagen', err)
    update(groupId, (g) => ({ savedAt: { ...g.savedAt, [path]: 0 } }))
    return false
  }
  e.diskContent = content
  e.savedVersion = versionAtSave
  setDirty(groupId, path, e.model.getAlternativeVersionId() !== versionAtSave)
  update(groupId, (g) => ({
    savedAt: { ...g.savedAt, [path]: Date.now() },
    justSaved: [...g.justSaved.filter((p) => p !== path), path],
    diskChanged: g.diskChanged.filter((p) => p !== path),
    deleted: g.deleted.filter((p) => p !== path),
  }))
  window.setTimeout(
    () => update(groupId, (g) => ({ justSaved: g.justSaved.filter((p) => p !== path) })),
    SAVED_MS,
  )
  return true
}

// ---------- Tabs ----------

/**
 * Datei öffnen. `pin` = fester Tab (Doppelklick, Bearbeiten); sonst Vorschau, die die bisherige Vorschau
 * ersetzt – außer diese hat ungespeicherte Änderungen.
 */
export function openFile(groupId: string, path: string, pin = false): void {
  const g = groups.get(groupId)
  if (!g) return
  void loadModel(groupId, path)
  const existing = g.open.find((f) => f.path === path)
  let open: OpenFile[]
  if (existing) {
    open = g.open.map((f) => (f.path === path && pin ? { ...f, preview: false } : f))
  } else {
    const preview = g.open.find((f) => f.preview && !g.dirty.includes(f.path))
    const entry: OpenFile = { path, preview: !pin, diff: false }
    if (preview) {
      open = g.open.map((f) => (f === preview ? entry : f))
      disposeModel(groupId, preview.path)
    } else {
      const at = g.active ? g.open.findIndex((f) => f.path === g.active) + 1 : g.open.length
      open = [...g.open.slice(0, at), entry, ...g.open.slice(at)]
    }
  }
  update(groupId, (x) => ({
    open,
    active: path,
    recent: [path, ...x.recent.filter((p) => p !== path)].slice(0, 30),
  }))
}

export function pinFile(groupId: string, path: string): void {
  update(groupId, (g) => ({ open: g.open.map((f) => (f.path === path ? { ...f, preview: false } : f)) }))
}

export function setActive(groupId: string, path: string): void {
  update(groupId, () => ({ active: path }))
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
    diskChanged: x.diskChanged.filter((p) => p !== path),
    deleted: x.deleted.filter((p) => p !== path),
    unreadable: Object.fromEntries(Object.entries(x.unreadable).filter(([p]) => p !== path)),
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

export function toggleDiff(groupId: string, path: string): void {
  update(groupId, (g) => ({ open: g.open.map((f) => (f.path === path ? { ...f, diff: !f.diff } : f)) }))
}

export function saveViewState(
  groupId: string,
  path: string,
  vs: monaco.editor.ICodeEditorViewState | null,
): void {
  const e = getModel(groupId, path)
  if (e) e.viewState = vs
}

// ---------- Baum / Panels ----------

export function toggleDir(groupId: string, dir: string): void {
  update(groupId, (g) => ({
    expanded: g.expanded.includes(dir) ? g.expanded.filter((d) => d !== dir) : [...g.expanded, dir],
  }))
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

/** Datei öffnen und zur Zeile springen; `match` (Suchtreffer) wird in der Zeile markiert. */
export function revealLine(groupId: string, path: string, line: number, match = ''): void {
  openFile(groupId, path)
  update(groupId, () => ({ reveal: { path, line, match, at: Date.now() } }))
}
