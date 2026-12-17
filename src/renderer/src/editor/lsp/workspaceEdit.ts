// Änderungen eines Language Servers über mehrere Dateien: Umbenennen, „In neue Datei verschieben“, angepasste Importe.
// Offene Dateien ändern sich im Modell (⌘Z geht) und werden gespeichert, wenn sie es vorher waren; geschlossene direkt
// auf der Platte, mit derselben Prüfung wie beim Speichern und einem Stand im lokalen Verlauf.
import { monaco } from '../monaco'
import { getModel, isDirty, moveOnDisk, save, trashPath } from '../state'
import * as L from './protocol'
import { applyTextEdits, editSteps, type EditStep } from './textEdits'

export interface EditOutcome {
  /** Geänderte Dateien (relativ). */
  files: string[]
  /** Nicht änderbar: inzwischen geändert, kein UTF-8, ungespeichert im Weg … */
  failed: string[]
  /** Der Server wollte Dateien außerhalb des Projekts ändern – dann passiert gar nichts. */
  outside: boolean
}

const pathOf = (uri: string): string => monaco.Uri.parse(uri).path
const urisOf = (s: EditStep): string[] => (s.kind === 'rename' ? [s.oldUri, s.newUri] : [s.uri])

/** true, wenn Monaco das nicht selbst kann: geschlossene Dateien oder Dateien anlegen/umbenennen/löschen. */
export function needsDisk(groupId: string, root: string, edit: L.WorkspaceEdit): boolean {
  return editSteps(edit).some(
    (s) => s.kind !== 'text' || !getModel(groupId, pathOf(s.uri).slice(root.length + 1)),
  )
}

let queue: Promise<unknown> = Promise.resolve()

/** Nacheinander, damit zwei Änderungen sich nicht überholen. */
export function applyWorkspaceEdit(
  groupId: string,
  root: string,
  edit: L.WorkspaceEdit,
): Promise<EditOutcome> {
  const r = queue.then(() => run(groupId, root, editSteps(edit)))
  queue = r.catch(() => undefined)
  return r
}

async function run(groupId: string, root: string, steps: EditStep[]): Promise<EditOutcome> {
  const out: EditOutcome = { files: [], failed: [], outside: false }
  const rel = (uri: string): string => pathOf(uri).slice(root.length + 1)
  if (steps.some((s) => urisOf(s).some((u) => !pathOf(u).startsWith(`${root}/`)))) {
    out.outside = true
    return out
  }
  // Erst prüfen, dann ändern: lieber gar nichts als die Hälfte. Dateien, die erst entstehen, fehlen hier noch.
  const fresh = new Set(
    steps.flatMap((s) => (s.kind === 'create' ? [s.uri] : s.kind === 'rename' ? [s.newUri] : [])),
  )
  for (const s of steps)
    if (s.kind === 'text' && !fresh.has(s.uri) && !(await writable(groupId, rel(s.uri))))
      out.failed.push(rel(s.uri))
  if (out.failed.length) return out

  const done = new Set<string>()
  for (const s of steps) {
    const path = rel(s.kind === 'rename' ? s.newUri : s.uri)
    let ok: boolean
    try {
      if (s.kind === 'text') ok = await changeText(groupId, path, s.edits)
      else if (s.kind === 'create')
        ok = await create(groupId, path, !!(s.options?.ignoreIfExists || s.options?.overwrite))
      else if (s.kind === 'rename') ok = await moveOnDisk(groupId, rel(s.oldUri), path)
      else ok = await trashPath(groupId, path)
    } catch {
      ok = false
    }
    if (!ok) {
      // Was folgt, baut oft darauf auf (Text in die neue Datei) – hier aufhören.
      out.failed.push(path)
      break
    }
    if (s.kind === 'rename') done.delete(rel(s.oldUri))
    done.add(path)
  }
  out.files = [...done]
  return out
}

async function writable(groupId: string, path: string): Promise<boolean> {
  if (getModel(groupId, path)) return true
  const r = await window.stellwerk.filesRead(groupId, path).catch(() => null)
  return r?.kind === 'text' && r.encoding === 'utf8'
}

async function create(groupId: string, path: string, mayExist: boolean): Promise<boolean> {
  try {
    await window.stellwerk.filesCreate(groupId, path, 'file')
    return true
  } catch {
    return mayExist
  }
}

async function changeText(groupId: string, path: string, edits: L.TextEdit[]): Promise<boolean> {
  const e = getModel(groupId, path)
  if (e) {
    const wasDirty = isDirty(e)
    e.model.pushStackElement()
    e.model.pushEditOperations(
      [],
      edits.map((x) => ({ range: L.toRange(x.range), text: x.newText })),
      () => null,
    )
    e.model.pushStackElement()
    return wasDirty || (await save(groupId, path, { auto: true })) === 'ok'
  }
  const file = await window.stellwerk.filesRead(groupId, path)
  if (file.kind !== 'text' || file.encoding !== 'utf8') return false
  const text = applyTextEdits(file.content, edits)
  if (text === file.content) return true
  return (await window.stellwerk.filesWrite(groupId, path, text, { expectedHash: file.hash, bom: file.bom }))
    .ok
}
