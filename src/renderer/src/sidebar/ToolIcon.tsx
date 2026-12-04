import type { ToolKind } from '@shared/types'

const GLYPH: Record<ToolKind, string> = {
  claude: '✳',
  codex: '◎',
  gemini: '✦',
  aider: '◆',
  opencode: '▣',
  none: '›',
}

const LABEL: Record<ToolKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  aider: 'Aider',
  opencode: 'opencode',
  none: 'Shell',
}

export function ToolIcon({ tool }: { tool: ToolKind }): React.JSX.Element {
  return (
    <span className={`tool-icon tool-${tool}`} title={LABEL[tool]}>
      {GLYPH[tool]}
    </span>
  )
}
