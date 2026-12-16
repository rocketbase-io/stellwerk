import type { ExecResult, ItemStatus, ListItem, ViewModel } from '../../../src/shared/plugin-api'

// Ausgabe von `gh` → Ansicht. Reine Funktionen, damit sie ohne GitHub testbar sind.

export interface Run {
  databaseId: number
  displayTitle: string
  workflowName: string
  status: string
  conclusion: string | null
  createdAt: string
  startedAt: string
  updatedAt: string
  headBranch: string
  event: string
  number: number
  url: string
}
export interface Step {
  number: number
  name: string
  status: string
  conclusion: string | null
  startedAt: string | null
  completedAt: string | null
}
export interface Job extends Omit<Step, 'number'> {
  databaseId: number
  url: string
  steps: Step[]
}

export const RUN_FIELDS =
  'databaseId,displayTitle,workflowName,status,conclusion,createdAt,startedAt,updatedAt,headBranch,event,number,url'

type T = (key: string, vars?: Record<string, string | number>) => string

export function statusOf(status: string, conclusion: string | null): ItemStatus {
  if (status === 'in_progress') return 'running'
  // Wartet auf Freigabe, auf einen Runner oder auf eine andere Ausführung.
  if (status !== 'completed') return 'waiting'
  if (conclusion === 'success') return 'ok'
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure')
    return 'failed'
  return conclusion === 'action_required' ? 'waiting' : 'off'
}

/** Dauer wie `1 m 20 s`; leer, solange nichts begonnen hat. */
export function duration(from: string | null, to: string | null, now = Date.now()): string {
  const a = Date.parse(from ?? '')
  // gh liefert für „noch nicht“ das Jahr 1.
  if (!(a > 0)) return ''
  const b = Date.parse(to ?? '')
  const s = Math.max(0, Math.round(((b > 0 ? b : now) - a) / 1000))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} m ${s % 60} s`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`
}

const jobItem = (runId: number, j: Job, expanded: Set<string>): ListItem => {
  const id = `job:${runId}:${j.databaseId}`
  return {
    id,
    title: j.name,
    status: statusOf(j.status, j.conclusion),
    badge: duration(j.startedAt, j.completedAt),
    url: j.url,
    expandable: j.steps.length > 0,
    children: expanded.has(id)
      ? j.steps.map((s) => ({
          id: `step:${j.databaseId}:${s.number}`,
          title: s.name,
          status: statusOf(s.status, s.conclusion),
          badge: duration(s.startedAt, s.completedAt),
        }))
      : undefined,
  }
}

/** `jobs`: Jobs der aufgeklappten Läufe. */
export function runItem(r: Run, jobs: Job[] | undefined, expanded: Set<string>, t: T): ListItem {
  const active = r.status !== 'completed'
  const failed = statusOf(r.status, r.conclusion) === 'failed'
  return {
    id: `run:${r.databaseId}`,
    title: r.displayTitle,
    subtitle: `${r.workflowName} #${r.number} · ${r.headBranch} · ${r.event}`,
    status: statusOf(r.status, r.conclusion),
    time: Date.parse(r.createdAt) || undefined,
    badge: duration(r.startedAt, active ? null : r.updatedAt),
    url: r.url,
    expandable: true,
    children: jobs?.map((j) => jobItem(r.databaseId, j, expanded)),
    actions: active
      ? [
          { id: 'watch', label: t('watch') },
          { id: 'cancel', label: t('cancel') },
        ]
      : [
          ...(failed ? [{ id: 'rerun-failed', label: t('rerunFailed'), primary: true }] : []),
          { id: 'rerun', label: t('rerun') },
          { id: 'log', label: t('log') },
        ],
  }
}

/** Verständliche Meldung statt der rohen Ausgabe von gh. */
export function failure(r: ExecResult, t: T): ViewModel['message'] {
  if (r.code === null && /ENOENT/.test(r.stderr))
    return { kind: 'error', text: t('noGh'), hint: t('noGhHint') }
  if (r.code === 4 || /gh auth login|HTTP 401/.test(r.stderr))
    return { kind: 'error', text: t('noAuth'), hint: t('noAuthHint') }
  return { kind: 'error', text: t('failed'), hint: r.stderr.trim().split('\n')[0] || undefined }
}
