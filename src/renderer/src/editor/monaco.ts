// Monaco lokal gebündelt (kein CDN). Worker über Vite `?worker`; CSP erlaubt dafür `worker-src 'self' blob:`.
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import { FONT_FAMILY, terminalTheme } from '../terminal/registry'
import { isDark, lookStyle, onSchemeChange, onStyleChange, surfaceBackground } from '../appearance'
import { registerExtraLanguages } from './languages'

export { monaco }

// Makefile, TOML, .env, .zshrc, Dockerfile.* … erkennen (vor dem ersten Modell).
registerExtraLanguages(monaco)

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

const DARK_COLORS: monaco.editor.IColors = {
  'editor.background': '#0b0e0c',
  'editor.foreground': '#cdd6c9',
  'editorCursor.foreground': '#7dff9b',
  'editor.lineHighlightBackground': '#111713',
  'editor.lineHighlightBorder': '#00000000',
  'editor.selectionBackground': '#7dff9b33',
  'editor.inactiveSelectionBackground': '#7dff9b1a',
  'editor.selectionHighlightBackground': '#7dff9b14',
  'editor.wordHighlightBackground': '#7dff9b14',
  'editor.findMatchBackground': '#ffc35a55',
  'editor.findMatchHighlightBackground': '#ffc35a26',
  'editorLineNumber.foreground': '#2f3933',
  'editorLineNumber.activeForeground': '#6f7d73',
  'editorIndentGuide.background1': '#161d18',
  'editorIndentGuide.activeBackground1': '#2a352d',
  'editorWhitespace.foreground': '#1e2721',
  'editorBracketMatch.background': '#7dff9b1a',
  'editorBracketMatch.border': '#3f8f55',
  'editorGutter.background': '#0b0e0c',
  'editorGutter.modifiedBackground': '#ffc35a',
  'editorGutter.addedBackground': '#3f8f55',
  'editorGutter.deletedBackground': '#ff6b5e',
  'editorWidget.background': '#0e1210',
  'editorWidget.border': '#1e2721',
  'editorSuggestWidget.background': '#0e1210',
  'editorSuggestWidget.border': '#1e2721',
  'editorSuggestWidget.selectedBackground': '#18211b',
  'editorHoverWidget.background': '#0e1210',
  'editorHoverWidget.border': '#1e2721',
  'input.background': '#0b0e0c',
  'input.border': '#1e2721',
  focusBorder: '#3f8f55',
  'scrollbar.shadow': '#00000000',
  'scrollbarSlider.background': '#1e272199',
  'scrollbarSlider.hoverBackground': '#2a352d',
  'scrollbarSlider.activeBackground': '#3c4740',
  'minimap.background': '#0b0e0c',
  'minimapSlider.background': '#1e272166',
  'diffEditor.insertedTextBackground': '#7dff9b1f',
  'diffEditor.removedTextBackground': '#ff6b5e24',
  'diffEditor.insertedLineBackground': '#7dff9b0f',
  'diffEditor.removedLineBackground': '#ff6b5e12',
  'diffEditor.diagonalFill': '#1e272166',
}

const LIGHT_COLORS: monaco.editor.IColors = {
  'editor.background': '#f8f9f6',
  'editor.foreground': '#18211b',
  'editorCursor.foreground': '#157a36',
  'editor.lineHighlightBackground': '#eef2ec',
  'editor.lineHighlightBorder': '#00000000',
  'editor.selectionBackground': '#1e964633',
  'editor.inactiveSelectionBackground': '#1e96461a',
  'editor.selectionHighlightBackground': '#1e964614',
  'editor.wordHighlightBackground': '#1e964614',
  'editor.findMatchBackground': '#d6900055',
  'editor.findMatchHighlightBackground': '#d6900026',
  'editorLineNumber.foreground': '#929d95',
  'editorLineNumber.activeForeground': '#435047',
  'editorIndentGuide.background1': '#e3e8e1',
  'editorIndentGuide.activeBackground1': '#c3ccc4',
  'editorWhitespace.foreground': '#d4dcd3',
  'editorBracketMatch.background': '#1e96461a',
  'editorBracketMatch.border': '#6aa77c',
  'editorGutter.background': '#f8f9f6',
  'editorGutter.modifiedBackground': '#d69000',
  'editorGutter.addedBackground': '#6aa77c',
  'editorGutter.deletedBackground': '#c4342a',
  'editorWidget.background': '#ffffff',
  'editorWidget.border': '#d4dcd3',
  'editorSuggestWidget.background': '#ffffff',
  'editorSuggestWidget.border': '#d4dcd3',
  'editorSuggestWidget.selectedBackground': '#dae4d9',
  'editorHoverWidget.background': '#ffffff',
  'editorHoverWidget.border': '#d4dcd3',
  'input.background': '#ffffff',
  'input.border': '#d4dcd3',
  focusBorder: '#6aa77c',
  'scrollbar.shadow': '#00000000',
  'scrollbarSlider.background': '#c3ccc499',
  'scrollbarSlider.hoverBackground': '#b3bdb5',
  'scrollbarSlider.activeBackground': '#9ba69e',
  'minimap.background': '#f8f9f6',
  'minimapSlider.background': '#c3ccc466',
  'diffEditor.insertedTextBackground': '#1e96461f',
  'diffEditor.removedTextBackground': '#d23c3224',
  'diffEditor.insertedLineBackground': '#1e96460f',
  'diffEditor.removedLineBackground': '#d23c3212',
  'diffEditor.diagonalFill': '#c3ccc466',
}

