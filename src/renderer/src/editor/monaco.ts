// Monaco lokal gebündelt (kein CDN). Worker über Vite `?worker`; CSP erlaubt dafür `worker-src 'self' blob:`.
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import { FONT_FAMILY, THEME } from '../terminal/registry'

export { monaco }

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

/** Theme aus den Terminalfarben – damit der Wechsel Terminal ⇄ Editor keinen Bruch hat. */
monaco.editor.defineTheme('pitstop', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: hex(THEME.foreground) },
    { token: 'comment', foreground: hex(THEME.brightBlack), fontStyle: 'italic' },
    { token: 'keyword', foreground: hex(THEME.magenta) },
    { token: 'keyword.flow', foreground: hex(THEME.magenta) },
    { token: 'storage', foreground: hex(THEME.magenta) },
    { token: 'string', foreground: hex(THEME.brightYellow) },
    { token: 'string.escape', foreground: hex(THEME.yellow) },
    { token: 'regexp', foreground: hex(THEME.red) },
    { token: 'number', foreground: hex(THEME.yellow) },
    { token: 'constant', foreground: hex(THEME.yellow) },
    { token: 'type', foreground: hex(THEME.cyan) },
    { token: 'type.identifier', foreground: hex(THEME.cyan) },
    { token: 'identifier', foreground: hex(THEME.foreground) },
    { token: 'function', foreground: hex(THEME.brightBlue) },
    { token: 'delimiter', foreground: '8a978e' },
    { token: 'delimiter.bracket', foreground: '9aa79e' },
    { token: 'tag', foreground: hex(THEME.blue) },
    { token: 'attribute.name', foreground: hex(THEME.cyan) },
    { token: 'attribute.value', foreground: hex(THEME.brightYellow) },
    { token: 'key', foreground: hex(THEME.brightBlue) },
    { token: 'string.key.json', foreground: hex(THEME.brightBlue) },
    { token: 'string.value.json', foreground: hex(THEME.brightYellow) },
    { token: 'variable', foreground: hex(THEME.foreground) },
    { token: 'variable.predefined', foreground: hex(THEME.cyan) },
    { token: 'markup.heading', foreground: hex(THEME.green), fontStyle: 'bold' },
    { token: 'emphasis', fontStyle: 'italic' },
    { token: 'strong', fontStyle: 'bold' },
  ],
  colors: {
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
  },
})

export const EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'pitstop',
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
  // Kürzel wie ⌘P/⌘E/⌘S gehören pitstop (Anwendungsmenü), nicht Monacos eigener Befehlspalette.
  contextmenu: true,
}

// Nur in der Entwicklung: Zugriff für Tests über die Dev-Hooks (`js:`-Befehle).
if (import.meta.env.DEV) (window as unknown as { __monaco: typeof monaco }).__monaco = monaco
