// Zuerst: alte Einstellungen übernehmen, bevor andere Module sie beim Laden lesen.
import './legacyStorage'

/**
 * Monaco liest seine Texte (Suchfeld, Vorschau, Befehle) schon beim Laden des Moduls. Deshalb erst die Sprache, dann
 * der Rest der App.
 */
async function start(): Promise<void> {
  const lang = await window.stellwerk.getLook().then(
    (l) => l.lang,
    () => 'en',
  )
  if (lang === 'de') await import('monaco-editor/nls/lang/de.js')
  await import('./boot')
}
void start()
