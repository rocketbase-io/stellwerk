// Monaco lokal gebündelt (kein CDN). Worker über Vite `?worker`; CSP erlaubt dafür `worker-src 'self' blob:`.
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import { FONT_FAMILY, terminalTheme } from '../terminal/registry'
import type { ThemeMode } from '@shared/theme'
import { isDark, lookStyle, onSchemeChange, onStyleChange, themeId, themeMode } from '../appearance'
import { registerExtraLanguages } from './languages'

export { monaco }

// Makefile, TOML, .env, .zshrc, Dockerfile.* … erkennen (vor dem ersten Modell).
registerExtraLanguages(monaco)

// Astro, Vue, Svelte: eigene Sprachen, damit ihr Sprachserver zuständig ist; Färbung wie HTML (den Rest liefert der
// Server über semantische Tokens).
for (const [id, alias] of [
  ['astro', 'Astro'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
] as const) {
  monaco.languages.register({ id, extensions: [`.${id}`], aliases: [alias, id] })
  monaco.languages.onLanguage(id, () => {
    void import('monaco-editor/languages/definitions/html/html.js').then(({ conf, language }) => {
      monaco.languages.setMonarchTokensProvider(id, language)
      monaco.languages.setLanguageConfiguration(id, conf)
    })
  })
}

// Sprachen ohne eingebaute Färbung, aber mit Sprachserver (Färbung kommt dann als semantische Tokens).
for (const [id, alias, extensions] of [
  ['zig', 'Zig', ['.zig', '.zon']],
  ['haskell', 'Haskell', ['.hs', '.lhs']],
  ['ocaml', 'OCaml', ['.ml', '.mli']],
] as const)
  monaco.languages.register({ id, extensions: [...extensions], aliases: [alias, id] })

self.MonacoEnvironment = {
  getWorker(_id: string, label: string): Worker {
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    return new EditorWorker()
  },
}

// Ohne Projektkontext wäre jeder Import rot: nur Syntaxfehler zeigen, IntelliSense im File bleibt.
const ts = monaco.typescript
for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  d.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
  d.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    allowNonTsExtensions: true,
    esModuleInterop: true,
  })
}
monaco.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: true,
  trailingCommas: 'ignore',
})

const hex = (c: string | undefined): string => (c ?? '').replace('#', '')

/** Farben aus dem Erscheinungsbild (Gleisblau, Schiefer, Stahl) – in allen Stilen; den Grund setzt `themeData`. */
const CI_DARK_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#d9e6f2',
  'editorCursor.foreground': '#84d7f7',
  'editor.lineHighlightBackground': '#222b46',
  'editor.selectionBackground': '#3f79d666',
  'editor.inactiveSelectionBackground': '#3f79d633',
  'editor.selectionHighlightBackground': '#3f79d61f',
  'editor.wordHighlightBackground': '#3f79d61f',
  'editor.findMatchBackground': '#ffc53150',
  'editor.rangeHighlightBackground': '#3f79d61f',
  'list.activeSelectionBackground': '#3f79d640',
  'list.focusOutline': '#3f79d699',
  'editorBracketHighlight.foreground1': '#9fb0cc',
  'editorBracketHighlight.foreground2': '#b48cf0',
  'editorBracketHighlight.foreground3': '#84d7f7',
  'editorBracketHighlight.unexpectedBracket.foreground': '#ff4b4b',
  'editor.findMatchHighlightBackground': '#ffc53122',
  'editorLineNumber.foreground': '#7b8aa6',
  'editorLineNumber.activeForeground': '#9fb0cc',
  'editorIndentGuide.background1': '#222b46',
  'editorIndentGuide.activeBackground1': '#3a4866',
  'editorWhitespace.foreground': '#2c3753',
  'editorBracketMatch.background': '#3f79d62a',
  'editorBracketMatch.border': '#6b9bea',
  'editorGutter.modifiedBackground': '#ff7a3d',
  'editorGutter.addedBackground': '#2fb457',
  'editorGutter.deletedBackground': '#ff4b4b',
  'editorWidget.background': '#1f2840',
  'editorWidget.border': '#2c3753',
  // Kontextmenü im Editor (Rechtsklick) – sonst Monacos Grau.
  'menu.background': '#1f2840',
  'menu.foreground': '#d9e6f2',
  'menu.selectionBackground': '#3f79d640',
  'menu.selectionForeground': '#eef8fd',
  'menu.separatorBackground': '#2c3753',
  'menu.border': '#2c3753',
  // Inlay Hints (Parameternamen): zurückhaltend, wie Kommentare
  'editorInlayHint.foreground': '#7b8aa6',
  'editorInlayHint.background': '#7b8aa61a',
  'editorSuggestWidget.background': '#1f2840',
  'editorSuggestWidget.border': '#2c3753',
  'editorSuggestWidget.selectedBackground': '#27324a',
  'editorHoverWidget.background': '#1f2840',
  'editorHoverWidget.border': '#2c3753',
  'input.background': '#18203a',
  'input.border': '#2c3753',
  focusBorder: '#3f79d6',
  'scrollbarSlider.background': '#3a486699',
  'scrollbarSlider.hoverBackground': '#46567a',
  'scrollbarSlider.activeBackground': '#5f6f8f',
  'minimapSlider.background': '#3a486666',
  'diffEditor.insertedTextBackground': '#3ee06b38',
  'diffEditor.removedTextBackground': '#ff4b4b40',
  'diffEditor.insertedLineBackground': '#3ee06b1a',
  'diffEditor.removedLineBackground': '#ff4b4b1f',
  'diffEditor.diagonalFill': '#2c375366',
}

