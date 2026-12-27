import type { PluginContext } from '../../../src/shared/plugin-api'
import {
  formatBytes,
  interval,
  parsePs,
  parseWinPs,
  psColumns,
  usageByTab,
  WIN_PS_ARGS,
  winUsage,
  type Proc,
  type TabUsage,
  type WinSample,
} from './usage'

/** Verlauf für die letzten 15 Minuten (bei 2 s höchstens so viele Punkte). */
const KEEP_MS = 15 * 60_000

export function activate(ctx: PluginContext): void {
  const history: { at: number; memory: number; cpu: number }[] = []
  let tabs: TabUsage[] = []

  const texts = Object.fromEntries(
    ['memory', 'cpu', 'cpuHint', 'tabs', 'tab', 'top', 'processes', 'empty', 'waiting'].map((k) => [
      k,
      ctx.t(k),
    ]),
  )
  const publish = (): void => ctx.webview.post('usage', { texts, history, tabs })

  let before: WinSample | null = null
  const processes = async (): Promise<Proc[]> => {
    if (process.platform !== 'win32') {
      const ps = await ctx.exec('ps', ['-A', '-o', psColumns(process.platform)])
      if (ps.code !== 0) throw new Error(ps.stderr || 'ps failed')
      return parsePs(ps.stdout, process.platform)
    }
    const ps = await ctx.exec('powershell', WIN_PS_ARGS)
    if (ps.code !== 0) throw new Error(ps.stderr || 'powershell failed')
    const { procs, sample } = parseWinPs(ps.stdout, Date.now())
    const result = winUsage(procs, sample, before)
    before = sample
    return result
  }

  const measure = async (): Promise<void> => {
    const [list, procs] = await Promise.all([ctx.tabs.list(), processes()])
    tabs = usageByTab(list, procs)
    const now = Date.now()
    const memory = tabs.reduce((n, x) => n + x.memory, 0)
    const cpu = tabs.reduce((n, x) => n + x.cpu, 0)
    history.push({ at: now, memory, cpu })
    while (history[0].at < now - KEEP_MS) history.shift()
    ctx.status.set('total', {
      text: `${formatBytes(memory, ctx.lang)} · ${Math.round(cpu)} %`,
      tooltip: ctx.t('tooltip'),
    })
    publish()
  }

  let timer: NodeJS.Timeout
  const loop = async (): Promise<void> => {
    clearTimeout(timer)
    try {
      await measure()
    } catch (e) {
      ctx.log(e)
    }
    const seconds = Number((await ctx.settings.get()).seconds) || 5
    clearTimeout(timer)
    timer = setTimeout(() => void loop(), interval(seconds, process.platform) * 1000)
  }
  ctx.settings.onChange(() => void loop())
  // Die Oberfläche fragt beim Öffnen nach dem bisherigen Verlauf.
  ctx.webview.onMessage('usage', publish)
  void loop()
}
