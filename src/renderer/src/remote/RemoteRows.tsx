import { useTranslation } from 'react-i18next'
import type { RemoteTab } from '@shared/remote'
import { showMenu } from '../menu/store'
import { DeviceIcon } from './icons'
import { looseTabs, showRemote, tabsOfGroup, useRemote, useShownRemote } from './state'
import { takeOver } from './takeOver'
import './remote.css'

/** Tabs anderer Geräte unter dem Projekt, zu dem sie gehören (gleiches Repo). */
export function RemoteRows({ groupId }: { groupId: string }): React.JSX.Element | null {
  const tabs = tabsOfGroup(useRemote(), groupId)
  if (!tabs.length) return null
  return (
    <ul className="rmt-rows">
      {tabs.map((x) => (
        <Row key={x.remoteId} tab={x} />
      ))}
    </ul>
  )
}

/** Tabs anderer Geräte, zu denen es hier kein Projekt gibt – je Gerät ein Abschnitt. */
export function RemoteOthers(): React.JSX.Element | null {
  const { t } = useTranslation('remote')
  const remote = useRemote()
  const tabs = looseTabs(remote)
  if (!tabs.length) return null
  const devices = [...new Set(tabs.map((x) => x.deviceId))]
  return (
    <div className="rmt-others">
      {devices.map((id) => {
        const own = tabs.filter((x) => x.deviceId === id)
        return (
          <section key={id}>
            <h4 className="rmt-others-title" title={t('rows.othersTitle')}>
              <DeviceIcon />
              <span>{own[0].deviceName}</span>
            </h4>
            <ul className="rmt-rows">
              {own.map((x) => (
                <Row key={x.remoteId} tab={x} loose />
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

const DOT: Record<string, string> = { busy: 'busy', idle: 'idle', waiting: 'question', blocked: 'question' }

function Row({ tab, loose }: { tab: RemoteTab; loose?: boolean }): React.JSX.Element {
  const { t } = useTranslation('remote')
  const openId = useShownRemote()
  const menu = async (): Promise<void> => {
    const id = await showMenu([
      { id: 'read', label: t('rows.read') },
      { id: 'control', label: t('rows.control') },
      { separator: true },
      { id: 'take', label: t('rows.takeOver'), enabled: !!tab.sessionId },
    ])
    if (id === 'read' || id === 'control') showRemote(tab.remoteId, id)
    if (id === 'take') void takeOver(tab)
  }
  const sub = [loose ? tab.project : tab.deviceName, tab.branch && `⎇ ${tab.branch}`]
    .filter(Boolean)
    .join('  ')
  return (
    <li
      className={`rmt-row ${openId === tab.remoteId ? 'open' : ''}`}
      title={t('rows.rowTitle', { device: tab.deviceName })}
      onClick={() => showRemote(tab.remoteId, 'read')}
      onContextMenu={(e) => {
        e.preventDefault()
        void menu()
      }}
    >
      <span className={`dot dot-${(tab.claudeStatus && DOT[tab.claudeStatus]) || 'shell'}`} />
      <span className="rmt-row-text">
        <span className="rmt-row-name">{tab.name}</span>
        <span className="rmt-row-sub">{sub}</span>
      </span>
      {!loose && <DeviceIcon />}
    </li>
  )
}
