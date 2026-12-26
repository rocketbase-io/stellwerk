import type { PluginContext } from '../../../src/shared/plugin-api'
import { formatBytes, parsePs, psColumns, usageByTab, type TabUsage } from './usage'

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

  const measure = async (): Promise<void> => {
    const [list, ps] = await Promise.all([
      ctx.tabs.list(),
      ctx.exec('ps', ['-A', '-o', psColumns(process.platform)]),
    ])
    if (ps.code !== 0) throw new Error(ps.stderr || 'ps failed')
    tabs = usageByTab(list, parsePs(ps.stdout, process.platform))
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
    timer = setTimeout(() => void loop(), seconds * 1000)
  }
  ctx.settings.onChange(() => void loop())
  // Die Oberfläche fragt beim Öffnen nach dem bisherigen Verlauf.
  ctx.webview.onMessage('usage', publish)
  void loop()
}
