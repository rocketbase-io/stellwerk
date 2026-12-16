import type { PluginContext, ViewModel } from '../../../src/shared/plugin-api'
import { failure, RUN_FIELDS, runItem, type Job, type Run } from './model'

const BUSY_MS = 10_000
const IDLE_MS = 60_000
const ALL = '*'

export function activate(ctx: PluginContext): void {
  /** Jobs fertiger Läufe ändern sich nicht mehr: nicht bei jedem Neuladen holen. */
  const doneJobs = new Map<string, Job[]>()
  const titles = new Map<string, string>()

  const repoOf = async (groupId: string): Promise<{ repo: string; branch: string | null } | null> => {
    const p = await ctx.projects.get(groupId)
    const remotes = p?.remotes.filter((r) => r.host === 'github.com') ?? []
    const remote = remotes.find((r) => r.name === 'origin') ?? remotes[0]
    return remote ? { repo: remote.path, branch: p!.branch } : null
  }

  const jobsOf = async (repo: string, run: Run): Promise<Job[]> => {
    const key = `${repo}/${run.databaseId}/${run.updatedAt}`
    const hit = doneJobs.get(key)
    if (hit) return hit
    const r = await ctx.exec('gh', ['run', 'view', String(run.databaseId), '--repo', repo, '--json', 'jobs'])
    if (r.code !== 0) return []
    const { jobs } = JSON.parse(r.stdout) as { jobs: Job[] }
    if (run.status === 'completed') {
      if (doneJobs.size > 200) doneJobs.clear()
      doneJobs.set(key, jobs)
    }
    return jobs
  }

  ctx.views.provide('actions', {
    async load({ groupId, expanded, filters }): Promise<ViewModel> {
      const target = groupId ? await repoOf(groupId) : null
      if (!target) return { sections: [], message: { kind: 'info', text: ctx.t('noRemote') } }
      const branch = filters.branch ?? ALL
      const limit = Math.min(100, Math.max(1, Math.round(Number((await ctx.settings.get()).limit) || 30)))
      const args = ['run', 'list', '--repo', target.repo, '--limit', String(limit), '--json', RUN_FIELDS]
      if (branch !== ALL) args.push(`--branch=${branch}`)
      const r = await ctx.exec('gh', args)
      if (r.code !== 0) return { sections: [], message: failure(r, ctx.t), refreshMs: IDLE_MS }
      const runs = JSON.parse(r.stdout) as Run[]
      const open = new Set(expanded)
      const items = await Promise.all(
        runs.map(async (run) => {
          titles.set(String(run.databaseId), run.displayTitle)
          const jobs = open.has(`run:${run.databaseId}`) ? await jobsOf(target.repo, run) : undefined
          return runItem(run, jobs, open, ctx.t)
        }),
      )
      const branches = new Set([target.branch, branch, ...runs.map((x) => x.headBranch)])
      return {
        sections: [{ id: 'runs', items }],
        filters: [
          {
            id: 'branch',
            label: ctx.t('filter.branch'),
            value: branch,
            options: [
              { value: ALL, label: ctx.t('filter.all') },
              ...[...branches]
                .filter((b): b is string => !!b && b !== ALL)
                .map((b) => ({ value: b, label: b })),
            ],
          },
        ],
        message: runs.length ? undefined : { kind: 'info', text: ctx.t('none') },
        refreshMs: runs.some((x) => x.status !== 'completed') ? BUSY_MS : IDLE_MS,
      }
    },

    async action({ groupId, itemId, actionId }) {
      const target = groupId ? await repoOf(groupId) : null
      const id = /^run:(\d+)$/.exec(itemId)?.[1]
      if (!target || !id) return
      const repo = ['--repo', target.repo]
      if (actionId === 'log' || actionId === 'watch') {
        const command =
          actionId === 'log'
            ? ['gh', 'run', 'view', id, '--log', ...repo]
            : ['gh', 'run', 'watch', id, ...repo]
        await ctx.ui.openTerminal({ groupId, command, name: `gh run ${id}` })
        return
      }
      if (actionId === 'cancel') {
        const ok = await ctx.ui.confirm({
          message: ctx.t('cancelAsk', { title: titles.get(id) ?? id }),
          ok: ctx.t('cancelOk'),
        })
        if (!ok) return
      }
      const args = {
        cancel: ['run', 'cancel', id],
        rerun: ['run', 'rerun', id],
        'rerun-failed': ['run', 'rerun', id, '--failed'],
      }[actionId]
      if (!args) return
      const r = await ctx.exec('gh', [...args, ...repo])
      if (r.code !== 0) throw new Error(r.stderr.trim() || ctx.t('failed'))
    },
  })

  ctx.commands.register('refresh', () => ctx.views.refresh('actions'))
}
