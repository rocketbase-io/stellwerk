// Zuerst: alte Einstellungen übernehmen, bevor andere Module sie beim Laden lesen.
import './legacyStorage'

/** Alle Sprachen, die Monaco mitbringt; geladen wird nur die eine. */
const MONACO = import.meta.glob('../../../node_modules/monaco-editor/esm/vs/nls/lang/*.js')

/** Monaco benennt Chinesisch nach der Region (`zh-cn`), sonst `es` oder `pt-br`. */
function monacoTexts(lang: string): (() => Promise<unknown>) | undefined {
  const full = lang.toLowerCase().replace('zh-hans', 'zh-cn').replace('zh-hant', 'zh-tw')
  const find = (name: string): (() => Promise<unknown>) | undefined =>
    Object.entries(MONACO).find(([path]) => path.endsWith(`/${name}.js`))?.[1]
  return find(full) ?? find(full.split('-')[0])
}

/**
 * Monaco liest seine Texte (Suchfeld, Vorschau, Befehle) schon beim Laden des Moduls. Deshalb erst die Sprache, dann
 * der Rest der App.
 */
async function start(): Promise<void> {
  const lang = await window.stellwerk.getLook().then(
    (l) => l.lang,
    () => 'en',
  )
  await monacoTexts(lang)?.()
  await import('./boot')
}
void start()
