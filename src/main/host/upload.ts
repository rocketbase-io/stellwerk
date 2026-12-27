import { open, lstat, readdir } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import type { FileImportMode, FileImportResult } from '@shared/types'
import { t } from '@shared/i18n'
import type { Remote } from './rpc'
import type { HostApi } from './services'

// Dateien von diesem Rechner in ein Projekt auf einem Host kopieren (Ziehen aus dem Finder, ⌘V auf den Baum).
// Die Bytes reisen in Stücken über die Leitung des Agents in einen Zwischenordner neben dem Ziel; erst wenn alles
// drüben liegt, bekommt es seinen Namen – bricht es ab, bleibt im Projekt alles beim Alten.

const CHUNK = 2 * 1024 * 1024
/** Mehr ist kein Ziehen aus dem Finder mehr: dafür gibt es scp und git. */
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
export const MAX_UPLOAD_FILES = 20_000

interface Item {
  /** Pfad unterhalb des Zwischenordners, mit `/`. */
  rel: string
  abs: string
  dir: boolean
  size: number
}

/** Dateien und Ordner unter `src`, Ordner vor ihrem Inhalt. Verknüpfungen bleiben hier: sie zeigten drüben ins Leere. */
async function walk(src: string, rel: string, out: Item[]): Promise<void> {
  const s = await lstat(src)
  if (s.isDirectory()) {
    out.push({ rel, abs: src, dir: true, size: 0 })
    for (const name of await readdir(src)) await walk(join(src, name), `${rel}/${name}`, out)
  } else if (s.isFile()) out.push({ rel, abs: src, dir: false, size: s.size })
  if (out.length > MAX_UPLOAD_FILES) throw new Error(t('app:hosts.uploadTooMany', { max: MAX_UPLOAD_FILES }))
}

export async function uploadEntries(
  api: Remote<HostApi>,
  root: string,
  dir: string,
  sources: string[],
  mode: FileImportMode | null,
): Promise<FileImportResult> {
  const list = [...new Set(sources)].filter((s) => isAbsolute(s) && basename(s))
  const items: Item[] = []
  const tops: { name: string; isDir: boolean }[] = []
  for (const src of list) {
    const s = await lstat(src).catch(() => null)
    if (!s) throw new Error(t('editor:errors.gone', { name: basename(src) }))
    if (!s.isDirectory() && !s.isFile()) continue
    tops.push({ name: basename(src), isDir: s.isDirectory() })
    await walk(src, basename(src), items)
  }
  const total = items.reduce((n, i) => n + i.size, 0)
  if (total > MAX_UPLOAD_BYTES)
    throw new Error(t('app:hosts.uploadTooLarge', { max: Math.round(MAX_UPLOAD_BYTES / (1024 * 1024)) }))
  if (!mode) {
    const exists = await api.files.uploadExisting(
      root,
      dir,
      tops.map((x) => x.name),
    )
    if (exists.length) return { added: [], exists }
  }
  const token = await api.files.uploadBegin(root, dir)
  try {
    for (const item of items) {
      if (item.dir) {
        await api.files.uploadPut(root, dir, token, item.rel, null)
        continue
      }
      const file = await open(item.abs, 'r')
      try {
        const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, item.size)))
        let first = true
        for (;;) {
          const { bytesRead } = await file.read(buf, 0, buf.length, null)
          if (!bytesRead && !first) break
          await api.files.uploadPut(root, dir, token, item.rel, buf.subarray(0, bytesRead), !first)
          first = false
          if (bytesRead < buf.length) break
        }
      } finally {
        await file.close()
      }
    }
    return { added: await api.files.uploadEnd(root, dir, token, tops, mode), exists: [] }
  } catch (e) {
    await api.files.uploadAbort(root, dir, token).catch(() => {})
    throw e
  }
}