/** Classic: Bedienfarben aus dem Erscheinungsbild (Gleisblau, Schiefer, Stahl) statt Grün. */
const CLASSIC_DARK_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#d9e6f2',
  'editorCursor.foreground': '#84d7f7',
  'editor.lineHighlightBackground': '#1f2840',
  'editor.selectionBackground': '#3f79d655',
  'editor.inactiveSelectionBackground': '#3f79d62a',
  'editor.selectionHighlightBackground': '#3f79d61f',
  'editor.wordHighlightBackground': '#3f79d61f',
  'editor.findMatchBackground': '#ffc53150',
  'editor.findMatchHighlightBackground': '#ffc53122',
  'editorLineNumber.foreground': '#3a4866',
  'editorLineNumber.activeForeground': '#9fb0cc',
  'editorIndentGuide.background1': '#222b46',
  'editorIndentGuide.activeBackground1': '#3a4866',
  'editorWhitespace.foreground': '#2c3753',
  'editorBracketMatch.background': '#3f79d62a',
  'editorBracketMatch.border': '#6b9bea',
  'editorGutter.modifiedBackground': '#ff7a3d',
  'editorGutter.addedBackground': '#1f8a43',
  'editorGutter.deletedBackground': '#ff4b4b',
  'editorWidget.background': '#1f2840',
  'editorWidget.border': '#2c3753',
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
  'diffEditor.insertedTextBackground': '#3ee06b1f',
  'diffEditor.removedTextBackground': '#ff4b4b24',
  'diffEditor.insertedLineBackground': '#3ee06b0f',
  'diffEditor.removedLineBackground': '#ff4b4b12',
  'diffEditor.diagonalFill': '#2c375366',
}

const CLASSIC_LIGHT_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#131b2d',
  'editorCursor.foreground': '#3f79d6',
  'editor.lineHighlightBackground': '#f4f9fc',
  'editor.selectionBackground': '#3f79d633',
  'editor.inactiveSelectionBackground': '#3f79d61a',
  'editor.selectionHighlightBackground': '#3f79d614',
  'editor.wordHighlightBackground': '#3f79d614',
  'editor.findMatchBackground': '#ffc53166',
  'editor.findMatchHighlightBackground': '#ffc5312e',
  'editorLineNumber.foreground': '#b8c4d4',
  'editorLineNumber.activeForeground': '#46567a',
  'editorIndentGuide.background1': '#e8f1f7',
  'editorIndentGuide.activeBackground1': '#d5e3ee',
  'editorWhitespace.foreground': '#d5e3ee',
  'editorBracketMatch.background': '#3f79d61a',
  'editorBracketMatch.border': '#3f79d6',
  'editorGutter.modifiedBackground': '#c4501a',
  'editorGutter.addedBackground': '#7fc79b',
  'editorGutter.deletedBackground': '#d92d2d',
  'editorWidget.background': '#ffffff',
  'editorWidget.border': '#d5e3ee',
  'editorSuggestWidget.background': '#ffffff',
  'editorSuggestWidget.border': '#d5e3ee',
  'editorSuggestWidget.selectedBackground': '#d2f0f6',
  'editorHoverWidget.background': '#ffffff',
  'editorHoverWidget.border': '#d5e3ee',
  'input.background': '#ffffff',
  'input.border': '#d5e3ee',
  focusBorder: '#3f79d6',
  'scrollbarSlider.background': '#d5e3ee99',
  'scrollbarSlider.hoverBackground': '#b8c4d4',
  'scrollbarSlider.activeBackground': '#7b8aa6',
  'minimapSlider.background': '#d5e3ee66',
  'diffEditor.insertedTextBackground': '#12924a1f',
  'diffEditor.removedTextBackground': '#d92d2d24',
  'diffEditor.insertedLineBackground': '#12924a0f',
  'diffEditor.removedLineBackground': '#d92d2d12',
  'diffEditor.diagonalFill': '#d5e3ee66',
}

