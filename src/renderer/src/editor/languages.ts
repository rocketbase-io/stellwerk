// Zusätzliche Spracherkennung für Monaco. `languages.register` mit bestehender id ergänzt Endungen/Dateinamen
// (LanguagesRegistry._mergeLanguage), ersetzt nichts. Vorrang bei der Erkennung: Dateiname > Muster > Endung >
// erste Zeile; bei Gleichstand gewinnt die zuletzt registrierte Zuordnung. Alles ohne Groß-/Kleinschreibung.
// Nur Typen aus monaco-editor importieren – so bleiben die Grammatiken in Node (vitest) testbar.
import type * as Monaco from 'monaco-editor'

type MonacoApi = typeof Monaco
type Lang = Monaco.languages.IMonarchLanguage
type Conf = Monaco.languages.LanguageConfiguration

/** Ergänzungen zu Monacos eingebauten Sprachen (nur ids, die es gibt – sonst wird nichts registriert). */
export const EXTRA_ASSOCIATIONS: Monaco.languages.ILanguageExtensionPoint[] = [
  {
    id: 'shell',
    extensions: ['.zsh'],
    filenames: ['.zshrc', '.zprofile', '.zshenv', '.zlogin', '.bashrc', '.bash_profile', '.profile'],
    firstLine: '^#!.*\\b(ba|z|da|k)?sh\\b',
  },
  {
    id: 'ini',
    extensions: ['.env', '.conf', '.cfg'],
    filenames: ['.npmrc', '.gitconfig', '.editorconfig', '.flake8', '.pylintrc'],
    filenamePatterns: ['.env.*'],
  },
  {
    id: 'dockerfile',
    filenames: ['Containerfile'],
    filenamePatterns: ['Dockerfile.*', 'Containerfile.*', '*.dockerfile'],
  },
  {
    id: 'json',
    extensions: ['.jsonc', '.json5'],
    filenames: ['.prettierrc', '.eslintrc', '.babelrc', '.swcrc'],
  },
  // .astro ist eine eigene Sprache (für den Astro-Sprachserver), siehe monaco.ts.
  { id: 'html', extensions: ['.vue', '.svelte'] },
  { id: 'javascript', extensions: ['.cjs', '.mjs'] },
  { id: 'typescript', extensions: ['.mts', '.cts'] },
  { id: 'kotlin', extensions: ['.kts'] },
]

// ---------------------------------------------------------------------------------------------- ignore

