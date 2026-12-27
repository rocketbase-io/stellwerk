// Rückfragen und Ordnerauswahl: Main fragt, der Renderer zeigt sie im Aussehen der App (`renderer/dialogs/`).

import type { HostRef } from './host'
import type { MenuItem } from './menu'

export interface DialogButton {
  id: string
  label: string
  /** `primary` hebt hervor, `danger` färbt rot (löschen, verwerfen). */
  role?: 'primary' | 'danger'
}

export interface AskOptions {
  kind: 'question' | 'warning' | 'error' | 'info'
  message: string
  detail?: string
  /** Von links nach rechts; der letzte steht unten rechts. */
  buttons: DialogButton[]
  /** Antwort bei Esc, Klick daneben oder geschlossenem Fenster. */
  cancel: string
  /** Knopf mit Fokus (↩); ohne Angabe der hervorgehobene, sonst `cancel`. */
  focus?: string
}

export interface FolderOptions {
  title: string
  /** Beschriftung des Knopfs, z. B. „Öffnen“. */
  ok: string
  /** Startet in diesem Ordner; null = mit den Vorschlägen. */
  start: string | null
  /** Ordner auf diesem Host statt auf diesem Rechner (`shared/host.ts`). */
  host?: HostRef
}

/** Hosts, die dieser Rechner schon kennt, als Vorschläge. */
export interface HostChoices {
  /** Ziele aus `~/.ssh/config`. */
  ssh: string[]
  /** Laufende Container des lokalen Docker. */
  containers: { name: string; image: string }[]
  /** WSL-Distributionen (nur Windows). */
  wsl: string[]
}

export interface HostPickOptions {
  title: string
  choices: HostChoices
}

export type DialogRequest = { id: number } & (
  | { type: 'ask'; options: AskOptions }
  | { type: 'folder'; options: FolderOptions }
  | { type: 'host'; options: HostPickOptions }
  | { type: 'menu'; items: MenuItem[] }
)

/** Woran ein Ordner als Projekt erkannt wurde. */
export type ProjectKind = 'git' | 'node' | 'java' | 'rust' | 'go' | 'python' | 'php'

export interface BrowseEntry {
  name: string
  path: string
  project: ProjectKind | null
}

export interface BrowseListing {
  /** Aufgelöster Ordner (ohne `~`). */
  path: string
  parent: string | null
  entries: BrowseEntry[]
  error: 'missing' | 'denied' | null
}

export interface BrowseStart {
  home: string
  /** Ordner, in denen schon Projekte liegen. */
  places: string[]
  /** Laufwerke unter Windows (`C:\\`, `D:\\`); die Ordnerauswahl zeigt sie als Orte. */
  drives?: string[]
  /** Projekte zum direkten Öffnen; `open` = ist schon eine Gruppe. */
  suggestions: (BrowseEntry & { open: boolean })[]
}