/** Akzentfarbe der Oberfläche (`--accent`, von appearance.ts gesetzt) als Hex – oder null. */
function accentHex(): string | null {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase()
  const m = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v)
  if (!m) return null
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
}

/** Bedienfarben (Cursor, Auswahl, Fokus) folgen dem Akzent – Statusfarben (Git-Rand) bleiben. */
function accentColors(): monaco.editor.IColors {
  const a = accentHex()
  if (!a) return {}
  return {
    'editorCursor.foreground': a,
    'editor.selectionBackground': `${a}33`,
    'editor.inactiveSelectionBackground': `${a}1a`,
    'editor.selectionHighlightBackground': `${a}14`,
    'editor.wordHighlightBackground': `${a}14`,
    'editorBracketMatch.background': `${a}1a`,
    'editorBracketMatch.border': `${a}99`,
    focusBorder: `${a}99`,
    'editorSuggestWidget.selectedBackground': `${a}26`,
    'list.activeSelectionBackground': `${a}26`,
    'list.focusOutline': `${a}99`,
  }
}

/** Themes aus den Terminalfarben – damit der Wechsel Terminal ⇄ Editor keinen Bruch hat. */
function themeData(dark: boolean): monaco.editor.IStandaloneThemeData {
  const t = terminalTheme(dark)
  // Classic bringt eigene Bedienfarben mit; der Akzent (Cursor, Auswahl, Fokus) gilt in allen Stilen.
  const base = {
    ...(dark ? DARK_COLORS : LIGHT_COLORS),
    ...(lookStyle() === 'app-classic' ? (dark ? CLASSIC_DARK_COLORS : CLASSIC_LIGHT_COLORS) : {}),
    ...accentColors(),
  }
  // Stile mit eigener Fläche (alle außer Retro): Hintergrund wie Terminal und Oberfläche.
  const bg = surfaceBackground(dark)
  const colors = bg
    ? { ...base, 'editor.background': bg, 'editorGutter.background': bg, 'minimap.background': bg }
    : base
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
      { token: 'constant', foreground: hex(t.yellow) },
      { token: 'type', foreground: hex(t.cyan) },
      { token: 'type.identifier', foreground: hex(t.cyan) },
      { token: 'identifier', foreground: hex(t.foreground) },
      { token: 'function', foreground: hex(t.brightBlue) },
      { token: 'delimiter', foreground: dark ? '8a978e' : '6b766e' },
      { token: 'delimiter.bracket', foreground: dark ? '9aa79e' : '5d6a61' },
      { token: 'tag', foreground: hex(t.blue) },
      { token: 'attribute.name', foreground: hex(t.cyan) },
      { token: 'attribute.value', foreground: hex(t.brightYellow) },
      { token: 'key', foreground: hex(t.brightBlue) },
      { token: 'string.key.json', foreground: hex(t.brightBlue) },
      { token: 'string.value.json', foreground: hex(t.brightYellow) },
      { token: 'variable', foreground: hex(t.foreground) },
      { token: 'variable.predefined', foreground: hex(t.cyan) },
      { token: 'markup.heading', foreground: hex(t.green), fontStyle: 'bold' },
      { token: 'emphasis', fontStyle: 'italic' },
      { token: 'strong', fontStyle: 'bold' },
    ],
    colors,
  }
}

/** Theme je Stil und Modus, beim ersten Gebrauch definiert (Farben hängen vom Stil ab). */
const defined = new Set<string>()
const themeName = (dark = isDark()): string => {
  const name = `stellwerk-${lookStyle()}${dark ? '' : '-light'}`
  if (!defined.has(name)) {
    monaco.editor.defineTheme(name, themeData(dark))
    defined.add(name)
  }
  return name
}
/** Theme neu aufbauen (Akzent/Fläche ändern sich mit Stil, Modus und Akzentwahl). */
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
}

// Nur in der Entwicklung: Zugriff für Tests über die Dev-Hooks (`js:`-Befehle).
if (import.meta.env.DEV) (window as unknown as { __monaco: typeof monaco }).__monaco = monaco