const CI_LIGHT_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#131b2d',
  'editorCursor.foreground': '#3f79d6',
  'editor.lineHighlightBackground': '#e6eff7',
  'editor.selectionBackground': '#3f79d640',
  'editor.inactiveSelectionBackground': '#3f79d624',
  'editor.selectionHighlightBackground': '#3f79d614',
  'editor.wordHighlightBackground': '#3f79d614',
  'editor.findMatchBackground': '#ffc53166',
  'editor.rangeHighlightBackground': '#3f79d614',
  'list.activeSelectionBackground': '#3f79d626',
  'list.focusOutline': '#3f79d699',
  'editorBracketHighlight.foreground1': '#2b3650',
  'editorBracketHighlight.foreground2': '#7d3fc7',
  'editorBracketHighlight.foreground3': '#17739a',
  'editorBracketHighlight.unexpectedBracket.foreground': '#d92d2d',
  'editor.findMatchHighlightBackground': '#ffc5312e',
  'editorLineNumber.foreground': '#5f6f8f',
  'editorLineNumber.activeForeground': '#131b2d',
  'editorIndentGuide.background1': '#e8f1f7',
  'editorIndentGuide.activeBackground1': '#d5e3ee',
  'editorWhitespace.foreground': '#d5e3ee',
  'editorBracketMatch.background': '#3f79d61a',
  'editorBracketMatch.border': '#3f79d6',
  'editorGutter.modifiedBackground': '#b04512',
  'editorGutter.addedBackground': '#12924a',
  'editorGutter.deletedBackground': '#d92d2d',
  'editorWidget.background': '#ffffff',
  'editorWidget.border': '#d5e3ee',
  'menu.background': '#ffffff',
  'menu.foreground': '#131b2d',
  'menu.selectionBackground': '#3f79d626',
  'menu.selectionForeground': '#0b1120',
  'menu.separatorBackground': '#d5e3ee',
  'menu.border': '#d5e3ee',
  'editorInlayHint.foreground': '#46567a',
  'editorInlayHint.background': '#7b8aa61a',
  'editorSuggestWidget.background': '#ffffff',
  'editorSuggestWidget.border': '#d5e3ee',
  'editorSuggestWidget.selectedBackground': '#dbe7f5',
  'editorHoverWidget.background': '#ffffff',
  'editorHoverWidget.border': '#d5e3ee',
  'input.background': '#ffffff',
  'input.border': '#d5e3ee',
  focusBorder: '#3f79d6',
  'scrollbarSlider.background': '#d5e3ee99',
  'scrollbarSlider.hoverBackground': '#b8c4d4',
  'scrollbarSlider.activeBackground': '#7b8aa6',
  'minimapSlider.background': '#d5e3ee66',
  'diffEditor.insertedTextBackground': '#12924a33',
  'diffEditor.removedTextBackground': '#d92d2d33',
  'diffEditor.insertedLineBackground': '#12924a17',
  'diffEditor.removedLineBackground': '#d92d2d17',
  'diffEditor.diagonalFill': '#d5e3ee66',
}

