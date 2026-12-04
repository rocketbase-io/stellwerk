import type { ClaudeInfo, TabState } from './types'

export function folderName(cwd: string, home: string): string {
  if (cwd === home) return '~'
  return cwd.split('/').filter(Boolean).pop() ?? cwd
}

function claudeLabel(c: ClaudeInfo): string | null {
  return c.nameIsAuto ? (c.title ?? c.name) : (c.name ?? c.title)
}

/** Anzeigename: eigener Name > Claude-Name (manuell) > KI-Titel > Claude-Name (auto) > Ordner */
export function tabName(t: Pick<TabState, 'customName' | 'claude' | 'cwd'>, home: string): string {
  return t.customName ?? (t.claude ? claudeLabel(t.claude) : null) ?? folderName(t.cwd, home)
}