export const ignoreLanguage: Lang = {
  defaultToken: '',
  tokenPostfix: '.ignore',
  tokenizer: {
    root: [
      [/^\s*#.*$/, 'comment'],
      [/^!/, 'keyword'],
      [/\\./, 'string.escape'],
      [/\*\*|[*?]/, 'constant'],
      [/\[[^\]]*\]/, 'constant'],
      [/\//, 'delimiter'],
      [/[^\\*?[/]+/, ''],
    ],
  },
}

export const ignoreConfiguration: Conf = {
  comments: { lineComment: '#' },
}

// ------------------------------------------------------------------------------------------------ toml

const TOML_KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`

export const tomlLanguage: Lang = {
  defaultToken: '',
  tokenPostfix: '.toml',
  brackets: [
    { open: '[', close: ']', token: 'delimiter.bracket' },
    { open: '{', close: '}', token: 'delimiter.bracket' },
  ],
  tokenizer: {
    root: [
      { include: '@whitespace' },
      // [[tabellen-array]] und [tabelle] – nur am Zeilenanfang
      [/^(\s*)(\[\[)([^\]]*)(\]\])/, ['', 'delimiter.bracket', 'type', 'delimiter.bracket']],
      [/^(\s*)(\[)([^\]]*)(\])/, ['', 'delimiter.bracket', 'type', 'delimiter.bracket']],
      // Schlüssel (auch gepunktet) vor `=`
      [new RegExp(String.raw`(${TOML_KEY}(?:\s*\.\s*${TOML_KEY})*)(\s*)(=)`), ['key', '', 'delimiter']],
      { include: '@values' },
    ],
    values: [
      { include: '@whitespace' },
      [/"""/, 'string', '@mlString'],
      [/'''/, 'string', '@mlLiteral'],
      [/"/, 'string', '@string'],
      [/'[^']*'/, 'string'],
      [/\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?/, 'number.date'],
      [/\d{2}:\d{2}:\d{2}(?:\.\d+)?/, 'number.date'],
      [/[+-]?(?:inf|nan)\b/, 'number'],
      [/0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+/, 'number'],
      [/[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false)\b/, 'keyword'],
      [/[[\]{}]/, '@brackets'],
      [/[,.=]/, 'delimiter'],
      [/[A-Za-z_][\w-]*/, 'identifier'],
    ],
    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/#.*$/, 'comment'],
    ],
    string: [
      [/[^\\"]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, 'string', '@pop'],
    ],
    mlString: [
      [/[^\\"]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"""/, 'string', '@pop'],
      [/"/, 'string'],
    ],
    mlLiteral: [
      [/[^']+/, 'string'],
      [/'''/, 'string', '@pop'],
      [/'/, 'string'],
    ],
  },
}

export const tomlConfiguration: Conf = {
  comments: { lineComment: '#' },
  brackets: [
    ['[', ']'],
    ['{', '}'],
  ],
  autoClosingPairs: [
    { open: '[', close: ']' },
    { open: '{', close: '}' },
    { open: '"', close: '"', notIn: ['string'] },
    { open: "'", close: "'", notIn: ['string'] },
  ],
  surroundingPairs: [
    { open: '[', close: ']' },
    { open: '{', close: '}' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
}

// -------------------------------------------------------------------------------------------- makefile

export const makefileLanguage: Lang = {
  defaultToken: '',
  tokenPostfix: '.makefile',
  functions: [
    'subst',
    'patsubst',
    'strip',
    'findstring',
    'filter',
    'filter-out',
    'sort',
    'word',
    'wordlist',
    'words',
    'firstword',
    'lastword',
    'dir',
    'notdir',
    'suffix',
    'basename',
    'addsuffix',
    'addprefix',
    'join',
    'wildcard',
    'realpath',
    'abspath',
    'error',
    'warning',
    'info',
    'shell',
    'origin',
    'flavor',
    'foreach',
    'if',
    'or',
    'and',
    'call',
    'eval',
    'file',
    'value',
    'let',
  ],
  tokenizer: {
    root: [
      // Rezeptzeile: beginnt mit Tab
      [/^\t/, { token: '@rematch', next: '@recipe' }],
      [/#.*$/, 'comment'],
      // Direktiven am Zeilenanfang
      [
        /^(\s*)(-?include|sinclude|ifn?eq|ifn?def|else|endif|define|endef|export|unexport|override|undefine|vpath|private)(?=\s|$)/,
        ['', 'keyword'],
      ],
      // Spezialziele wie .PHONY
      [/^(\.[A-Z_]+)(\s*)(:)/, ['keyword', '', 'delimiter']],
      // Zuweisung: NAME = …, NAME := …, NAME += …
      [/^(\s*)([A-Za-z_][\w.-]*)(\s*)(::=|:=|\?=|\+=|!=|=)/, ['', 'key', '', 'delimiter']],
      // Ziel: name: …
      [/^([^\s:=#$][^:=#]*?)(\s*)(::?)(?!=)/, ['type', '', 'delimiter']],
      { include: '@common' },
    ],
    recipe: [
      [/^(?!\t)/, { token: '', next: '@pop' }],
      [/^\t[@-]+/, 'keyword'],
      [/^\t/, ''],
      { include: '@common' },
    ],
    common: [
      [/\$[@<^+?*%|]/, 'variable.predefined'],
      [/\$\$/, 'string.escape'],
      [/\$\(/, { token: 'variable.predefined', next: '@paren' }],
      [/\$\{/, { token: 'variable.predefined', next: '@brace' }],
      [/\$[A-Za-z0-9_]/, 'variable.predefined'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string'],
      [/\\$/, 'string.escape'],
      [/[^$"'#\\]+/, ''],
      [/#.*$/, 'comment'],
      [/./, ''],
    ],
    paren: [
      [/\)/, { token: 'variable.predefined', next: '@pop' }],
      [/[A-Za-z_][\w.-]*/, { cases: { '@functions': 'keyword', '@default': 'variable.predefined' } }],
      { include: '@inner' },
    ],
    brace: [
      [/\}/, { token: 'variable.predefined', next: '@pop' }],
      [/[A-Za-z_][\w.-]*/, { cases: { '@functions': 'keyword', '@default': 'variable.predefined' } }],
      { include: '@inner' },
    ],
    inner: [
      [/\$[@<^+?*%|]/, 'variable.predefined'],
      [/\$\(/, { token: 'variable.predefined', next: '@paren' }],
      [/\$\{/, { token: 'variable.predefined', next: '@brace' }],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/'[^']*'/, 'string'],
      [/[,:=]/, 'delimiter'],
      [/[^$(){}"',:=]+/, ''],
      [/[(]/, { token: '', next: '@parenText' }],
      [/./, ''],
    ],
    // runde Klammern im Text innerhalb von $(…), damit `)` nicht zu früh schließt
    parenText: [[/\)/, { token: '', next: '@pop' }], { include: '@inner' }],
  },
}

export const makefileConfiguration: Conf = {
  comments: { lineComment: '#' },
  brackets: [
    ['(', ')'],
    ['{', '}'],
    ['[', ']'],
  ],
  autoClosingPairs: [
    { open: '(', close: ')' },
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '"', close: '"', notIn: ['string'] },
    { open: "'", close: "'", notIn: ['string'] },
  ],
}

/** Neue Sprachen samt Grammatik und Konfiguration. */
export const EXTRA_LANGUAGES: {
  def: Monaco.languages.ILanguageExtensionPoint
  language: Lang
  conf: Conf
}[] = [
  {
    def: {
      id: 'toml',
      extensions: ['.toml'],
      filenames: ['Cargo.lock', 'poetry.lock', 'uv.lock', 'Pipfile'],
      aliases: ['TOML', 'toml'],
    },
    language: tomlLanguage,
    conf: tomlConfiguration,
  },
  {
    def: {
      id: 'makefile',
      extensions: ['.mk', '.mak'],
      filenames: ['Makefile', 'makefile', 'GNUmakefile'],
      aliases: ['Makefile', 'make'],
    },
    language: makefileLanguage,
    conf: makefileConfiguration,
  },
  {
    def: {
      id: 'ignore',
      filenames: [
        '.gitignore',
        '.dockerignore',
        '.prettierignore',
        '.npmignore',
        '.eslintignore',
        '.vscodeignore',
      ],
      aliases: ['Ignore', 'ignore'],
    },
    language: ignoreLanguage,
    conf: ignoreConfiguration,
  },
]

let registered = false

/** Ergänzt Monacos Spracherkennung (einmalig; weitere Aufrufe tun nichts). */
export function registerExtraLanguages(m: MonacoApi): void {
  if (registered) return
  registered = true
  const known = new Set(m.languages.getLanguages().map((l) => l.id))
  for (const a of EXTRA_ASSOCIATIONS) if (known.has(a.id)) m.languages.register(a)
  for (const { def, language, conf } of EXTRA_LANGUAGES) {
    if (known.has(def.id)) continue // eine künftige Monaco-Version bringt sie selbst mit
    m.languages.register(def)
    m.languages.setMonarchTokensProvider(def.id, language)
    m.languages.setLanguageConfiguration(def.id, conf)
  }
}