/** Monaco-Farben eines Plugin-Themes: aus seinen Flächen abgeleitet, einzelne darf es selbst setzen. */
function pluginColors({ colors: c, editor }: ThemeMode): monaco.editor.IColors {
  return {
    'editor.foreground': c.text,
    'editorCursor.foreground': c.accent,
    'editor.lineHighlightBackground': c['bg-hover'],
    'editor.selectionBackground': `${c.accent}66`,
    'editor.inactiveSelectionBackground': `${c.accent}33`,
    'editor.selectionHighlightBackground': `${c.accent}1f`,
    'editor.wordHighlightBackground': `${c.accent}1f`,
    'editor.rangeHighlightBackground': `${c.accent}1f`,
    'list.activeSelectionBackground': `${c.accent}40`,
    'list.focusOutline': `${c.accent}99`,
    'editorBracketHighlight.foreground1': c.muted,
    'editorBracketHighlight.foreground2': c.magenta,
    'editorBracketHighlight.foreground3': c.cyan,
    'editorLineNumber.foreground': c.faint,
    'editorLineNumber.activeForeground': c.muted,
    'editorIndentGuide.background1': c.line,
    'editorIndentGuide.activeBackground1': c.faint,
    'editorWhitespace.foreground': c.line,
    'editorBracketMatch.background': `${c.accent}2a`,
    'editorBracketMatch.border': c.accent,
    'editorWidget.background': c['bg-pop'],
    'editorWidget.border': c.line,
    'menu.background': c['bg-pop'],
    'menu.foreground': c.text,
    'menu.selectionBackground': `${c.accent}40`,
    'menu.selectionForeground': c.text,
    'menu.separatorBackground': c.line,
    'menu.border': c.line,
    'editorInlayHint.foreground': c.faint,
    'editorInlayHint.background': `${c.faint}1a`,
    'editorSuggestWidget.background': c['bg-pop'],
    'editorSuggestWidget.border': c.line,
    'editorSuggestWidget.selectedBackground': c['bg-active'],
    'editorHoverWidget.background': c['bg-pop'],
    'editorHoverWidget.border': c.line,
    'input.background': c.bg,
    'input.border': c.line,
    focusBorder: c.accent,
    'scrollbarSlider.background': `${c.faint}66`,
    'scrollbarSlider.hoverBackground': `${c.faint}99`,
    'scrollbarSlider.activeBackground': c.faint,
    'minimapSlider.background': `${c.faint}44`,
    'diffEditor.diagonalFill': `${c.line}66`,
    ...editor,
  }
}

/** Themes aus den Terminalfarben – damit der Wechsel Terminal ⇄ Editor keinen Bruch hat. */
function themeData(dark: boolean): monaco.editor.IStandaloneThemeData {
  const t = terminalTheme(dark)
  // Grund wie das Terminal (Fläche des Stils), sonst überall dieselben Farben.
  const bg = t.background!
  const plugin = themeMode(dark)
  const colors = {
    ...(dark ? CI_DARK_COLORS : CI_LIGHT_COLORS),
    ...(plugin ? pluginColors(plugin) : {}),
    'editor.lineHighlightBorder': '#00000000',
    'scrollbar.shadow': '#00000000',
    'editor.background': bg,
    'editorGutter.background': bg,
    'minimap.background': bg,
  }
  return {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: hex(t.foreground) },
      { token: 'comment', foreground: hex(t.brightBlack), fontStyle: 'italic' },
      { token: 'keyword', foreground: hex(t.magenta) },
      { token: 'keyword.flow', foreground: hex(t.magenta) },
      { token: 'storage', foreground: hex(t.magenta) },
      { token: 'string', foreground: hex(t.brightYellow) },
      { token: 'string.escape', foreground: hex(t.yellow) },
      { token: 'regexp', foreground: hex(t.red) },
      { token: 'number', foreground: hex(t.yellow) },
      { token: 'number.hex', foreground: hex(t.yellow) },
      { token: 'number.float', foreground: hex(t.yellow) },
      { token: 'constant', foreground: hex(t.yellow) },
      { token: 'type', foreground: hex(t.cyan) },
      { token: 'type.identifier', foreground: hex(t.cyan) },
      { token: 'identifier', foreground: hex(t.foreground) },
      { token: 'function', foreground: hex(t.brightBlue) },
      // Semantische Tokens der Sprachserver (Typ des Bezeichners, nicht nur seine Schreibweise) – wie in IntelliJ:
      // Typen türkis, Methoden blau, Felder violett, Konstanten/Enum-Werte gelb, Annotationen gelb.
      { token: 'class', foreground: hex(t.cyan) },
      { token: 'interface', foreground: hex(t.cyan) },
      { token: 'enum', foreground: hex(t.cyan) },
      { token: 'struct', foreground: hex(t.cyan) },
      { token: 'record', foreground: hex(t.cyan) },
      { token: 'recordComponent', foreground: hex(t.brightMagenta) },
      { token: 'annotationMember', foreground: hex(t.foreground) },
      { token: 'modifier', foreground: hex(t.magenta) },
      { token: 'typeParameter', foreground: hex(t.cyan) },
      { token: 'namespace', foreground: hex(t.foreground) },
      { token: 'method', foreground: hex(t.brightBlue) },
      { token: 'property', foreground: hex(t.brightMagenta) },
      { token: 'enumMember', foreground: hex(t.yellow) },
      { token: 'parameter', foreground: hex(t.foreground) },
      { token: 'annotation', foreground: hex(t.yellow) },
      { token: 'decorator', foreground: hex(t.yellow) },
      { token: 'delimiter', foreground: plugin ? hex(plugin.colors.muted) : dark ? '7b8aa6' : '46567a' },
      {
        token: 'delimiter.bracket',
        foreground: plugin ? hex(plugin.colors['text-soft']) : dark ? '9fb0cc' : '2b3650',
      },
      { token: 'tag', foreground: hex(t.blue) },
      { token: 'attribute.name', foreground: hex(t.cyan) },
      { token: 'attribute.value', foreground: hex(t.brightYellow) },
      { token: 'attribute.value.number', foreground: hex(t.yellow) },
      { token: 'attribute.value.unit', foreground: hex(t.yellow) },
      { token: 'keyword.json', foreground: hex(t.yellow) },
      { token: 'key', foreground: hex(t.brightBlue) },
      { token: 'string.key.json', foreground: hex(t.brightBlue) },
      { token: 'string.value.json', foreground: hex(t.brightYellow) },
      { token: 'variable', foreground: hex(t.foreground) },
      { token: 'variable.predefined', foreground: hex(t.cyan) },
      { token: 'markup.heading', foreground: hex(t.brightBlue), fontStyle: 'bold' },
      { token: 'keyword.md', foreground: hex(t.brightBlue), fontStyle: 'bold' },
      { token: 'emphasis', fontStyle: 'italic' },
      { token: 'strong', fontStyle: 'bold' },
    ],
    colors,
  }
}

