// Monaco lokal gebündelt (kein CDN). Worker über Vite `?worker`; CSP erlaubt dafür `worker-src 'self' blob:`.
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import { FONT_FAMILY, terminalTheme } from '../terminal/registry'
import type { ThemeMode } from '@shared/theme'
import {
  darkPalette,
  ideScheme,
  isDark,
  lookStyle,
  onSchemeChange,
  onStyleChange,
  themeId,
  themeMode,
} from '../appearance'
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

/** Editorfarben des Stils IDE: Schema „Dark“ von IntelliJ (New UI). Den Grund setzt `themeData`. */
const IDE_DARK_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#bcbec4',
  'editorCursor.foreground': '#ced0d6',
  'editor.lineHighlightBackground': '#26282e',
  'editor.selectionBackground': '#214283',
  'editor.inactiveSelectionBackground': '#21428399',
  'editor.selectionHighlightBackground': '#373b39',
  'editor.wordHighlightBackground': '#373b39',
  'editor.wordHighlightStrongBackground': '#402f33',
  'editor.findMatchBackground': '#2d543f',
  'editor.findMatchHighlightBackground': '#2d543f80',
  'editor.rangeHighlightBackground': '#3574f01f',
  'list.activeSelectionBackground': '#2e436e',
  'list.hoverBackground': '#393b40',
  'list.focusOutline': '#3574f0',
  'editorBracketHighlight.foreground1': '#bcbec4',
  'editorBracketHighlight.foreground2': '#bcbec4',
  'editorBracketHighlight.foreground3': '#bcbec4',
  'editorBracketHighlight.unexpectedBracket.foreground': '#f75464',
  'editorLineNumber.foreground': '#4b5059',
  'editorLineNumber.activeForeground': '#a1a3ab',
  'editorIndentGuide.background1': '#313438',
  'editorIndentGuide.activeBackground1': '#4e5157',
  'editorWhitespace.foreground': '#6f737a',
  'editorBracketMatch.background': '#43454a',
  'editorBracketMatch.border': '#00000000',
  'editorGutter.modifiedBackground': '#375fad',
  'editorGutter.addedBackground': '#549159',
  'editorGutter.deletedBackground': '#868a91',
  'editorWidget.background': '#2b2d30',
  'editorWidget.border': '#43454a',
  'menu.background': '#2b2d30',
  'menu.foreground': '#dfe1e5',
  'menu.selectionBackground': '#2e436e',
  'menu.selectionForeground': '#dfe1e5',
  'menu.separatorBackground': '#43454a',
  'menu.border': '#43454a',
  'editorInlayHint.foreground': '#868a91',
  'editorInlayHint.background': '#393b40',
  'editorSuggestWidget.background': '#2b2d30',
  'editorSuggestWidget.border': '#43454a',
  'editorSuggestWidget.selectedBackground': '#2e436e',
  'editorSuggestWidget.highlightForeground': '#548af7',
  'editorSuggestWidget.focusHighlightForeground': '#6b9bfa',
  'editorHoverWidget.background': '#2b2d30',
  'editorHoverWidget.border': '#43454a',
  'editorError.foreground': '#fa6675',
  'editorWarning.foreground': '#f2c55c',
  'editorLink.activeForeground': '#548af7',
  'input.background': '#1e1f22',
  'input.border': '#4e5157',
  focusBorder: '#3574f0',
  'scrollbarSlider.background': '#ffffff26',
  'scrollbarSlider.hoverBackground': '#ffffff40',
  'scrollbarSlider.activeBackground': '#ffffff59',
  'minimapSlider.background': '#ffffff1a',
  'diffEditor.insertedTextBackground': '#57965c59',
  'diffEditor.removedTextBackground': '#bd575759',
  'diffEditor.insertedLineBackground': '#294436',
  'diffEditor.removedLineBackground': '#45302b',
  'diffEditor.diagonalFill': '#393b4066',
}

