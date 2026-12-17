import { useEffect, useReducer } from 'react'
import { autoInitials } from '@shared/project'
import type { ProjectLogo, TabGroup } from '@shared/types'

// Erkennungszeichen eines Projekts: Logo aus dem Projektordner, Emoji oder Kürzel (Wahl je Gruppe) – immer in der
// Projektfarbe (`data-pc`, CSS aus `shared/project.ts`). Logos sucht Main (`main/projectLogo.ts`); hier nur ein Cache
// je Gruppe, Ordner und gewählter Datei, damit Seitenleiste, Terminal-Leiste und Schild nicht jeweils neu fragen.

const logos = new Map<string, ProjectLogo | null>()
const pending = new Set<string>()
const listeners = new Set<() => void>()

const keyOf = (g: TabGroup): string => `${g.id}|${g.cwd}|${g.logo}`

/** Logo (neu) suchen; `fresh` umgeht auch den Cache in Main (z. B. beim Öffnen der Einstellungen). */
export async function refreshLogo(group: TabGroup, fresh = false): Promise<void> {
  const key = keyOf(group)
  if (pending.has(key)) return
  pending.add(key)
  try {
    logos.set(key, await window.stellwerk.projectLogo(group.id, group.logo, fresh))
  } catch {
    logos.set(key, null)
  } finally {
    pending.delete(key)
  }
  for (const fn of listeners) fn()
}

/** true, sobald das Logo dieser Gruppe gesucht wurde (gefunden oder nicht). */
export const logoChecked = (group: TabGroup): boolean => logos.has(keyOf(group))

/** Gefundenes Logo der Gruppe; null = keins, nicht gewählt oder noch nicht gesucht. */
export function useProjectLogo(group: TabGroup | null): ProjectLogo | null {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    listeners.add(rerender)
    return () => {
      listeners.delete(rerender)
    }
  }, [])
  const key = group ? keyOf(group) : null
  const wanted = group?.mark === 'logo'
  useEffect(() => {
    if (group && wanted && key && !logos.has(key)) void refreshLogo(group)
    // Nur bei anderem Ordner, Pfad oder Schalter neu suchen, nicht bei jedem neuen Gruppen-Objekt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, wanted])
  return group && wanted && key ? (logos.get(key) ?? null) : null
}

export type MarkSize = 'sm' | 'md' | 'lg'

/**
 * Symbol des Projekts. `preview` ersetzt Angaben der Gruppe (Einstellungen zeigen so den ungespeicherten Stand).
 */
export function ProjectMark({
  group,
  size = 'sm',
  preview,
}: {
  group: TabGroup
  size?: MarkSize
  preview?: Partial<Pick<TabGroup, 'name' | 'color' | 'mark' | 'emoji' | 'initials' | 'logo'>>
}): React.JSX.Element {
  const g = preview ? { ...group, ...preview } : group
  const logo = useProjectLogo(g)
  const cls = `pmark pmark-${size}`
  if (logo)
    return (
      <span className={`${cls} pmark-logo`} data-pc={g.color} aria-hidden="true">
        <img src={logo.src} alt="" draggable={false} />
      </span>
    )
  if (g.mark === 'emoji' && g.emoji)
    return (
      <span className={`${cls} pmark-emoji`} data-pc={g.color} aria-hidden="true">
        {g.emoji}
      </span>
    )
  const text = g.initials || autoInitials(g.name)
  return (
    <span
      className={`${cls} pmark-initials ${text.length > 2 ? 'long' : ''}`}
      data-pc={g.color}
      aria-hidden="true"
    >
      {text}
    </span>
  )
}
