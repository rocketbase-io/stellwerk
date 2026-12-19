import { randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { projectsDir } from './paths'
import { findTranscript } from './transcript'

// Eine Claude-Session als Dateien: zum Übernehmen auf ein anderes Gerät (`main/remote/handoff.ts`).
// Claude legt sie unter `projects/<ordner-schlüssel>/<session>.jsonl` ab, Nebenstränge im Ordner `<session>/`.

export interface SessionFile {
  /** `main` = das Transcript; sonst Pfad relativ zum Ordner der Session. */
  rel: string
  data: Buffer
}

/** UUID – nichts, was als Option (`--…`) oder Pfad gelesen werden könnte. */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_FILES = 2000
const SEGMENT_RE = /^[A-Za-z0-9._@+=-]{1,200}$/

/** So benennt Claude den Ordner eines Projekts: alles außer Buchstaben und Ziffern wird `-`. */
export const projectKey = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** Pfad innerhalb der Session: nur einfache Namen, nie hinaus. */
export function safeRel(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel || rel.length > 500) return null
  const parts = rel.split('/')
  return parts.every((p) => SEGMENT_RE.test(p) && p !== '.' && p !== '..') ? parts.join('/') : null
}

/**
 * Liest Transcript und Nebendateien einer Session. null = gibt es nicht, `tooLarge` = über `maxBytes`.
 * Links werden nie verfolgt.
 */
export async function exportSession(
  sessionId: string,
  maxBytes: number,
): Promise<SessionFile[] | 'tooLarge' | null> {
  if (!SESSION_ID_RE.test(sessionId)) return null
  const main = await findTranscript(sessionId)
  if (!main) return null
  let size = 0
  const files: SessionFile[] = []
  const add = async (rel: string, path: string): Promise<boolean> => {
    const st = await lstat(path)
    if (!st.isFile()) return true
    size += st.size
    if (size > maxBytes || files.length >= MAX_FILES) return false
    files.push({ rel, data: await readFile(path) })
    return true
  }
  if (!(await add('main', main))) return 'tooLarge'
  const walk = async (dir: string, prefix: string): Promise<boolean> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return true // kein Ordner zur Session
    }
    for (const e of entries) {
      if (!SEGMENT_RE.test(e.name)) continue
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!(await walk(join(dir, e.name), rel))) return false
      } else if (e.isFile() && !(await add(rel, join(dir, e.name)))) return false
    }
    return true
  }
  if (!(await walk(join(dirname(main), sessionId), ''))) return 'tooLarge'
  return files
}

async function startsWith(
  path: string,
  data: Buffer,
): Promise<'same' | 'longer' | 'shorter' | 'different' | 'missing'> {
  let fh
  try {
    fh = await open(path, 'r')
  } catch {
    return 'missing'
  }
  try {
    const { size } = await fh.stat()
    const n = Math.min(size, data.length)
    const have = Buffer.alloc(n)
    await fh.read(have, 0, n, 0)
    if (!have.equals(data.subarray(0, n))) return 'different'
    return size === data.length ? 'same' : size > data.length ? 'longer' : 'shorter'
  } finally {
    await fh.close()
  }
}

/**
 * Weichen die Stände nur in Beiwerk voneinander ab? Claude schreibt beim Beenden noch Zeilen ohne Nachricht ans
 * Transcript; wurde es inzwischen woanders fortgesetzt, geht damit kein Gespräch verloren.
 */
async function onlyNoise(path: string, data: Buffer): Promise<boolean> {
  const have = await readFile(path)
  const max = Math.min(have.length, data.length)
  let at = 0
  while (at < max && have[at] === data[at]) at += 1
  const from = have.lastIndexOf(10, at - 1) + 1
  return have
    .subarray(from)
    .toString('utf8')
    .split('\n')
    .every((line) => !line.trim() || !/"type"\s*:\s*"(user|assistant)"|"message"\s*:/.test(line))
}

/** Größe und Zeit des Transcripts: ändert sich, sobald Claude weiterschreibt. null = hier nicht vorhanden. */
export async function sessionStamp(sessionId: string): Promise<string | null> {
  if (!SESSION_ID_RE.test(sessionId)) return null
  const path = await findTranscript(sessionId)
  const st = path ? await lstat(path).catch(() => null) : null
  return st?.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : null
}

/**
 * Legt eine übertragene Session für den Projektordner `cwd` ab, sodass `claude --resume` sie dort findet.
 * Ein vorhandenes Transcript wird nur ersetzt, wenn das neue es fortschreibt; ist das vorhandene schon weiter
 * (gleicher Rechner, Claude schreibt noch), bleibt es. `exists` = hier steht unter der Kennung etwas anderes.
 * `updated` = das Transcript ist jetzt länger als vorher. Mit `inPlace` gilt der Ordner, in dem die Session hier schon
 * liegt – sonst gäbe es sie nach einem Ordnerwechsel doppelt.
 */
export async function importSession(
  sessionId: string,
  cwd: string,
  files: SessionFile[],
  inPlace = false,
): Promise<'ok' | 'updated' | 'exists' | 'invalid'> {
  if (!SESSION_ID_RE.test(sessionId) || files.length > MAX_FILES) return 'invalid'
  const main = files.find((f) => f.rel === 'main')
  if (!main || !main.data.length) return 'invalid'
  const rest: { rel: string; data: Buffer }[] = []
  for (const f of files) {
    if (f === main) continue
    const rel = safeRel(f.rel)
    if (!rel) return 'invalid'
    rest.push({ rel, data: f.data })
  }
  const found = inPlace ? await findTranscript(sessionId) : null
  const dir = found ? dirname(found) : join(projectsDir(), projectKey(cwd))
  const target = join(dir, `${sessionId}.jsonl`)
  let have = await startsWith(target, main.data)
  if (have === 'different' && inPlace && (await onlyNoise(target, main.data))) have = 'shorter'
  if (have === 'different') return 'exists'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (have === 'missing' || have === 'shorter') {
    const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await writeFile(tmp, main.data, { mode: 0o600, flag: 'wx' })
      await rename(tmp, target)
    } catch (e) {
      await rm(tmp, { force: true })
      throw e
    }
  }
  // Hier ist schon alles da (oder mehr): Nebendateien nicht anfassen.
  if (have === 'same' || have === 'longer') return 'ok'
  // Der Ordner der Session muss ein echter Ordner sein (oder fehlen), kein Link woandershin.
  const own = await lstat(join(dir, sessionId)).catch(() => null)
  if (own && !own.isDirectory()) return 'updated'
  for (const f of rest) {
    const path = join(dir, sessionId, f.rel)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    // Vorhandenes bleibt.
    await writeFile(path, f.data, { mode: 0o600, flag: 'wx' }).catch(() => undefined)
  }
  return 'updated'
}