/** Editorfarben des Stils IDE, hell: Schema „Light“ von IntelliJ. */
const IDE_LIGHT_COLORS: monaco.editor.IColors = {
  'editor.foreground': '#080808',
  'editorCursor.foreground': '#000000',
  'editor.lineHighlightBackground': '#f5f8fe',
  'editor.selectionBackground': '#a6d2ff',
  'editor.inactiveSelectionBackground': '#a6d2ff99',
  'editor.selectionHighlightBackground': '#edebfc',
  'editor.wordHighlightBackground': '#edebfc',
  'editor.wordHighlightStrongBackground': '#fce8f4',
  'editor.findMatchBackground': '#a6d2ff',
  'editor.findMatchHighlightBackground': '#fcd47e',
  'editor.rangeHighlightBackground': '#3574f014',
  'list.activeSelectionBackground': '#d4e2ff',
  'list.activeSelectionForeground': '#000000',
  'list.hoverBackground': '#edf3ff',
  'list.focusOutline': '#3574f0',
  'editorBracketHighlight.foreground1': '#080808',
  'editorBracketHighlight.foreground2': '#080808',
  'editorBracketHighlight.foreground3': '#080808',
  'editorBracketHighlight.unexpectedBracket.foreground': '#f50000',
  'editorLineNumber.foreground': '#aeb3c2',
  'editorLineNumber.activeForeground': '#767a8a',
  'editorIndentGuide.background1': '#ebecf0',
  'editorIndentGuide.activeBackground1': '#c9ccd6',
  'editorWhitespace.foreground': '#c9ccd6',
  'editorBracketMatch.background': '#93d9d9',
  'editorBracketMatch.border': '#00000000',
  'editorGutter.modifiedBackground': '#3574f0',
  'editorGutter.addedBackground': '#55a76a',
  'editorGutter.deletedBackground': '#a8adbd',
  'editorWidget.background': '#ffffff',
  'editorWidget.border': '#c9ccd6',
  'menu.background': '#ffffff',
  'menu.foreground': '#000000',
  'menu.selectionBackground': '#d4e2ff',
  'menu.selectionForeground': '#000000',
  'menu.separatorBackground': '#ebecf0',
  'menu.border': '#c9ccd6',
  'editorInlayHint.foreground': '#6c707e',
  'editorInlayHint.background': '#ebecf0',
  'editorSuggestWidget.background': '#ffffff',
  'editorSuggestWidget.border': '#c9ccd6',
  'editorSuggestWidget.selectedBackground': '#d4e2ff',
  'editorSuggestWidget.selectedForeground': '#000000',
  'editorSuggestWidget.highlightForeground': '#315fbd',
  'editorSuggestWidget.focusHighlightForeground': '#315fbd',
  'editorHoverWidget.background': '#ffffff',
  'editorHoverWidget.border': '#c9ccd6',
  'editorError.foreground': '#f50000',
  'editorWarning.foreground': '#c27d04',
  'editorLink.activeForeground': '#315fbd',
  'input.background': '#ffffff',
  'input.border': '#c9ccd6',
  focusBorder: '#3574f0',
  'scrollbarSlider.background': '#00000026',
  'scrollbarSlider.hoverBackground': '#00000040',
  'scrollbarSlider.activeBackground': '#00000059',
  'minimapSlider.background': '#0000001a',
  'diffEditor.insertedTextBackground': '#55a76a59',
  'diffEditor.removedTextBackground': '#e46a7659',
  'diffEditor.insertedLineBackground': '#e3f7e7',
  'diffEditor.removedLineBackground': '#ffebec',
  'diffEditor.diagonalFill': '#ebecf066',
}

/** Farben der Sprachelemente im Editor (ohne `#`). */
interface Syntax {
  text: string
  comment: string
  /** IntelliJ setzt Zeilenkommentare gerade. */
  commentStyle: string
  keyword: string
  string: string
  escape: string
  regexp: string
  number: string
  constant: string
  type: string
  typeParameter: string
  func: string
  field: string
  annotation: string
  delimiter: string
  bracket: string
  tag: string
  attribute: string
  key: string
  predefined: string
  heading: string
}

/** Schema „Dark“ von IntelliJ: Schlüsselwörter orange, Zeichenketten grün, Zahlen türkis, Felder violett. */
const IDE_DARK_SYNTAX: Syntax = {
  text: 'bcbec4',
  comment: '7a7e85',
  commentStyle: '',
  keyword: 'cf8e6d',
  string: '6aab73',
  escape: 'cf8e6d',
  regexp: '42c3d4',
  number: '2aacb8',
  constant: 'c77dbb',
  type: 'bcbec4',
  typeParameter: '16baac',
  func: '56a8f5',
  field: 'c77dbb',
  annotation: 'b3ae60',
  delimiter: 'bcbec4',
  bracket: 'bcbec4',
  tag: 'd5b778',
  attribute: 'bababa',
  key: 'c77dbb',
  predefined: 'cf8e6d',
  heading: 'cf8e6d',
}

