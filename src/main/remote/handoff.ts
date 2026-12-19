import { t } from '@shared/i18n'
import {
  isCodeBlock,
  parseRemoteId,
  type CodeBlock,
  type RemoteTab,
  type TakeOverPlan,
  type TakeOverResult,
} from '@shared/remote'
import { exportSession, importSession, SESSION_ID_RE, type SessionFile } from '../claude/sessionFiles'
import {
  applyCode,
  exportCode,
  MAX_CODE_BYTES,
  repoState,
  safeRepoPath,
  sourceBlock,
  targetBlock,
  type CodeExport,
  type UntrackedFile,
} from '../git/handoff'
import { MAX_TRANSFER, type Answer, type Reply } from './RemoteService'

// Übernehmen: die Claude-Session eines Tabs auf einem anderen Gerät hierher holen und als eigenen Tab fortsetzen.
// Der Tab dort bleibt offen – ab da sind es zwei getrennte Verläufe. Auf Wunsch kommt der Code-Stand mit, wenn die
// Prüfungen in `git/handoff.ts` zeigen, dass es gefahrlos geht.

/** Eigener Tab, wie ihn die Quelle für eine Anfrage braucht. */
export interface LocalTab {
  cwd: string
  sessionId: string | null
}

export interface HandoffDeps {
  /** Eigener Tab (als Quelle); null = gibt es nicht. */
  tab(tabId: string): LocalTab | null
  /** Tab eines anderen Geräts, wie er gerade gemeldet ist. */
  remoteTab(remoteId: string): RemoteTab | null
  /** Eigenes Projekt (als Ziel). */
  group(groupId: string): { id: string; name: string; cwd: string } | null
  request(
    deviceId: string,
    kind: string,
    body: Record<string, unknown>,
    timeoutMs?: number,
    maxBytes?: number,
  ): Promise<Reply>
  /** Tab im Projekt anlegen, der die Session als eigene fortsetzt. */
  createTab(groupId: string, sessionId: string): string
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** Kennwort aus einer Ablehnung → Text für die Oberfläche. */
function errorText(e: unknown): string {
  const code = e instanceof Error ? e.message : ''
  if (code === 'offline' || code === 'timeout') return t('remote:errors.offline')
  if (code === 'tooLarge') return t('remote:errors.tooLarge')
  if (code === 'noSession') return t('remote:errors.noSession')
  return t('remote:errors.transfer')
}

export function createHandoff(deps: HandoffDeps) {
  // ---------- Quelle: Anfragen eines gekoppelten Geräts ----------

  async function serve(kind: string, body: Record<string, unknown>): Promise<Answer> {
    const tab = typeof body.tab === 'string' ? deps.tab(body.tab) : null
    if (!tab) throw new Error('gone')
    if (kind === 'take-info') {
      const state = await repoState(tab.cwd)
      const block = await sourceBlock(tab.cwd, state, str(body.base))
      return {
        body: {
          sessionId: tab.sessionId,
          branch: state?.branch ?? null,
          head: state?.head ?? null,
          changes: state ? state.dirty + state.untracked : 0,
          block,
        },
      }
    }
    if (kind === 'take-session') {
      if (!tab.sessionId) throw new Error('noSession')
      const files = await exportSession(tab.sessionId, MAX_TRANSFER / 2)
      if (files === 'tooLarge') throw new Error('tooLarge')
      if (!files) throw new Error('noSession')
      return {
        body: { sessionId: tab.sessionId, files: files.map((f) => f.rel) },
        blobs: Object.fromEntries(files.map((f, i) => [`f${i}`, f.data])),
      }
    }
    if (kind === 'take-code') {
      const base = str(body.base)
      const code = base ? await exportCode(tab.cwd, base) : 'failed'
      if (typeof code === 'string') return { body: { block: code } }
      const blobs: Record<string, Buffer> = {}
      if (code.bundle) blobs.bundle = code.bundle
      if (code.patch) blobs.patch = code.patch
      code.untracked.forEach((f, i) => (blobs[`u${i}`] = f.data))
      return {
        body: {
          branch: code.branch,
          head: code.head,
          base: code.base,
          untracked: code.untracked.map((f) => ({ path: f.path, executable: f.executable })),
        },
        blobs,
      }
    }
    throw new Error('unsupported')
  }

  // ---------- Ziel: dieses Gerät übernimmt ----------

  function target(
    remoteId: string,
  ): { tab: RemoteTab; deviceId: string; group: { id: string; name: string; cwd: string } } | string {
    const tab = deps.remoteTab(remoteId)
    const id = parseRemoteId(remoteId)
    if (!tab || !id) return t('remote:errors.offline')
    if (!tab.sessionId) return t('remote:errors.noSession')
    const group = tab.groupId ? deps.group(tab.groupId) : null
    if (!group) return t('remote:errors.noProject')
    return { tab, deviceId: id.deviceId, group }
  }

  /** Stand beider Seiten für die Rückfrage – ändert nichts. */
  async function plan(remoteId: string): Promise<TakeOverPlan> {
    const x = target(remoteId)
    if (typeof x === 'string') return { ok: false, error: x }
    const here = await repoState(x.group.cwd)
    let info: Record<string, unknown>
    try {
      info = (
        await deps.request(x.deviceId, 'take-info', { tab: x.tab.id, base: here?.head ?? null }, 20_000)
      ).body
    } catch (e) {
      return { ok: false, error: errorText(e) }
    }
    if (!str(info.sessionId)) return { ok: false, error: t('remote:errors.noSession') }
    const there = {
      branch: str(info.branch),
      head: str(info.head),
      changes: typeof info.changes === 'number' ? Math.max(0, Math.floor(info.changes)) : 0,
    }
    const block: CodeBlock | null = targetBlock(here) ?? (isCodeBlock(info.block) ? info.block : null)
    const same = !!here && there.head === here.head && there.branch === here.branch && there.changes === 0
    return {
      ok: true,
      device: x.tab.deviceName,
      project: x.group.name,
      name: x.tab.name,
      there,
      here: { branch: here?.branch ?? null, head: here?.head ?? null },
      code: block && !same ? { ok: false, reason: block } : { ok: true, needed: !same },
    }
  }

  /** Antwort der Quelle in das, was `applyCode` erwartet; alles daraus wird dort noch einmal geprüft. */
  function codeFrom(r: Reply): CodeExport | CodeBlock {
    if (isCodeBlock(r.body.block)) return r.body.block
    const { branch, head, base, untracked } = r.body
    if (!str(branch) || !str(head) || !str(base) || !Array.isArray(untracked)) return 'failed'
    const files: UntrackedFile[] = []
    for (const [i, u] of (untracked as unknown[]).entries()) {
      const o = typeof u === 'object' && u !== null ? (u as Record<string, unknown>) : {}
      const path = safeRepoPath(o.path)
      const data = r.blobs.get(`u${i}`)
      if (!path || !data) return 'failed'
      files.push({ path, executable: o.executable === true, data })
    }
    return {
      branch: branch as string,
      head: head as string,
      base: base as string,
      bundle: r.blobs.get('bundle') ?? null,
      patch: r.blobs.get('patch') ?? null,
      untracked: files,
    }
  }

  async function fetchCode(x: {
    tab: RemoteTab
    deviceId: string
    group: { cwd: string }
  }): Promise<CodeBlock | null> {
    const here = await repoState(x.group.cwd)
    const block = targetBlock(here)
    if (block || !here) return block ?? 'noRepo'
    let reply: Reply
    try {
      reply = await deps.request(
        x.deviceId,
        'take-code',
        { tab: x.tab.id, base: here.head },
        180_000,
        MAX_CODE_BYTES * 1.5,
      )
    } catch (e) {
      return e instanceof Error && e.message === 'tooLarge' ? 'tooLarge' : 'failed'
    }
    const code = codeFrom(reply)
    return typeof code === 'string' ? code : applyCode(x.group.cwd, code)
  }

  /** Session holen und als Tab fortsetzen; mit `withCode` auch den Code-Stand. */
  async function run(remoteId: string, withCode: boolean): Promise<TakeOverResult> {
    const x = target(remoteId)
    if (typeof x === 'string') return { ok: false, error: x }
    let reply: Reply
    try {
      reply = await deps.request(x.deviceId, 'take-session', { tab: x.tab.id }, 180_000, MAX_TRANSFER)
    } catch (e) {
      return { ok: false, error: errorText(e) }
    }
    const sessionId = str(reply.body.sessionId)
    const names = Array.isArray(reply.body.files) ? (reply.body.files as unknown[]) : []
    // Genau die Session, die der Tab gemeldet hat – nichts, was das andere Gerät erst jetzt nennt.
    if (!sessionId || !SESSION_ID_RE.test(sessionId) || sessionId !== x.tab.sessionId)
      return { ok: false, error: t('remote:errors.transfer') }
    const files: SessionFile[] = []
    for (const [i, rel] of names.entries()) {
      const data = reply.blobs.get(`f${i}`)
      if (typeof rel !== 'string' || !data) return { ok: false, error: t('remote:errors.transfer') }
      files.push({ rel, data })
    }
    const stored = await importSession(sessionId, x.group.cwd, files).catch(() => 'invalid' as const)
    if (stored === 'exists') return { ok: false, error: t('remote:errors.exists') }
    if (stored === 'invalid') return { ok: false, error: t('remote:errors.transfer') }
    // Der Code erst jetzt: scheitert die Session, ist am Ordner nichts geändert. Scheitert der Code, kommt die
    // Session trotzdem (mit Hinweis) – wie „Nur Session“.
    const codeError = withCode ? await fetchCode(x) : null
    return { ok: true, tabId: deps.createTab(x.group.id, sessionId), codeError }
  }

  return { serve, plan, run }
}
