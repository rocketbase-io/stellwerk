import { t } from '@shared/i18n'
import type { RemoteTab } from '@shared/remote'
import { askDialog } from '../dialogs/store'
import { hideRemote } from './state'

const short = (sha: string | null): string => (sha ? sha.slice(0, 7) : '–')

/**
 * Session eines Tabs auf einem anderen Gerät übernehmen: zeigt vorher, wie beide Seiten stehen, und bietet den
 * Code-Stand nur an, wenn er gefahrlos mitkommen kann.
 */
export async function takeOver(tab: RemoteTab): Promise<void> {
  const fail = (message: string): Promise<string> =>
    askDialog({
      kind: 'error',
      message,
      buttons: [{ id: 'ok', label: t('remote:take.ok'), role: 'primary' }],
      cancel: 'ok',
    })
  const plan = await window.stellwerk.remoteTakeOverPlan(tab.remoteId)
  if (!plan.ok) return void fail(plan.error)

  const lines = [
    t('remote:take.detail', { name: plan.name, project: plan.project }),
    t('remote:take.branch', {
      there: plan.there.branch ?? short(plan.there.head),
      here: plan.here.branch ?? short(plan.here.head),
    }),
    t(
      plan.there.head && plan.there.head === plan.here.head
        ? 'remote:take.sameCommit'
        : 'remote:take.otherCommit',
    ),
    plan.there.changes
      ? t('remote:take.dirtyThere', { count: plan.there.changes })
      : t('remote:take.cleanThere'),
  ]
  const offerCode = plan.code.ok && plan.code.needed
  if (offerCode) lines.push(t('remote:take.codeOk'), t('remote:take.ignored'), t('remote:take.trust'))
  else if (!plan.code.ok)
    lines.push(t('remote:take.codeNo', { reason: t(`remote:take.reason.${plan.code.reason}`) }))

  const answer = await askDialog({
    kind: 'question',
    message: t('remote:take.title', { device: plan.device }),
    detail: lines.join('\n\n'),
    buttons: [
      { id: 'cancel', label: t('remote:take.cancel') },
      { id: 'session', label: t('remote:take.sessionOnly'), role: offerCode ? undefined : 'primary' },
      ...(offerCode ? [{ id: 'code', label: t('remote:take.withCode'), role: 'primary' as const }] : []),
    ],
    cancel: 'cancel',
    // Vorgabe ist immer „Nur Session“: am Code ändert sich nur etwas, wenn man es ausdrücklich wählt.
    focus: 'session',
  })
  if (answer !== 'session' && answer !== 'code') return

  const result = await window.stellwerk.remoteTakeOver(tab.remoteId, answer === 'code')
  if (!result.ok) return void fail(result.error)
  hideRemote()
  window.stellwerk.setActiveTab(result.tabId)
  if (result.codeError === 'partial') void fail(t('remote:take.codePartial'))
  else if (result.codeError)
    void fail(t('remote:take.codeFailed', { reason: t(`remote:take.reason.${result.codeError}`) }))
}