/** Schema „Light“ von IntelliJ: Schlüsselwörter dunkelblau, Zeichenketten grün, Zahlen blau, Felder violett. */
const IDE_LIGHT_SYNTAX: Syntax = {
  text: '080808',
  comment: '8c8c8c',
  commentStyle: 'italic',
  keyword: '0033b3',
  string: '067d17',
  escape: '0037a6',
  regexp: '264eff',
  number: '1750eb',
  constant: '871094',
  type: '080808',
  typeParameter: '007e8a',
  func: '00627a',
  field: '871094',
  annotation: '9e880d',
  delimiter: '080808',
  bracket: '080808',
  tag: '0033b3',
  attribute: '174ad4',
  key: '871094',
  predefined: '0033b3',
  heading: '0033b3',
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

/** Themes aus den Terminalfarben – damit der Wechsel Terminal ⇄ Editor keinen Bruch hat. Im Stil IDE das Schema
 *  von IntelliJ (`ideScheme`). */
function themeData(dark: boolean): monaco.editor.IStandaloneThemeData {
  const t = terminalTheme(dark)
  // Grund wie das Terminal (Fläche des Stils), sonst überall dieselben Farben.
  const bg = t.background!
  const plugin = themeMode(dark)
  const ide = ideScheme(dark)
  const base = ide ? (dark ? IDE_DARK_COLORS : IDE_LIGHT_COLORS) : dark ? CI_DARK_COLORS : CI_LIGHT_COLORS
  const colors = {
    ...base,
    ...(plugin ? pluginColors(plugin) : {}),
    'editor.lineHighlightBorder': '#00000000',
    'scrollbar.shadow': '#00000000',
    'editor.background': bg,
    'editorGutter.background': bg,
    'minimap.background': bg,
  }
  // Ohne eigenes Schema: Sprachelemente in den Farben des Terminals.
  const s: Syntax = ide
    ? dark
      ? IDE_DARK_SYNTAX
      : IDE_LIGHT_SYNTAX
    : {
        text: hex(t.foreground),
        comment: hex(t.brightBlack),
        commentStyle: 'italic',
        keyword: hex(t.magenta),
        string: hex(t.brightYellow),
        escape: hex(t.yellow),
        regexp: hex(t.red),
        number: hex(t.yellow),
        constant: hex(t.yellow),
        type: hex(t.cyan),
        typeParameter: hex(t.cyan),
        func: hex(t.brightBlue),
        field: hex(t.brightMagenta),
        annotation: hex(t.yellow),
        delimiter: plugin ? hex(plugin.colors.muted) : dark ? '7b8aa6' : '46567a',
        bracket: plugin ? hex(plugin.colors['text-soft']) : dark ? '9fb0cc' : '2b3650',
        tag: hex(t.blue),
        attribute: hex(t.cyan),
        key: hex(t.brightBlue),
        predefined: hex(t.cyan),
        heading: hex(t.brightBlue),
      }
  return {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: s.text },
      { token: 'comment', foreground: s.comment, fontStyle: s.commentStyle },
      { token: 'keyword', foreground: s.keyword },
      { token: 'keyword.flow', foreground: s.keyword },
      { token: 'storage', foreground: s.keyword },
      { token: 'string', foreground: s.string },
      { token: 'string.escape', foreground: s.escape },
      { token: 'regexp', foreground: s.regexp },
      { token: 'number', foreground: s.number },
      { token: 'number.hex', foreground: s.number },
      { token: 'number.float', foreground: s.number },
      { token: 'constant', foreground: s.constant },
      { token: 'type', foreground: s.type },
      { token: 'type.identifier', foreground: s.type },
      { token: 'identifier', foreground: s.text },
      { token: 'function', foreground: s.func },
      // Semantische Tokens der Sprachserver (Typ des Bezeichners, nicht nur seine Schreibweise) – wie in IntelliJ:
      // Methoden blau, Felder violett, Konstanten/Enum-Werte und Annotationen eigens gefärbt; Typen im Schema von
      // IntelliJ wie Text, sonst türkis.
      { token: 'class', foreground: s.type },
      { token: 'interface', foreground: s.type },
      { token: 'enum', foreground: s.type },
      { token: 'struct', foreground: s.type },
      { token: 'record', foreground: s.type },
      { token: 'recordComponent', foreground: s.field },
      { token: 'annotationMember', foreground: s.text },
      { token: 'modifier', foreground: s.keyword },
      { token: 'typeParameter', foreground: s.typeParameter },
      { token: 'namespace', foreground: s.text },
      { token: 'method', foreground: s.func },
      { token: 'property', foreground: s.field },
      { token: 'enumMember', foreground: s.constant },
      { token: 'parameter', foreground: s.text },
      { token: 'annotation', foreground: s.annotation },
      { token: 'decorator', foreground: s.annotation },
      { token: 'delimiter', foreground: s.delimiter },
      { token: 'delimiter.bracket', foreground: s.bracket },
      { token: 'tag', foreground: s.tag },
      { token: 'attribute.name', foreground: s.attribute },
      { token: 'attribute.value', foreground: s.string },
      { token: 'attribute.value.number', foreground: s.number },
      { token: 'attribute.value.unit', foreground: s.number },
      { token: 'keyword.json', foreground: s.constant },
      { token: 'key', foreground: s.key },
      { token: 'string.key.json', foreground: s.key },
      { token: 'string.value.json', foreground: s.string },
      { token: 'variable', foreground: s.text },
      { token: 'variable.predefined', foreground: s.predefined },
      { token: 'markup.heading', foreground: s.heading, fontStyle: 'bold' },
      { token: 'keyword.md', foreground: s.heading, fontStyle: 'bold' },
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
  const name = `stellwerk-${lookStyle()}-${darkPalette()}${theme ? `-${theme}` : ''}${dark ? '' : '-light'}`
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
  // Eigenes Menü (`editorMenu.ts`).
  contextmenu: false,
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
