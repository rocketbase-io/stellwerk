import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sessionsDir } from './paths'
import { isObj, num, parseJson, str } from './util'

export interface LiveSession {
  pid: number
  sessionId: string
  name: string | null
  nameIsAuto: boolean
  status: string
  waitingFor: string | null
  /** Seit wann der aktuelle Status gilt (ms). */
  statusSince: number | null
  cwd: string | null
}

/** Inhalt von `~/.claude/sessions/<pid>.json`. */
export function parseSessionFile(pid: number, data: unknown): LiveSession | null {
  if (!isObj(data)) return null
  const sessionId = str(data.sessionId)
  if (!sessionId) return null
  return {
    pid,
    sessionId,
    name: str(data.name),
    nameIsAuto: data.nameSource === 'auto',
    status: str(data.status) ?? 'unknown',
    waitingFor: str(data.waitingFor),
    statusSince: num(data.statusUpdatedAt),
    cwd: str(data.cwd),
  }
}

/** pids, für die gerade eine Session-Datei existiert. */
export async function listSessionPids(): Promise<Set<number>> {
  try {
    const files = await readdir(sessionsDir())
    const pids = new Set<number>()
    for (const f of files) {
      const m = /^(\d+)\.json$/.exec(f)
      if (m) pids.add(Number(m[1]))
    }
    return pids
  } catch {
    return new Set()
  }
}

export async function readSession(pid: number): Promise<LiveSession | null> {
  try {
    return parseSessionFile(pid, parseJson(await readFile(join(sessionsDir(), `${pid}.json`), 'utf8')))
  } catch {
    return null
  }
}
