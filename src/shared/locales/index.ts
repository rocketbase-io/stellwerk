/// <reference types="vite/types/importMeta.d.ts" />
// Texte der Oberfläche: eine Datei je Sprache, `<sprache>.json` (`de`, `pt-BR`, `zh-Hans`), oberste Ebene = Bereich.
// Neue Sprache: nur die Datei anlegen – sie wird beim Build gefunden und steht dann im Menü. Was fehlt, erscheint auf
// Englisch; `test/locales.test.ts` meldet fehlende Schlüssel und falsche Platzhalter. Englisch ist die Referenz:
// `i18next.d.ts` leitet die Schlüssel daraus ab.

import en from './en.json'

/**
 * Bereiche: `common` (Zeiten, Zahlen, gemeinsame Wörter), `shell` (Seitenleiste, Kopfzeile, Statusleiste, Toasts,
 * Startdialog), `editor` (Editor-Sicht, Dateizugriff), `git` (Git-Sicht, git im Main), `time` (Zeiterfassung,
 * Projekt-Sicht), `app` (Menü, Dialoge, Benachrichtigungen im Main), `claude` (Texte, die Claude liest: Hook, Prompts),
 * `plugins` (Plugin-Verwaltung und Plugin-Ansichten; eigene Texte bringen Plugins selbst mit, siehe `main/plugins/`),
 * `remote` (Geräte im lokalen Netz: Kopplung, entfernte Tabs).
 */
export type Texts = typeof en
export const NAMESPACES = Object.keys(en) as (keyof Texts)[]

const files = import.meta.glob<Texts>('./*.json', { eager: true, import: 'default' })

type Node = { [key: string]: string | Node }

/**
 * Romanische Sprachen haben neben `one`/`other` die Form `many` (ganze Millionen). Ohne sie nähme i18next dafür den
 * englischen Text; sie entsteht deshalb aus `other`, wenn die Datei sie nicht selbst angibt.
 */
function withMany(node: Node): Node {
  const out: Node = {}
  for (const [k, v] of Object.entries(node)) {
    out[k] = typeof v === 'string' ? v : withMany(v)
    const many = k.replace(/_other$/, '_many')
    if (many !== k && !(many in node)) out[many] = v
  }
  return out
}

export const resources: Record<string, Texts> = Object.fromEntries(
  Object.entries(files)
    .map(([path, texts]): [string, Texts] => [path.slice(2, -'.json'.length), texts])
    .map(([lang, texts]) => [
      lang,
      new Intl.PluralRules(lang).resolvedOptions().pluralCategories.includes('many')
        ? (withMany(texts) as Texts)
        : texts,
    ]),
)