/** Theme je Stil und Modus, beim ersten Gebrauch definiert (Farben hängen vom Stil ab). */
const defined = new Set<string>()
const themeName = (dark = isDark()): string => {
  // Monaco erlaubt in Namen nur Buchstaben, Ziffern und Bindestriche.
  const theme = themeId()?.replace(/[^a-z0-9]+/gi, '-')
  const name = `stellwerk-${lookStyle()}${theme ? `-${theme}` : ''}${dark ? '' : '-light'}`
  if (!defined.has(name)) {
    monaco.editor.defineTheme(name, themeData(dark))
    defined.add(name)
  }
  return name
}
/** Theme neu aufbauen (Fläche und Farben ändern sich mit Stil und Modus). */
function refreshTheme(): void {
  defined.clear()
  monaco.editor.setTheme(themeName())
}
// Erst messen, wenn appearance.ts die Variablen umgestellt hat (dort ebenfalls per requestAnimationFrame).
const later = (): void => {
  requestAnimationFrame(() => requestAnimationFrame(refreshTheme))
}
onSchemeChange(later)
onStyleChange(later)
window.stellwerk.onLook(later)

export const EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  // Getter: beim Erzeugen eines Editors (Spread) den aktuellen Stil lesen.
  get theme() {
    return themeName()
  },
  fontFamily: FONT_FAMILY,
  fontLigatures: false,
  lineHeight: 1.55,
  automaticLayout: true,
  minimap: { enabled: true, renderCharacters: false, maxColumn: 80, scale: 1 },
  scrollBeyondLastLine: false,
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  cursorStyle: 'line',
  cursorWidth: 2,
  renderLineHighlight: 'all',
  bracketPairColorization: { enabled: true },
  guides: { indentation: true, bracketPairs: false },
  padding: { top: 10, bottom: 10 },
  stickyScroll: { enabled: true },
  fixedOverflowWidgets: true,
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
  overviewRulerBorder: false,
  // Kürzel wie ⌘P/⌘E/⌘S gehören stellwerk (Anwendungsmenü), nicht Monacos eigener Befehlspalette.
  contextmenu: true,
  // Vervollständigung wie in IntelliJ: Member zuerst, Vorlagen (Postfix `for`, `null` …) unten, Auswahl in der
  // Liste mit Vorschau im Text, nahe Bezeichner bevorzugt.
  snippetSuggestions: 'bottom',
  suggestSelection: 'first',
  suggest: { preview: true, localityBonus: true, showStatusBar: true, insertMode: 'insert' },
  // Färbung aus den Sprachservern (Java, TypeScript) über der Syntaxfärbung.
  'semanticHighlighting.enabled': true,
}

// Nur in der Entwicklung: Zugriff für Tests über die Dev-Hooks (`js:`-Befehle).
if (import.meta.env.DEV) (window as unknown as { __monaco: typeof monaco }).__monaco = monaco
