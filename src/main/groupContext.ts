import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { groupMessages, hhmm, sessionName } from '@shared/peers'
import type { AppState } from '@shared/types'

// Kontext für Claude-Sessions einer Tab-Gruppe: wer arbeitet noch im Projekt und – nur wenn es sie gibt –
// welche offenen Dateien sich mit anderen Sessions überschneiden (`conflicts.ts`).
// stellwerk schreibt je Tab eine Datei; der Hook (`claude/hooks.ts`) gibt sie Claude als Kontext mit,
// bei Prompts nur, wenn sich der Text geändert hat. Deshalb ist der Text ohne Konflikt kurz und stabil.

/** Bei Konflikt: so viele letzte Absprachen mitgeben (ohne Konflikt keine – sie kosten bei jedem Versand Tokens). */
const MAX_AGREEMENTS = 3
const MAX_AGREEMENT_TEXT = 160
const shorten = (t: string): string =>
  t.length > MAX_AGREEMENT_TEXT ? `${t.slice(0, MAX_AGREEMENT_TEXT)}…` : t

/** Pfad relativ zum Ordner des Tabs, wenn er darin liegt. */
const rel = (file: string, cwd: string): string =>
  file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file

/**
 * Kontexttext für einen Tab oder null (keine Gruppe, keine anderen Sessions).
 * Enthält bewusst keinen Live-Status – den liefert Claude selbst (ListAgents).
 */
export function buildGroupContext(state: AppState, tabId: string): string | null {
  const tab = state.tabs.find((t) => t.id === tabId)
  if (!tab?.groupId || !tab.claude) return null
  const group = state.groups.find((g) => g.id === tab.groupId)
  if (!group) return null
  const members = state.tabs.filter((t) => t.groupId === group.id && t.claude)
  const peers = members.filter((t) => t.id !== tabId)
  if (peers.length === 0) return null

  const lines = [`[stellwerk] Projektgruppe „${group.name}“ (${group.cwd}). Weitere Claude-Sessions hier:`]
  for (const p of peers) {
    const parts = [
      p.claude?.title && p.claude.title !== sessionName(p) && `Thema: ${p.claude.title}`,
      `Ordner: ${p.cwd}`,
      p.git?.branch && `Branch: ${p.git.branch}`,
      p.git?.worktree && `Worktree: ${p.git.worktree}`,
    ].filter(Boolean)
    const name = sessionName(p)
    lines.push(`- ${name ? `„${name}“` : '(noch ohne Namen)'}: ${parts.join(' · ')}`)
  }
  lines.push(
    'Beim Committen nur eigene Dateien hinzufügen (kein `git add -A` / `git commit -a`). ' +
      'stellwerk meldet sich hier, wenn eine andere Session dieselbe offene Datei ändert – bis dahin keine Abstimmung nötig. ' +
      'Nachrichten an andere Sessions nur bei echtem Konflikt oder bei Entscheidungen, die sie betreffen (z. B. geänderte Schnittstelle); ' +
      'keine Ankündigungen, Bestätigungen oder „fertig/frei/übernehme“-Meldungen. Solche Entscheidungen mit „Absprache:“ beginnen.',
  )

  if (tab.conflicts.length > 0) {
    lines.push('⚠ Konflikt – noch nicht committete Dateien, die auch andere Sessions geändert haben:')
    for (const c of tab.conflicts) {
      const who = c.peers.map((n) => `„${n}“`).join(', ')
      lines.push(`- \`${rel(c.file, tab.cwd)}\` – auch geändert von ${who}`)
    }
    lines.push('Vor dem Weiterarbeiten an diesen Dateien mit der anderen Session per SendMessage abstimmen.')
    const agreements = groupMessages(members)
      .filter((m) => m.agreement)
      .slice(-MAX_AGREEMENTS)
    if (agreements.length > 0) {
      lines.push('Letzte Absprachen:')
      for (const a of agreements) {
        lines.push(`- ${hhmm(a.at)} ${a.from} → ${a.to}: ${shorten(a.text.replace(/\s+/g, ' '))}`)
      }
    }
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
