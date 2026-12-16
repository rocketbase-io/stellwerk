// Lokaler Verlauf je Datei (wie „Local History“ in IntelliJ): Stände beim Speichern und bevor eine Änderung von außen
// (Claude) den Editor ersetzt – unabhängig von git, nur in den App-Daten. Je Datei höchstens 60 Stände, 30 Tage.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LocalVersion } from '@shared/types'

const MAX_VERSIONS = 60
const MAX_AGE = 30 * 24 * 3600_000
const MAX_SIZE = 2 << 20

interface Entry extends LocalVersion {
  hash: string
}

const h = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)

export class LocalHistory {
  /** Schreibvorgänge je Datei nacheinander (Index liest und schreibt). */
  private queues = new Map<string, Promise<unknown>>()

  constructor(private readonly dir: string) {}

  private fileDir(root: string, rel: string): string {
    return join(this.dir, h(root), h(rel))
  }

  private async index(dir: string): Promise<Entry[]> {
    try {
      return JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')) as Entry[]
    } catch {
      return []
    }
  }

  private serial<T>(key: string, job: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job)
    this.queues.set(key, next)
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key)
    })
    return next
  }

  /** Stand merken (gleicher Inhalt wie der letzte: nichts). */
  record(
    root: string,
    rel: string,
    content: string,
    reason: LocalVersion['reason'],
    now = Date.now(),
  ): Promise<void> {
    if (content.length > MAX_SIZE) return Promise.resolve()
    const dir = this.fileDir(root, rel)
    return this.serial(dir, async () => {
      const hash = h(content)
      const list = await this.index(dir)
      if (list[0]?.hash === hash) return
      await mkdir(dir, { recursive: true })
      const id = `${now}-${hash.slice(0, 6)}`
      await writeFile(join(dir, `${id}.txt`), content)
      const keep: Entry[] = [{ id, time: now, reason, size: content.length, hash }, ...list]
      const drop = keep.filter((e, i) => i >= MAX_VERSIONS || now - e.time > MAX_AGE)
      const next = keep.filter((e) => !drop.includes(e))
      await writeFile(join(dir, 'index.json'), JSON.stringify(next))
      for (const e of drop) await rm(join(dir, `${e.id}.txt`), { force: true })
    })
  }

  async list(root: string, rel: string): Promise<LocalVersion[]> {
    return (await this.index(this.fileDir(root, rel))).map(({ id, time, reason, size }) => ({
      id,
      time,
      reason,
      size,
    }))
  }

  async read(root: string, rel: string, id: string): Promise<string | null> {
    if (!/^\d+-[0-9a-f]{6}$/.test(id)) return null
    try {
      return await readFile(join(this.fileDir(root, rel), `${id}.txt`), 'utf8')
    } catch {
      return null
    }
  }

  /** Alte Stände aller Dateien aufräumen (beim Start). */
  async prune(now = Date.now()): Promise<void> {
    let roots: string[]
    try {
      roots = await readdir(this.dir)
    } catch {
      return
    }
    for (const r of roots)
      for (const f of await readdir(join(this.dir, r)).catch(() => [] as string[])) {
        const dir = join(this.dir, r, f)
        const list = await this.index(dir)
        const next = list.filter((e) => now - e.time <= MAX_AGE)
        if (next.length === list.length) continue
        if (!next.length) await rm(dir, { recursive: true, force: true })
        else {
          await writeFile(join(dir, 'index.json'), JSON.stringify(next))
          for (const e of list) if (!next.includes(e)) await rm(join(dir, `${e.id}.txt`), { force: true })
        }
      }
  }
}
