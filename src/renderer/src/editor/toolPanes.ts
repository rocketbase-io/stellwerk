// Werkzeuge, die ihr Ergebnis im unteren Panel zeigen (Hierarchie, Verlauf …), melden hier, dass ihr Reiter
// sichtbar werden soll; die Editor-Sicht der Gruppe öffnet dann das Panel und wählt ihn.
type Listener = (groupId: string, pane: string) => void
const listeners = new Set<Listener>()

export function requestPane(groupId: string, pane: string): void {
  for (const l of listeners) l(groupId, pane)
}

/** Anfragen beobachten; gibt das Abmelden zurück. */
export function onPaneRequest(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** „Mit Branch vergleichen“ aus dem Editor: die Editor-Sicht zeigt die Auswahl der Branches. */
type BranchListener = (groupId: string, path: string) => void
const branchListeners = new Set<BranchListener>()

export function requestBranchCompare(groupId: string, path: string): void {
  for (const l of branchListeners) l(groupId, path)
}

export function onBranchCompare(l: BranchListener): () => void {
  branchListeners.add(l)
  return () => branchListeners.delete(l)
}
