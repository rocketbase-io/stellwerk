import type { ToolKind } from '@shared/types'

const TOOLS: ReadonlySet<string> = new Set(['claude', 'codex', 'gemini', 'aider', 'opencode'])
const INTERPRETERS = /^(node|bun|deno|python[\d.]*|ruby)$/

function base(token: string): string {
  const name = token.split('/').pop() ?? token
  return name.replace(/\.(m?js|cjs|ts|py)$/, '').toLowerCase()
}

/** Erkennt ein KI-CLI anhand der Kommandozeile eines Prozesses. */
export function detectTool(args: string): ToolKind {
  const tokens = args.trim().split(/\s+/)
  if (tokens.length === 0 || !tokens[0]) return 'none'
  let name = base(tokens[0])
  if (INTERPRETERS.test(name)) {
    // z. B. `node /…/bin/codex.js` oder `python /…/bin/aider`
    const script = tokens.slice(1).find((t) => !t.startsWith('-'))
    if (!script) return 'none'
    if (script.includes('@anthropic-ai/claude-code')) return 'claude'
    name = base(script)
  }
  return TOOLS.has(name) ? (name as ToolKind) : 'none'
}
