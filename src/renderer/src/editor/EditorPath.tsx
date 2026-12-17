import { useTranslation } from 'react-i18next'
import { revealInTree } from './state'
import { showMenu } from '../menu/store'

/** So viele Ordner stehen aus, bevor die Mitte zu „…“ wird (der erste und die letzten beiden bleiben). */
const MAX_DIRS = 6

interface Props {
  groupId: string
  /** Name der Gruppe = Wurzel des Pfads. */
  name: string
  /** Pfad der offenen Datei relativ zum Gruppenordner. */
  path: string
}

/**
 * Pfadzeile unter den Datei-Reitern: Projekt › Ordner › Datei, jedes Stück zeigt im Dateibaum dorthin.
 * Lange Pfade kürzen in der Mitte; die ausgelassenen Ordner stehen im Menü hinter „…“.
 */
export function EditorPath({ groupId, name, path }: Props): React.JSX.Element {
  const { t } = useTranslation('shell')
  const parts = path.split('/')
  const file = parts[parts.length - 1]
  const dirs = parts.slice(0, -1).map((label, i) => ({ label, path: parts.slice(0, i + 1).join('/') }))
  const hidden = dirs.length > MAX_DIRS ? dirs.slice(1, -2) : []
  const head = hidden.length ? dirs.slice(0, 1) : dirs
  const tail = hidden.length ? dirs.slice(-2) : []

  const openHidden = async (): Promise<void> => {
    const id = await showMenu(hidden.map((d) => ({ id: d.path, label: d.label })))
    if (id) revealInTree(groupId, id, true)
  }
  const folder = (d: { label: string; path: string }): React.JSX.Element => (
    <span key={d.path} className="crumb-part">
      <span className="crumb-sep">›</span>
      <button
        className="crumb link"
        title={t('header.revealFolder')}
        onClick={() => revealInTree(groupId, d.path, true)}
      >
        {d.label}
      </button>
    </span>
  )

  return (
    <nav className="editor-path" aria-label={path}>
      <button className="crumb link" onClick={() => revealInTree(groupId, '', true)}>
        {name}
      </button>
      {head.map(folder)}
      {hidden.length > 0 && (
        <span className="crumb-part fixed">
          <span className="crumb-sep">›</span>
          <button
            className="crumb link"
            title={hidden.map((d) => d.label).join(' › ')}
            onClick={() => void openHidden()}
          >
            …
          </button>
        </span>
      )}
      {tail.map(folder)}
      <span className="crumb-part fixed">
        <span className="crumb-sep">›</span>
        <button
          className="crumb link strong"
          title={t('header.revealFile')}
          onClick={() => revealInTree(groupId, path)}
        >
          {file}
        </button>
      </span>
    </nav>
  )
}
