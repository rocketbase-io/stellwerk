import { readFile, readdir, readlink } from 'node:fs/promises'
import { descendants, findTool, readProcTable, winForegroundName, type ProcTable } from './ProcessTree'
import { readCwds } from './cwd'
import { DirtyCache, GitCache, lastCommitAt } from './git'
import { listSessionPids, readSession, type LiveSession } from '../claude/sessions'
import { TranscriptPool } from '../claude/transcript'
import type { GitInfo, PeerMessage, TokenStats, ToolKind } from '@shared/types'

/** Ein Tab, nach dem gefragt wird. `pid`: Shell des Tabs; null = an `STELLWERK_TAB_ID` in der Umgebung suchen. */
export interface TabProbe {
  id: string
  pid: number | null
  /** Zuletzt bekannter Ordner, falls sich der aktuelle gerade nicht lesen lässt. */
  cwd?: string
}

/** Was sich über einen Tab herausfinden ließ. */
export interface TabInspection {
  id: string
  /** Shell gefunden (bei `pid: null`: es gibt einen Prozess mit der Kennung). */
  found: boolean
  cwd: string | null
  /** Vordergrundprozess; null = weiß nur das pty (lokale Tabs). */
  process: string | null
  tool: ToolKind
  live: LiveSession | null
  claude: {
    title: string | null
    tokens: TokenStats | null
    messages: PeerMessage[]
    /** Geänderte Dateien → Zeitpunkt (ms). */
    edited: [string, number][]
    /** Ordner und Branch laut Transcript. */
    cwd: string | null
    branch: string | null
  } | null
  git: GitInfo | null
}

/**
 * Erkennung für Tabs: Prozessbaum, Arbeitsverzeichnis, git und Claude-Session. Läuft dort, wo die Shells laufen –
 * für lokale Tabs im Hauptprozess, für entfernte im Agent.
 */
export class Inspector {
  private readonly git = new GitCache()
  private readonly dirty = new DirtyCache()
  private readonly transcripts = new TranscriptPool()
  /** Tab → Shell, für Tabs ohne bekannte pid. */
  private readonly shells = new Map<string, number>()

  /** null, wenn sich die Prozesse gerade nicht lesen lassen. */
  async tabs(probes: TabProbe[]): Promise<TabInspection[] | null> {
    const table = await readProcTable()
    if (!table) return null
    const sessionPids = await listSessionPids()
    const pids = new Map<string, number>()
    for (const p of probes) if (p.pid !== null) pids.set(p.id, p.pid)
    const unknown = probes.filter((p) => p.pid === null).map((p) => p.id)
    if (unknown.length) for (const [id, pid] of await this.findShells(unknown, table)) pids.set(id, pid)
    const cwds = await readCwds([...pids.values()])
    const out: TabInspection[] = []
    for (const probe of probes) {
      const pid = pids.get(probe.id)
      if (pid === undefined) {
        out.push({
          id: probe.id,
          found: false,
          cwd: null,
          process: null,
          tool: 'none',
          live: null,
          claude: null,
          git: null,
        })
        continue
      }
      const found = findTool(table, pid)
      let live: LiveSession | null = null
      for (const p of descendants(table, pid)) {
        if (!sessionPids.has(p.pid)) continue
        live = await readSession(p.pid)
        if (live) break
      }
      const cwd = cwds.get(pid) ?? null
      let claude: TabInspection['claude'] = null
      if (live) {
        const t = await this.transcripts.get(live.sessionId)
        claude = {
          title: t.customTitle ?? t.title,
          tokens: t.tokens,
          messages: t.messages,
          edited: [...t.edited],
          cwd: t.cwd,
          branch: t.branch,
        }
      }
      out.push({
        id: probe.id,
        found: true,
        cwd,
        // Windows: node-pty nennt dort nur den Terminaltyp, also aus der Prozessliste.
        process:
          probe.pid === null
            ? await foreground(pid, table)
            : process.platform === 'win32'
              ? winForegroundName(table, pid)
              : null,
        tool: live ? 'claude' : found.tool,
        live,
        claude,
        git: (cwd ?? probe.cwd) ? await this.git.get((cwd ?? probe.cwd)!) : null,
      })
    }
    this.transcripts.retain(new Set(out.map((t) => t.live?.sessionId).filter((s): s is string => Boolean(s))))
    return out
  }

