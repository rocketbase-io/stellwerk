import type { GitBranch, GitOverview, GitRemoteBranch } from '@shared/types'

export interface BranchSection {
  id: 'recent' | 'local' | 'remote'
  items: (GitBranch | GitRemoteBranch)[]
}

/**
 * Abschnitte des Branch-Popups. Mit Suche zählen alle Wörter (in beliebiger Reihenfolge), und „Zuletzt“ entfällt –
 * sonst stünde jeder Treffer doppelt da.
 */
export function branchSections(
  o: Pick<GitOverview, 'branches' | 'remoteBranches' | 'recent'>,
  query: string,
): BranchSection[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = (b: { name: string }): boolean => words.every((w) => b.name.toLowerCase().includes(w))
  const recent = words.length
    ? []
    : o.recent.flatMap((n) => {
        const b = o.branches.find((x) => x.name === n)
        return b ? [b] : []
      })
  const sections: BranchSection[] = [
    { id: 'recent', items: recent },
    { id: 'local', items: o.branches.filter((b) => hit(b) && !recent.includes(b)) },
    { id: 'remote', items: o.remoteBranches.filter(hit) },
  ]
  return sections.filter((s) => s.items.length > 0)
}
