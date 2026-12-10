import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { groupMessages, hhmm, sessionName } from '@shared/peers'
import type { AppState } from '@shared/types'

// Kontext für Claude-Sessions einer Tab-Gruppe: wer arbeitet noch im Projekt, wo, und was wurde vereinbart.
// pitstop schreibt je Tab eine Datei; der Hook (`claude/hooks.ts`) gibt sie Claude als Kontext mit.

const MAX_AGREEMENTS = 6
/** Absprachen nur anreißen: der ganze Block geht bei jeder neuen Absprache erneut an Claude. */
const MAX_AGREEMENT_TEXT = 160
const shorten = (t: string): string =>
  t.length > MAX_AGREEMENT_TEXT ? `${t.slice(0, MAX_AGREEMENT_TEXT)}…` : t

/**
 * Kontexttext für einen Tab oder null (keine Gruppe, keine anderen Sessions).
 * Enthält bewusst keinen Live-Status: der Text soll sich selten ändern, sonst kostet er bei jedem Prompt Tokens.
 * Den Status liefert Claude selbst (ListAgents).
 */
export function buildGroupContext(state: AppState, tabId: string): string | null {
  const tab = state.tabs.find((t) => t.id === tabId)
  if (!tab?.groupId || !tab.claude) return null
  const group = state.groups.find((g) => g.id === tab.groupId)
  if (!group) return null
  const members = state.tabs.filter((t) => t.groupId === group.id && t.claude)
  const peers = members.filter((t) => t.id !== tabId)
  if (peers.length === 0) return null

  const lines = [
    `[pitstop] Du arbeitest in der Projektgruppe „${group.name}“ (${group.cwd}). Weitere Claude-Sessions in dieser Gruppe:`,
  ]
  let shared = false
  for (const p of peers) {
    const same = p.cwd === tab.cwd
    if (same) shared = true
    const parts = [
      // Der automatische Titel ist oft gleich dem Namen – dann nichts doppelt sagen.
      p.claude?.title && p.claude.title !== sessionName(p) && `Thema: ${p.claude.title}`,
      `Ordner: ${p.cwd}${same ? ' (derselbe wie deiner)' : ''}`,
      p.git?.branch &&
        `Branch: ${p.git.branch}${p.git.branch === tab.git?.branch && !same ? ' (derselbe wie deiner)' : ''}`,
      p.git?.worktree && `Worktree: ${p.git.worktree}`,
    ].filter(Boolean)
    const name = sessionName(p)
    lines.push(`- ${name ? `„${name}“` : '(noch ohne Namen)'}: ${parts.join(' · ')}`)
  }
  lines.push(
    'Ihren aktuellen Status zeigt ListAgents; abstimmen per SendMessage an den Namen. ' +
      'Vor Änderungen an Dateien, an denen eine andere Session arbeitet, kurz absprechen. ' +
      'Getroffene Vereinbarungen als Nachricht senden, die mit „Absprache:“ beginnt – pitstop zeigt sie allen in der Gruppe.',
  )
  if (shared) {
    lines.push(
      'Achtung: Mindestens eine Session arbeitet im selben Ordner. Nur eigene Dateien committen (kein `git add -A`/`git commit -a`), ' +
        'vor dem Committen `git status` prüfen; für größere Arbeiten besser einen eigenen Worktree nutzen.',
    )
  }
  const agreements = groupMessages(members)
    .filter((m) => m.agreement)
    .slice(-MAX_AGREEMENTS)
  if (agreements.length > 0) {
    lines.push('Bisherige Absprachen in der Gruppe:')
    for (const a of agreements)
      lines.push(`- ${hhmm(a.at)} ${a.from} → ${a.to}: ${shorten(a.text.replace(/\s+/g, ' '))}`)
  }
  return `${lines.join('\n')}\n`
}

/** Schreibt die Kontextdateien je Tab, nur bei Änderungen; null als Zustand = alles entfernen. */
export class GroupContextWriter {
  private written = new Map<string, string>()

  constructor(private dir: string) {}

  async update(state: AppState | null): Promise<void> {
    const next = new Map<string, string>()
    if (state) {
      for (const t of state.tabs) {
        const ctx = buildGroupContext(state, t.id)
        if (ctx) next.set(t.id, ctx)
      }
    }
    await mkdir(this.dir, { recursive: true })
    for (const [id, ctx] of next) {
      if (this.written.get(id) !== ctx) await writeFile(join(this.dir, `${id}.txt`), ctx)
    }
    // Alles andere weg (auch Reste früherer Läufe), inkl. der „gesendet“-Merker des Hooks.
    const files = await readdir(this.dir).catch(() => [] as string[])
    await Promise.all(
      files
        .filter((f) => !next.has(f.replace(/\.(txt|sent)$/, '')))
        .map((f) => rm(join(this.dir, f), { force: true })),
    )
    this.written = next
  }
}
