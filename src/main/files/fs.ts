import { isPdfPath } from '@shared/images'
import { looksLikePdf } from './pdf'
import { lstat, mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { FileReadResult, FileWriteOptions, FileWriteResult } from '@shared/types'
import { contentHash } from '@shared/textdiff'
import { t } from '@shared/i18n'
import { isBusyError, replaceFile } from './replace'

export const MAX_FILE_BYTES = 5 * 1024 * 1024

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

/** NUL-Byte in den ersten 8 KB → Binärdatei (wie git). */
export function looksBinary(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

/**
 * Bytes → Text. Gültiges UTF-8 (verlustfrei hin und zurück) wird als UTF-8 gelesen, die BOM abgetrennt;
 * alles andere als latin1 – das zerstört beim Anzeigen nichts, wird aber nur lesend geöffnet.
 */
export function decodeText(buf: Buffer): { content: string; bom: boolean; encoding: 'utf8' | 'latin1' } {
  const bom = buf.length >= 3 && buf.subarray(0, 3).equals(BOM)
  const body = bom ? buf.subarray(3) : buf
  const content = body.toString('utf8')
  if (Buffer.from(content, 'utf8').equals(body)) return { content, bom, encoding: 'utf8' }
  return { content: buf.toString('latin1'), bom: false, encoding: 'latin1' }
}

export async function readTextFile(abs: string): Promise<FileReadResult> {
  let size: number
  let mtime: number
  try {
    const s = await stat(abs)
    if (!s.isFile()) return { kind: 'missing' }
    size = s.size
    mtime = s.mtimeMs
  } catch {
    return { kind: 'missing' }
  }
  if (size > MAX_FILE_BYTES) return { kind: 'too-large', size }
  const fh = await open(abs, 'r')
  try {
    const head = Buffer.alloc(Math.min(size, 8000))
    await fh.read(head, 0, head.length, 0)
    // PDF gilt immer als Binärdatei, auch wenn sie nur aus Text besteht: der Editor zeigt sie als Seiten.
    if (looksBinary(head) || (isPdfPath(abs) && looksLikePdf(head))) return { kind: 'binary', size }
  } finally {
    await fh.close()
  }
  const { content, bom, encoding } = decodeText(await readFile(abs))
  return { kind: 'text', content, mtime, hash: contentHash(content), bom, encoding }
}

/** Hash des aktuellen Platteninhalts (ohne BOM); null = Datei fehlt oder ist kein Text. */
async function currentHash(abs: string): Promise<string | null> {
  try {
    return contentHash(decodeText(await readFile(abs)).content)
  } catch {
    return null
  }
}

/**
 * Speichern. Mit `expectedHash` nur, wenn die Platte noch diesen Stand hat (sonst `conflict` – z. B. hat
 * Claude die Datei inzwischen geändert). Atomar über temporäre Datei + rename, damit Watcher und Claude nie
 * halbe Dateien sehen; Symlinks werden am Ziel geschrieben, Dateien mit Hardlinks direkt.
 */
export async function writeTextFile(
  abs: string,
  content: string,
  opts: FileWriteOptions = { expectedHash: null, bom: false },
): Promise<FileWriteResult> {
  let target = abs
  try {
    if ((await lstat(abs)).isSymbolicLink()) target = await realpath(abs)
  } catch {
    // gibt es (noch) nicht
  }
  if (opts.expectedHash !== null) {
    const now = await currentHash(target)
    // Fehlt die Datei inzwischen, gehen beim Schreiben keine fremden Änderungen verloren.
    if (now !== null && now !== opts.expectedHash) return { ok: false, reason: 'conflict' }
  }
  const data = opts.bom ? Buffer.concat([BOM, Buffer.from(content, 'utf8')]) : Buffer.from(content, 'utf8')
  let mode: number | undefined
  let links = 1
  try {
    const s = await stat(target)
    mode = s.mode
    links = s.nlink
  } catch {
    mode = undefined
  }
  // Windows: eine schreibgeschützte Datei lässt sich nicht ersetzen, und die temporäre Datei erbte den Schutz und
  // bliebe liegen. Unter Unix entscheidet wie bisher das Recht am Ordner.
  if (process.platform === 'win32' && mode !== undefined && !(mode & 0o200))
    throw new Error(t('editor:errors.writeProtected', { name: basename(target) }))
  if (links > 1) {
    await writeFile(target, data)
  } else {
    const tmp = join(dirname(target), `.${basename(target)}.stellwerk-${process.pid}-${Date.now()}.tmp`)
    try {
      await writeFile(tmp, data, { mode })
      await replaceFile(tmp, target)
    } catch (e) {
      await unlink(tmp).catch(() => undefined)
      // Hält ein anderes Programm die Datei länger offen, sagt das mehr als „EPERM: operation not permitted“.
      if (isBusyError(e))
        throw new Error(t('editor:errors.fileBusy', { name: basename(target) }), { cause: e })
      throw e
    }
  }
  return { ok: true, mtime: (await stat(target)).mtimeMs, hash: contentHash(content) }
}

async function exists(abs: string): Promise<boolean> {
  try {
    await lstat(abs)
    return true
  } catch {
    return false
  }
}

/** Leere Datei oder Ordner anlegen (Elternordner werden mit angelegt). */
export async function createEntry(abs: string, kind: 'file' | 'dir'): Promise<void> {
  if (await exists(abs)) throw new Error(t('editor:errors.exists', { name: basename(abs) }))
  if (kind === 'dir') {
    await mkdir(abs, { recursive: true })
    return
  }
  await mkdir(dirname(abs), { recursive: true })
  await writeFile(abs, '', { flag: 'wx' })
}

/** Umbenennen/Verschieben ohne Überschreiben. */
export async function renameEntry(from: string, to: string): Promise<void> {
  if (!(await exists(from))) throw new Error(t('editor:errors.gone', { name: basename(from) }))
  // Nur Groß-/Kleinschreibung geändert: auf macOS und Windows ist das dieselbe Datei.
  if (from.toLowerCase() !== to.toLowerCase() && (await exists(to)))
    throw new Error(t('editor:errors.exists', { name: basename(to) }))
  await mkdir(dirname(to), { recursive: true })
  await rename(from, to)
}
