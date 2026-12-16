// Ersetzen im Projekt: offene Dateien im Modell (rückgängig machbar), geschlossene direkt auf der Platte –
// beides mit derselben Prüfung wie beim Speichern (nichts überschreiben, was sich inzwischen geändert hat).
import type { SearchOptions } from '@shared/types'
import { minimalEdit } from '@shared/textdiff'
import { monaco } from './monaco'
import { getModel, isDirty, save } from './state'
import { replaceAllIn, replaceMatcher } from './replaceText'

export interface ReplaceOutcome {
  files: number
  count: number
  /** Dateien, die sich inzwischen geändert haben oder nicht geschrieben werden konnten. */
  failed: string[]
}

export async function replaceInFiles(
  groupId: string,
  files: string[],
  o: SearchOptions,
  replacement: string,
): Promise<ReplaceOutcome> {
  const re = replaceMatcher(o)
  const out: ReplaceOutcome = { files: 0, count: 0, failed: [] }
  if (!re) return out
  for (const path of files) {
    const e = getModel(groupId, path)
    if (e) {
      const before = e.model.getValue()
      const r = replaceAllIn(before, re, replacement, o.regex)
      const edit = minimalEdit(before, r.text)
      if (!edit) continue
      const wasDirty = isDirty(e)
      const from = e.model.getPositionAt(edit.start)
      const to = e.model.getPositionAt(edit.end)
      e.model.pushEditOperations(
        [],
        [
          {
            range: new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column),
            text: edit.text,
          },
        ],
        () => null,
      )
      e.model.pushStackElement()
      out.files++
      out.count += r.count
      // War die Datei vorher gespeichert, gleich speichern – sonst bleibt sie (wie vorher) ungespeichert.
      if (!wasDirty && (await save(groupId, path, { auto: true })) !== 'ok') out.failed.push(path)
      continue
    }
    try {
      const file = await window.stellwerk.filesRead(groupId, path)
      if (file.kind !== 'text' || file.encoding !== 'utf8') continue
      const r = replaceAllIn(file.content, re, replacement, o.regex)
      if (!r.count || r.text === file.content) continue
      const w = await window.stellwerk.filesWrite(groupId, path, r.text, {
        expectedHash: file.hash,
        bom: file.bom,
      })
      if (!w.ok) out.failed.push(path)
      else {
        out.files++
        out.count += r.count
      }
    } catch {
      out.failed.push(path)
    }
  }
  return out
}
