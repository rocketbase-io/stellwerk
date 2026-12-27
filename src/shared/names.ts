import type { ClaudeInfo, TabState } from './types'
import { baseName, samePath } from './paths'

export function folderName(cwd: string, home: string): string {
  if (cwd === home || (home && samePath(cwd, home))) return '~'
  return baseName(cwd)
}

function claudeLabel(c: ClaudeInfo): string | null {
  return c.nameIsAuto ? (c.title ?? c.name) : (c.name ?? c.title)
}

/** Anzeigename: eigener Name > Claude-Name (manuell) > KI-Titel > Claude-Name (auto) > Ordner */
export function tabName(t: Pick<TabState, 'customName' | 'claude' | 'cwd'>, home: string): string {
  return t.customName ?? (t.claude ? claudeLabel(t.claude) : null) ?? folderName(t.cwd, home)
}

/** Feste Angaben zum System, die der Preload dem Renderer als `window.stellwerkEnv` gibt. */
export interface StellwerkEnv {
  platform: string
  /** Build-Nummer von Windows (`22631`), sonst 0. */
  winBuild: number
}

/** `10.0.22631` → 22631; 0, wenn die Angabe fehlt. */
export function winBuildNumber(version: string): number {
  const n = Number(version.split('.')[2])
  return Number.isInteger(n) && n > 0 ? n : 0
}
