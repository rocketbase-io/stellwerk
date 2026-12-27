import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HostPickOptions } from '@shared/dialogs'
import { hostKey, isSshTarget, type HostRef } from '@shared/host'

interface Row {
  host: HostRef
  kind: 'ssh' | 'containers' | 'wsl'
  name: string
  detail: string
}

/**
 * Rechner für ein entferntes Projekt wählen: bekannte SSH-Ziele, laufende Container und WSL-Distributionen;
 * jedes andere SSH-Ziel lässt sich eintippen. ↑↓ wählt, ↩ verbindet.
 */
export function HostPicker({
  id,
  options,
  onDone,
}: {
  id: number
  options: HostPickOptions
  onDone(host: HostRef | null): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Container auf einem SSH-Server: `list` null = wird gefragt, `failed` = nicht erreichbar oder kein Docker. */
  const [remote, setRemote] = useState<{
    via: string
    list: { name: string; image: string }[] | null
    failed: boolean
  } | null>(null)

  const loadContainers = (via: string): void => {
    setRemote({ via, list: null, failed: false })
    setQuery('')
    setPicked(null)
    void window.stellwerk
      .hostContainers(id, via)
      .catch(() => null)
      .then((list) =>
        setRemote((r) => (r?.via === via ? { via, list: list ?? [], failed: list === null } : r)),
      )
  }

  const rows = useMemo(() => {
    const { ssh, containers, wsl } = options.choices
    const all: Row[] = remote
      ? (remote.list ?? []).map((c): Row => ({
          host: { kind: 'container', name: c.name, via: remote.via },
          kind: 'containers',
          name: c.name,
          detail: c.image,
        }))
      : [
          ...wsl.map((distro): Row => ({
            host: { kind: 'wsl', distro },
            kind: 'wsl',
            name: distro,
            detail: '',
          })),
          ...ssh.map((host): Row => ({ host: { kind: 'ssh', host }, kind: 'ssh', name: host, detail: '' })),
          ...containers.map((c): Row => ({
            host: { kind: 'container', name: c.name },
            kind: 'containers',
            name: c.name,
            detail: c.image,
          })),
        ]
    const q = query.trim()
    const hits = q ? all.filter((r) => `${r.name} ${r.detail}`.toLowerCase().includes(q.toLowerCase())) : all
    // Getipptes, das kein bekannter Name ist: als eigenes SSH-Ziel anbieten.
    if (!remote && q && isSshTarget(q) && !ssh.includes(q))
      hits.unshift({ host: { kind: 'ssh', host: q }, kind: 'ssh', name: q, detail: '' })
    return hits
  }, [options.choices, query, remote])

  const row = rows.find((r) => hostKey(r.host) === picked) ?? rows[0]
  useEffect(() => {
    listRef.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
  }, [row])

  const onKey = (e: React.KeyboardEvent): void => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step) {
      e.preventDefault()
      const next = rows[Math.max(0, Math.min(rows.length - 1, (row ? rows.indexOf(row) : -1) + step))]
      if (next) setPicked(hostKey(next.host))
    } else if (e.key === 'Enter' && row) {
      e.preventDefault()
      onDone(row.host)
    }
  }

  return (
    <>
      <div className="dialog-title">
        {remote ? t('hosts.containersOn', { host: remote.via }) : options.title}
      </div>
      <input
        data-autofocus
        className="folder-input"
        value={query}
        placeholder={remote ? t('hosts.filter') : t('hosts.placeholder')}
        aria-label={options.title}
        spellCheck={false}
        autoCapitalize="off"
        onChange={(e) => {
          setQuery(e.target.value)
          setPicked(null)
        }}
        onKeyDown={onKey}
      />
      <div className="folder-list host-list" ref={listRef} role="listbox">
        {rows.map((r, i) => (
          <div key={hostKey(r.host)}>
            {r.kind !== rows[i - 1]?.kind && <div className="host-section">{t(`hosts.${r.kind}`)}</div>}
            <div
              role="option"
              aria-selected={r === row}
              className={`folder-row ${r === row ? 'sel' : ''}`}
              onClick={() => setPicked(hostKey(r.host))}
              onDoubleClick={() => onDone(r.host)}
            >
              <span className="folder-name">{r.name}</span>
              {r.detail && <span className="folder-path">{r.detail}</span>}
            </div>
          </div>
        ))}
        {!rows.length && (
          <div className="folder-empty">
            {!remote
              ? t('hosts.none')
              : remote.list === null
                ? t('hosts.loading')
                : remote.failed
                  ? t('hosts.containersFailed', { host: remote.via })
                  : t('hosts.noContainers')}
          </div>
        )}
      </div>
      <div className="folder-hint">{t('hosts.hint')}</div>
      <div className="dialog-actions">
        {remote ? (
          <button className="dialog-btn plain" onClick={() => setRemote(null)}>
            {t('hosts.back')}
          </button>
        ) : (
          row?.host.kind === 'ssh' && (
            <button
              className="dialog-btn plain"
              onClick={() => loadContainers((row.host as { host: string }).host)}
            >
              {t('hosts.containersOnThis')}
            </button>
          )
        )}
        <span className="side-spacer" />
        <button className="dialog-btn" onClick={() => onDone(null)}>
          {t('hosts.cancel')}
        </button>
        <button className="dialog-btn primary" disabled={!row} onClick={() => row && onDone(row.host)}>
          {t('hosts.connect')}
        </button>
      </div>
    </>
  )
}
