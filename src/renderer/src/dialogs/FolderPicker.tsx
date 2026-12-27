import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BrowseEntry, BrowseListing, BrowseStart, FolderOptions, ProjectKind } from '@shared/dialogs'
import { hostLabel } from '@shared/host'
import { baseName, joinPath, sepOf } from '@shared/paths'
import { IS_MAC, IS_WIN } from '../format'
import {
  asDirQuery,
  isPathQuery,
  matchEntries,
  parentQuery,
  splitQuery,
  systemPickerKey,
  tilde,
} from './paths'

const KIND_LABEL: Record<ProjectKind, string> = {
  git: 'Git',
  node: 'Node',
  java: 'Java',
  rust: 'Rust',
  go: 'Go',
  python: 'Python',
  php: 'PHP',
}

/**
 * Ordner wählen: tippen filtert die Projekte neben den offenen, ein Pfad (`~/…`, `/…`, unter Windows auch `C:\…`)
 * blättert durch die Ordner.
 * ↑↓ wählt, ↩ nimmt die Auswahl, ⇥ geht hinein, ⇧⇥ eine Ebene hoch.
 */
export function FolderPicker({
  id,
  options,
  onDone,
}: {
  id: number
  options: FolderOptions
  onDone(path: string | null): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [start, setStart] = useState<BrowseStart | null>(null)
  const [query, setQuery] = useState('')
  const [listing, setListing] = useState<(BrowseListing & { asked: string }) | null>(null)
  /** Ausgewählter Ordner; null = beim Blättern der offene Ordner selbst, sonst der erste Vorschlag. */
  const [picked, setPicked] = useState<string | null>(options.start)
  const [creating, setCreating] = useState<string | null>(null)
  const [createError, setCreateError] = useState(false)
  const [reload, setReload] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const home = start?.home ?? ''

  useEffect(() => {
    let gone = false
    void window.stellwerk.browseStart(id).then((s) => {
      if (gone) return
      setStart(s)
      // Ordner ändern: beim Nachbarn anfangen, der bisherige ist ausgewählt.
      if (options.start) setQuery((q) => q || parentQuery(tilde(options.start!, s.home)))
    })
    return () => {
      gone = true
    }
  }, [id, options.start])

  const browsing = isPathQuery(query)
  const { dir, filter } = splitQuery(query)
  const hidden = filter.startsWith('.')
  useEffect(() => {
    if (!browsing) return
    let gone = false
    const asked = `${dir}|${hidden}`
    const timer = window.setTimeout(() => {
      void window.stellwerk
        .browseDir(id, dir, hidden)
        .then((l) => !gone && setListing({ ...l, asked }))
        .catch(() => undefined)
    }, 60)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [id, browsing, dir, hidden, reload])
  const current = browsing && listing?.asked === `${dir}|${hidden}` ? listing : null

  const rows: (BrowseEntry & { open?: boolean })[] = useMemo(
    () =>
      browsing ? matchEntries(current?.entries ?? [], filter) : matchEntries(start?.suggestions ?? [], query),
    [browsing, current, filter, start, query],
  )
  const sel = rows.findIndex((r) => r.path === picked)
  // Ohne Auswahl: beim Tippen der erste Treffer, sonst (leerer Filter) der Ordner, in dem man steht.
  const row = rows[sel] ?? (browsing && !filter ? undefined : rows[0])
  const target = row?.path ?? (current && !current.error && !filter ? current.path : null)
  const name = target ? baseName(target) : ''

  useEffect(() => {
    listRef.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
  }, [row?.path])

  const go = (path: string): void => {
    setQuery(asDirQuery(tilde(path, home), sepOf(path)))
    setPicked(null)
    inputRef.current?.focus()
  }
  const up = (): void => {
    if (!browsing) return
    const from = current?.path ?? null
    const next = parentQuery(query)
    // Über dem Home und ganz oben hilft nur der volle Pfad.
    if (next !== query) setQuery(next)
    else if (from && current?.parent) setQuery(asDirQuery(current.parent))
    else return
    setPicked(from)
  }
  const suggest = (): void => {
    setQuery('')
    setPicked(null)
    inputRef.current?.focus()
  }

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    const move = (n: number): void => {
      e.preventDefault()
      const i = row ? rows.indexOf(row) + n : n > 0 ? 0 : rows.length - 1
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))]
      if (next) setPicked(next.path)
    }
    const atEnd = e.currentTarget.selectionStart === e.currentTarget.value.length
    if (e.key === 'ArrowDown') move(1)
    else if (e.key === 'ArrowUp' && (IS_MAC ? e.metaKey : e.altKey)) {
      e.preventDefault()
      up()
    } else if (e.key === 'ArrowUp') move(-1)
    else if (e.key === 'PageDown') move(10)
    else if (e.key === 'PageUp') move(-10)
    else if (e.key === 'Tab' && e.shiftKey && browsing) {
      e.preventDefault()
      up()
    } else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && atEnd && sel >= 0)) {
      if (!row) return
      e.preventDefault()
      go(row.path)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (target) onDone(target)
    }
  }

  const create = async (): Promise<void> => {
    if (!current || !creating?.trim()) return
    try {
      const path = await window.stellwerk.browseCreate(id, current.path, creating)
      setCreating(null)
      setReload((n) => n + 1)
      setPicked(path)
      inputRef.current?.focus()
    } catch {
      setCreateError(true)
    }
  }

  const places = start
    ? [
        ...start.places.map((path) => ({ path, label: baseName(path) })),
        { path: start.home, label: t('folder.home') },
        // Schreibtisch, Dokumente und Laufwerke gibt es so nur auf diesem Rechner.
        ...(options.host
          ? []
          : [
              { path: joinPath(start.home, 'Desktop'), label: t('folder.desktop') },
              { path: joinPath(start.home, 'Documents'), label: t('folder.documents') },
              ...(start.drives ?? []).map((path) => ({ path, label: path.replace(/[\\/]+$/, '') })),
            ]),
      ]
    : []

  return (
    <>
      <div className="dialog-title">{options.title}</div>
      <input
        ref={inputRef}
        data-autofocus
        className="folder-input"
        value={query}
        placeholder={
          options.host
            ? t('folder.remotePlaceholder', { host: hostLabel(options.host) })
            : t('folder.placeholder', { example: IS_WIN ? '~\\…' : '~/…' })
        }
        aria-label={options.title}
        spellCheck={false}
        onChange={(e) => {
          // `~` allein meint das Home.
          setQuery(e.target.value === '~' ? (IS_WIN ? '~\\' : '~/') : e.target.value)
          setPicked(null)
        }}
        onKeyDown={onKey}
      />
      <div className="folder-main">
        <nav className="folder-places">
          <button className={browsing ? '' : 'on'} onClick={suggest}>
            {t('folder.projects')}
          </button>
          <div className="folder-sep" />
          {places.map((p) => (
            <button
              key={p.path}
              className={current?.path === p.path ? 'on' : ''}
              title={tilde(p.path, home)}
              onClick={() => go(p.path)}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <div className="folder-list" ref={listRef} role="listbox">
          {browsing && current?.parent && !filter && (
            <div className="folder-row up" onClick={up}>
              <span className="folder-up">↰</span>
              <span className="folder-name">{t('folder.up')}</span>
            </div>
          )}
          {rows.map((r) => (
            <div
              key={r.path}
              role="option"
              aria-selected={r === row}
              className={`folder-row ${r === row ? 'sel' : ''}`}
              title={tilde(r.path, home)}
              onClick={() => {
                setPicked(r.path)
                inputRef.current?.focus()
              }}
              onDoubleClick={() => (browsing && !r.project ? go(r.path) : onDone(r.path))}
            >
              <FolderIcon />
              <span className="folder-name">{r.name}</span>
              {!browsing && <span className="folder-path">{tilde(r.path, home)}</span>}
              {r.open && <span className="folder-tag">{t('folder.isOpen')}</span>}
              {r.project && <span className="folder-kind">{KIND_LABEL[r.project]}</span>}
              <button
                className="folder-into"
                tabIndex={-1}
                title={t('folder.into')}
                onClick={(e) => {
                  e.stopPropagation()
                  go(r.path)
                }}
              >
                ›
              </button>
            </div>
          ))}
          {!rows.length && (browsing ? current : start) && (
            <div className="folder-empty">
              {current?.error
                ? // Nur macOS sperrt Ordner je App; woanders fehlt schlicht das Recht.
                  t(current.error === 'denied' && !IS_MAC ? 'folder.noAccess' : `folder.${current.error}`)
                : browsing
                  ? t('folder.noFolders')
                  : t('folder.noProjects', { home: IS_WIN ? '~\\' : '~/', root: IS_WIN ? 'C:\\' : '/' })}
            </div>
          )}
        </div>
      </div>
      {creating !== null && (
        <div className="folder-new">
          <input
            autoFocus
            className="folder-input"
            value={creating}
            placeholder={t('folder.newName')}
            spellCheck={false}
            onChange={(e) => {
              setCreating(e.target.value)
              setCreateError(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void create()
              else if (e.key === 'Escape') {
                // Nur das Feld schließen, nicht den Dialog.
                e.nativeEvent.stopImmediatePropagation()
                e.stopPropagation()
                setCreating(null)
                inputRef.current?.focus()
              }
            }}
          />
          <button className="dialog-btn" disabled={!creating.trim()} onClick={() => void create()}>
            {t('folder.create')}
          </button>
          {createError && <span className="folder-error">{t('folder.createFailed')}</span>}
        </div>
      )}
      <div className="folder-hint">{t('folder.hint')}</div>
      <div className="dialog-actions">
        {!options.host && (
          <button
            className="dialog-btn plain"
            onClick={() =>
              void window.stellwerk
                .browseNative(id, current?.path ?? options.start)
                .then((p) => p && onDone(p))
                .catch(() => undefined)
            }
          >
            {t(systemPickerKey())}
          </button>
        )}
        {browsing && current && !current.error && creating === null && (
          <button className="dialog-btn plain" onClick={() => setCreating('')}>
            {t('folder.newFolder')}
          </button>
        )}
        <span className="side-spacer" />
        <button className="dialog-btn" onClick={() => onDone(null)}>
          {t('folder.cancel')}
        </button>
        <button
          className="dialog-btn primary folder-ok"
          disabled={!target}
          title={target ? tilde(target, home) : undefined}
          onClick={() => target && onDone(target)}
        >
          {target
            ? t('folder.okNamed', { name, ok: options.ok, verb: options.ok.toLocaleLowerCase() })
            : options.ok}
        </button>
      </div>
    </>
  )
}

function FolderIcon(): React.JSX.Element {
  return (
    <svg className="folder-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1v5.4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
    </svg>
  )
}
