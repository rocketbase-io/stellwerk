import { homedir } from 'node:os'
import { join } from 'node:path'

// Alle Pfade zu Claudes internen Dateien an einer Stelle.
// Diese Dateien sind nicht dokumentiert und können sich ändern.
export const claudeDir = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
export const claudeJson = (): string =>
  process.env.CLAUDE_CONFIG_DIR
    ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(homedir(), '.claude.json')
export const sessionsDir = (): string => join(claudeDir(), 'sessions')
export const projectsDir = (): string => join(claudeDir(), 'projects')
