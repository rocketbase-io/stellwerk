import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { FileReadResult } from '@shared/types'

export const MAX_FILE_BYTES = 5 * 1024 * 1024

/** NUL-Byte in den ersten 8 KB → Binärdatei (wie git). */
export function looksBinary(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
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
    if (looksBinary(head)) return { kind: 'binary', size }
  } finally {
    await fh.close()
  }
  const content = await readFile(abs, 'utf8')
  return { kind: 'text', content, mtime }
}

/** Atomar schreiben (temporäre Datei + rename), damit Watcher und Claude nie halbe Dateien sehen. */
export async function writeTextFile(abs: string, content: string): Promise<{ mtime: number }> {
  const tmp = join(dirname(abs), `.${basename(abs)}.stellwerk-${process.pid}-${Date.now()}.tmp`)
  let mode: number | undefined
  try {
    mode = (await stat(abs)).mode
  } catch {
    mode = undefined
  }
  try {
    await writeFile(tmp, content, { encoding: 'utf8', mode })
    await rename(tmp, abs)
  } catch (e) {
    await unlink(tmp).catch(() => undefined)
    throw e
  }
  return { mtime: (await stat(abs)).mtimeMs }
}
