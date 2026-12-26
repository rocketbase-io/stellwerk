// Wie lange Claude Code seine Transcripts behält (`cleanupPeriodDays` in Claudes `settings.json`).
// Danach lässt sich eine Session weder fortsetzen noch neu zusammenfassen; die Zeiten bleiben in stellwerk.

/** Claudes eigener Wert, wenn nichts eingestellt ist. */
export const CLAUDE_KEEP_DAYS = 30

/** Auswahl im Menü. Die erste Stufe ist Claudes Standard und entfernt den Eintrag wieder. */
export const KEEP_CHOICES = [CLAUDE_KEEP_DAYS, 90, 365, 1825] as const

const KEY = 'cleanupPeriodDays'
const MAX_DAYS = 36500

const valid = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_DAYS

/** Geltende Tage aus Claudes Einstellungen; Unbrauchbares zählt als Claudes Standard. */
export function keepDays(settings: Record<string, unknown> | null): number {
  const v = settings?.[KEY]
  return valid(v) ? v : CLAUDE_KEEP_DAYS
}

/**
 * Trägt die Tage ein. Claudes Standard löscht den Eintrag, statt ihn festzuschreiben.
 * Liefert true, wenn sich etwas geändert hat.
 */
export function setKeepDays(settings: Record<string, unknown>, days: number): boolean {
  if (!valid(days)) return false
  if (days === CLAUDE_KEEP_DAYS) {
    if (!(KEY in settings)) return false
    delete settings[KEY]
    return true
  }
  if (settings[KEY] === days) return false
  settings[KEY] = days
  return true
}
