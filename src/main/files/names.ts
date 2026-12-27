// Namen, die Windows nicht anlegen kann oder anders versteht als geschrieben. Rein, damit es auf jedem System testbar ist.

// Gerätenamen gelten auch mit Endung (`NUL.txt`) und in jedem Ordner.
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\..*)?$/i

/**
 * true, wenn ein Datei- oder Ordnername unter Windows nicht geht: verbotene Zeichen (`\ / : * ? " < > |`,
 * Steuerzeichen), Gerätenamen (CON, NUL, COM1 …) oder Punkt/Leerzeichen am Ende (schneidet Windows still ab – der
 * Name wäre danach ein anderer als geprüft).
 */
export function winNameProblem(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name) || RESERVED.test(name)
}

/** Zeichen, die cmd.exe auswertet, wenn ein Argument ohne Anführungszeichen bei einer `.cmd`/`.bat` ankommt. */
const CMD_META = /[&|<>^%"!\r\n]/

/**
 * true, wenn der Text gefahrlos als Argument an eine `.cmd`/`.bat` gehen kann, die aus PowerShell gestartet wird
 * (npm, npx, pnpm, mvnw.cmd, gradlew.bat). PowerShell reicht ein Argument ohne Leerzeichen ungequotet weiter, und
 * cmd.exe läse `a&calc` dann als zwei Befehle.
 */
export const cmdSafe = (arg: string): boolean => !CMD_META.test(arg)
