// SQL-Schlüsselwörter und Postgres-Funktionen als Vorschläge – immer da, auch ohne Datenbank. Tabellen und Spalten
// liefert der Postgres Language Server (wenn eine Verbindung erkannt wurde); seine Vorschläge stehen vorne.
import { language } from 'monaco-editor/languages/definitions/pgsql/pgsql.js'
import { monaco } from '../monaco'

let done = false

export function registerSqlKeywords(): void {
  if (done) return
  done = true
  const keywords = [...new Set(language.keywords.map((k) => k.toUpperCase()))]
  const functions = [...new Set(language.builtinFunctions.map((f) => f.toLowerCase()))]
  for (const lang of ['sql', 'pgsql'])
    monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position)
        if (!word.word) return { suggestions: [] }
        const range = new monaco.Range(
          position.lineNumber,
          word.startColumn,
          position.lineNumber,
          word.endColumn,
        )
        const prefix = word.word.toLowerCase()
        const kw = keywords
          .filter((k) => k.toLowerCase().startsWith(prefix))
          .map((k) => ({
            label: k,
            kind: monaco.languages.CompletionItemKind.Keyword,
            insertText: word.word === word.word.toLowerCase() ? k.toLowerCase() : k,
            range,
            sortText: `~1${k}`,
          }))
        const fn = functions
          .filter((f) => f.startsWith(prefix))
          .map((f) => ({
            label: `${f}()`,
            kind: monaco.languages.CompletionItemKind.Function,
            insertText: `${f}($0)`,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: `~2${f}`,
          }))
        return { suggestions: [...kw, ...fn] }
      },
    })
}
