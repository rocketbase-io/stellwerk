// Texte je Sprache und Namespace. Neue Sprache: Ordner mit denselben Dateien anlegen und hier eintragen.
// Englisch ist die Referenz: `i18next.d.ts` leitet die Schlüssel daraus ab.

import deApp from './de/app.json'
import deClaude from './de/claude.json'
import deCommon from './de/common.json'
import deEditor from './de/editor.json'
import deGit from './de/git.json'
import dePlugins from './de/plugins.json'
import deRemote from './de/remote.json'
import deShell from './de/shell.json'
import deTime from './de/time.json'
import enApp from './en/app.json'
import enClaude from './en/claude.json'
import enCommon from './en/common.json'
import enEditor from './en/editor.json'
import enGit from './en/git.json'
import enPlugins from './en/plugins.json'
import enRemote from './en/remote.json'
import enShell from './en/shell.json'
import enTime from './en/time.json'

/**
 * Bereiche: `common` (Zeiten, Zahlen, gemeinsame Wörter), `shell` (Seitenleiste, Kopfzeile, Statusleiste, Toasts,
 * Startdialog), `editor` (Editor-Sicht, Dateizugriff), `git` (Git-Sicht, git im Main), `time` (Zeiterfassung,
 * Projekt-Sicht), `app` (Menü, Dialoge, Benachrichtigungen im Main), `claude` (Texte, die Claude liest: Hook, Prompts),
 * `plugins` (Plugin-Verwaltung und Plugin-Ansichten; eigene Texte bringen Plugins selbst mit, siehe `main/plugins/`),
 * `remote` (Geräte im lokalen Netz: Kopplung, entfernte Tabs).
 */
export const NAMESPACES = [
  'common',
  'shell',
  'editor',
  'git',
  'time',
  'app',
  'claude',
  'plugins',
  'remote',
] as const

export const resources = {
  en: {
    common: enCommon,
    shell: enShell,
    editor: enEditor,
    git: enGit,
    time: enTime,
    app: enApp,
    claude: enClaude,
    plugins: enPlugins,
    remote: enRemote,
  },
  de: {
    common: deCommon,
    shell: deShell,
    editor: deEditor,
    git: deGit,
    time: deTime,
    app: deApp,
    claude: deClaude,
    plugins: dePlugins,
    remote: deRemote,
  },
}