  /** Shells zu Tab-Kennungen: der oberste Prozess, der die Kennung in seiner Umgebung trägt (nur Linux). */
  private async findShells(ids: string[], table: ProcTable): Promise<Map<string, number>> {
    const found = new Map<string, number>()
    const missing = new Set<string>()
    for (const id of ids) {
      const pid = this.shells.get(id)
      if (pid !== undefined && table.has(pid)) found.set(id, pid)
      else missing.add(id)
    }
    // Tabs und Startprofile fragen getrennt: vergessen wird nur, was nicht mehr läuft.
    for (const [id, pid] of [...this.shells]) if (!table.has(pid)) this.shells.delete(id)
    if (!missing.size) return found
    const owners = new Map<string, number[]>()
    let entries: string[]
    try {
      entries = await readdir('/proc')
    } catch {
      return found
    }
    await Promise.all(
      entries
        .filter((e) => /^\d+$/.test(e))
        .map(async (e) => {
          let env: string
          try {
            env = await readFile(`/proc/${e}/environ`, 'latin1')
          } catch {
            return
          }
          const at = env.indexOf('STELLWERK_TAB_ID=')
          if (at < 0 || (at > 0 && env[at - 1] !== '\0')) return
          const end = env.indexOf('\0', at)
          const id = env.slice(at + 17, end < 0 ? undefined : end)
          if (!missing.has(id)) return
          owners.set(id, [...(owners.get(id) ?? []), Number(e)])
        }),
    )
    for (const [id, list] of owners) {
      // Oberste: ihr Elternprozess trägt die Kennung nicht.
      const set = new Set(list)
      const tops = list.filter((pid) => !set.has(table.get(pid)?.ppid ?? -1))
      const started = new Map(
        await Promise.all(tops.map(async (pid) => [pid, await startTime(pid)] as const)),
      )
      // Die jüngste ist das Terminal des Tabs. Ältere sind verwaist: `docker exec` lässt die Shell laufen, wenn
      // sein Aufrufer endet (stellwerk beendet, Verbindung weg). Sie enden wie bei einem geschlossenen Terminal.
      tops.sort((a, b) => (started.get(b) ?? 0) - (started.get(a) ?? 0) || b - a)
      const [top, ...stale] = tops
      for (const pid of stale) hangUp(pid)
      if (top !== undefined) {
        found.set(id, top)
        this.shells.set(id, top)
      }
    }
    return found
  }

  /** Alles beenden, was zum Tab `id` gehört (der Tab wurde geschlossen). */
  async endTab(id: string): Promise<void> {
    const table = await readProcTable()
    if (!table) return
    this.shells.delete(id)
    const shell = (await this.findShells([id], table)).get(id)
    this.shells.delete(id)
    if (shell !== undefined) hangUp(shell)
  }

  /** Shell zu einer Kennung in der Umgebung (Tab oder Startprofil); null, solange sie nicht läuft. */
  async shellOf(id: string): Promise<number | null> {
    const table = await readProcTable()
    return table ? ((await this.findShells([id], table)).get(id) ?? null) : null
  }

  refreshGit(): void {
    this.git.clear()
  }

  /** Offene Dateien im Repo von `cwd` (absolut). */
  async dirtyIn(cwd: string): Promise<{ root: string; files: string[] } | null> {
    const d = await this.dirty.get(cwd)
    return d ? { root: d.root, files: [...d.files] } : null
  }

  lastCommitAt(root: string, file: string): Promise<number> {
    return lastCommitAt(root, file)
  }
}

/** Wie ein geschlossenes Terminal: SIGHUP an den Prozess. */
function hangUp(pid: number): void {
  try {
    process.kill(pid, 'SIGHUP')
  } catch {
    // schon weg oder gehört einem anderen Nutzer
  }
}

/** Startzeit eines Prozesses (Ticks seit dem Hochfahren, Feld 22 in `/proc/<pid>/stat`); 0 = unbekannt. */
async function startTime(pid: number): Promise<number> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) || 0
  } catch {
    return 0
  }
}

/** Name des Vordergrundprozesses im Terminal der Shell (`tpgid` aus `/proc/<pid>/stat`). */
async function foreground(shell: number, table: ProcTable): Promise<string | null> {
  try {
    const stat = await readFile(`/proc/${shell}/stat`, 'utf8')
    // Felder hinter dem Namen in Klammern (der selbst Leerzeichen enthalten darf).
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const tpgid = Number(rest[5])
    const pid = tpgid > 0 && table.has(tpgid) ? tpgid : shell
    const exe = await readlink(`/proc/${pid}/exe`).catch(() => null)
    const name = exe ?? table.get(pid)?.args.split(' ')[0] ?? ''
    return name.replace(/^-/, '').split('/').pop() || null
  } catch {
    return null
  }
}
