import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { duration, failure, runItem, statusOf, type Job, type Run } from '../plugins/github/src/model'
import { formatBytes, parsePs, usageByTab } from '../plugins/resources/src/usage'
import { parseManifest } from '../src/main/plugins/manifest'
import { parseViewModel } from '../src/main/plugins/viewModel'
import { resources } from '../src/shared/locales'

const root = join(__dirname, '../plugins')
const json = (p: string): Record<string, string> => JSON.parse(readFileSync(join(root, p), 'utf8'))
const t = (k: string): string => k

describe('Mitgelieferte Plugins', () => {
  it('haben ein fehlerfreies Manifest und dieselben Texte in allen Sprachen', () => {
    for (const name of readdirSync(root)) {
      const raw = readFileSync(join(root, name, 'stellwerk.plugin.json'), 'utf8')
      const r = parseManifest(JSON.parse(raw))
      expect(r, name).toMatchObject({ error: null, warnings: [] })
      const en = json(`${name}/locales/en.json`)
      const fields = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort()
      for (const lang of Object.keys(resources)) {
        const texts = json(`${name}/locales/${lang}.json`)
        expect(Object.keys(texts).sort(), `${name} ${lang}`).toEqual(Object.keys(en).sort())
        for (const k of Object.keys(en))
          expect(fields(texts[k]), `${name} ${lang} ${k}`).toEqual(fields(en[k]))
      }
      for (const [, key] of raw.matchAll(/"%([\w.-]+)%"/g)) expect(Object.keys(en), name).toContain(key)
    }
  })
})

describe('GitHub', () => {
  const run: Run = {
    databaseId: 7,
    displayTitle: 'Release',
    workflowName: 'CI',
    status: 'completed',
    conclusion: 'failure',
    createdAt: '2026-12-10T10:00:00Z',
    startedAt: '2026-12-10T10:00:00Z',
    updatedAt: '2026-12-10T10:01:20Z',
    headBranch: 'main',
    event: 'push',
    number: 3,
    url: 'https://github.com/a/b/actions/runs/7',
  }
  const job: Job = {
    databaseId: 9,
    name: 'test',
    status: 'in_progress',
    conclusion: '',
    startedAt: '2026-12-10T10:00:00Z',
    completedAt: '0001-01-01T00:00:00Z',
    url: 'https://github.com/a/b/actions/runs/7/job/9',
    steps: [
      {
        number: 1,
        name: 'Build',
        status: 'completed',
        conclusion: 'success',
        startedAt: null,
        completedAt: null,
      },
    ],
  }

  it('übersetzt Status', () => {
    expect(statusOf('in_progress', '')).toBe('running')
    expect(statusOf('queued', '')).toBe('waiting')
    expect(statusOf('completed', 'success')).toBe('ok')
    expect(statusOf('completed', 'timed_out')).toBe('failed')
    expect(statusOf('completed', 'cancelled')).toBe('off')
  })

  it('rechnet Dauern, auch für laufende Schritte', () => {
    expect(duration(run.startedAt, run.updatedAt)).toBe('1 m 20 s')
    expect(duration(job.startedAt, job.completedAt, Date.parse('2026-12-10T10:00:05Z'))).toBe('5 s')
    expect(duration('0001-01-01T00:00:00Z', null)).toBe('')
    expect(duration(null, null)).toBe('')
  })

  it('baut Läufe mit passenden Aktionen und aufklappbaren Jobs', () => {
    const failed = runItem(run, [job], new Set(['run:7', 'job:7:9']), t)
    expect(failed.actions?.map((a) => a.id)).toEqual(['rerun-failed', 'rerun', 'log'])
    expect(failed.children?.[0]).toMatchObject({
      status: 'running',
      children: [{ title: 'Build', status: 'ok' }],
    })
    const active = runItem({ ...run, status: 'in_progress', conclusion: '' }, undefined, new Set(), t)
    expect(active.actions?.map((a) => a.id)).toEqual(['watch', 'cancel'])
    // Was das Plugin liefert, kommt unverändert durch die Prüfung im Main.
    const vm = parseViewModel({ sections: [{ id: 'runs', items: [failed] }] })
    expect(vm.sections[0].items[0]).toMatchObject({ id: 'run:7', badge: '1 m 20 s', url: run.url })
  })

  it('erklärt, was bei gh fehlt', () => {
    const r = (code: number | null, stderr: string): string | undefined =>
      failure({ code, stdout: '', stderr }, t)?.text
    expect(r(null, 'spawn gh ENOENT')).toBe('noGh')
    expect(r(4, '')).toBe('noAuth')
    expect(r(1, 'HTTP 502')).toBe('failed')
  })
})

describe('Ressourcen', () => {
  it('summiert die Shell und alle Nachfahren je Tab', () => {
    const procs = parsePs(
      [
        '  1 0 100 0.0 /sbin/launchd',
        ' 10 1 2048 0,5 -zsh',
        ' 11 10 4096 1.5 /usr/bin/node',
        ' 12 11 1024 2.0 rg',
        ' 20 1 512 0.0 zsh',
        'kaputt',
      ].join('\n'),
    )
    expect(procs).toHaveLength(5)
    const tab = (id: string, pid: number | null) => ({
      id,
      pid,
      name: id,
      folder: '/',
      projectId: null,
      branch: null,
      tool: 'none',
      claudeStatus: null,
    })
    const u = usageByTab([tab('b', 20), tab('a', 10), tab('weg', 99), tab('ohne', null)], procs)
    expect(u.map((x) => x.id)).toEqual(['a', 'b'])
    expect(u[0]).toMatchObject({ memory: 7168 * 1024, cpu: 4, processes: 3, top: { name: 'node' } })
  })

  it('formatiert Größen in der Sprache der App', () => {
    expect(formatBytes(1.5 * 1024 ** 3, 'de')).toBe('1,5 GB')
    expect(formatBytes(300 * 1024 ** 2, 'en')).toBe('300 MB')
  })
})
