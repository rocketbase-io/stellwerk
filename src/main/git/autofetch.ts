import { resolve } from 'node:path'
import { isBroadRoot } from '../files/guard'
import { dirKey, realDir } from './canon'
import { git, type GitOut } from './run'

// Ruft die Remotes der offenen Projekte von selbst ab, damit „↓3“ neben dem Branch stimmt, auch ohne dass jemand die
// Git-Ansicht öffnet. Ändert nur Remote-Branches, nie den Arbeitsordner. Kennt kein Electron (`AutoFetchDeps`).

const ACTIVE_EVERY = 5 * 60_000
const OTHERS_EVERY = 15 * 60_000
/** Obergrenze, wenn das Abrufen wiederholt scheitert (VPN aus, Zugang abgelaufen). */
const MAX_WAIT = 60 * 60_000
const CHECK_EVERY = 30_000
const PARALLEL = 3

interface Running {
  quiet: boolean
  done: Promise<GitOut>
}
const running = new Map<string, Running>()
/** Je Repo (gemeinsames git-Verzeichnis): letzter Abruf und wie oft er zuletzt hintereinander scheiterte. */
const last = new Map<string, { at: number; fails: number }>()

/** Gemeinsames git-Verzeichnis aller Worktrees; null außerhalb von git und für Repos im Home (Dotfiles). */
async function repoKey(dir: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--git-common-dir', '--show-toplevel'], { timeoutMs: 5000 })
  const [common, top] = r.stdout.trim().split('\n')
  // Aus einem Unterordner nennt git das Verzeichnis relativ, aus der Wurzel absolut – und unter Windows in anderer
  // Schreibweise als der Ordner des Tabs. Ein Repo braucht einen Schlüssel, sonst liefen zwei Abrufe nebeneinander.
  return r.ok && common && top && !isBroadRoot(top) ? dirKey(realDir(resolve(dir, common))) : null
}

/**
 * Ruft alle Remotes ab, je Repo nur einmal gleichzeitig (zwei Abrufe stritten sich um die Refs). `quiet`: aus dem
 * Hintergrund – ohne Anmeldefenster, ohne FETCH_HEAD zu ändern und ohne Remote-Branches zu entfernen.
 */
export async function fetchRepo(dir: string, quiet: boolean, timeoutMs: number): Promise<GitOut> {
  const key = (await repoKey(dir)) ?? dir
  const other = running.get(key)
  if (other) {
    const r = await other.done
    // Der stille Abruf darf nicht nach Zugangsdaten fragen: scheitert er, versucht es der ausdrückliche selbst.
    if (r.ok || quiet || !other.quiet) return r
    return fetchRepo(dir, quiet, timeoutMs)
  }
  const args = quiet
    ? ['-c', 'credential.interactive=false', 'fetch', '--all', '--no-write-fetch-head']
    : ['fetch', '--all', '--prune']
  const done = git(dir, args, { timeoutMs })
  running.set(key, { quiet, done })
  const r = await done
  running.delete(key)
  last.set(key, { at: Date.now(), fails: r.ok ? 0 : (last.get(key)?.fails ?? 0) + 1 })
  return r
}

/** Ist der nächste Abruf fällig? Nach Fehlschlägen verdoppelt sich der Abstand bis `MAX_WAIT`. */
export function isDue(state: { at: number; fails: number } | undefined, every: number, now: number): boolean {
  if (!state) return true
  return now - state.at >= Math.min(MAX_WAIT, every * 2 ** Math.min(state.fails, 6))
}

export interface AutoFetchDeps {
  /** Eingeschaltet und Netz vorhanden. */
  enabled(): boolean
  /** Ordner der Tabs in Projekten; `active` = der, den der Nutzer gerade vor sich hat. */
  dirs(): { active: string | null; all: string[] }
  /** Remote-Branches können sich geändert haben. */
  onFetched(): void
}

export class AutoFetch {
  private timer: NodeJS.Timeout | null = null
  private checking = false

  constructor(private deps: AutoFetchDeps) {}

  start(): void {
    this.timer ??= setInterval(() => void this.check(), CHECK_EVERY)
    void this.check()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Ruft ab, was fällig ist; der aktive Ordner kommt zuerst. */
  async check(): Promise<void> {
    if (this.checking || !this.deps.enabled()) return
    this.checking = true
    try {
      const { active, all } = this.deps.dirs()
      const due = new Map<string, string>()
      for (const dir of new Set([...(active ? [active] : []), ...all])) {
        const key = await repoKey(dir)
        if (!key || due.has(key)) continue
        if (isDue(last.get(key), dir === active ? ACTIVE_EVERY : OTHERS_EVERY, Date.now())) due.set(key, dir)
      }
      const queue = [...due.values()]
      const worker = async (): Promise<void> => {
        for (let dir = queue.shift(); dir && this.deps.enabled(); dir = queue.shift()) {
          await fetchRepo(dir, true, 60_000)
          this.deps.onFetched()
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
    } catch (e) {
      console.error('[stellwerk] autofetch', e)
    } finally {
      this.checking = false
    }
  }
}
