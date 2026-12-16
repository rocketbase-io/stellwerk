/// <reference types="vite/client" />

declare module 'monaco-editor/languages/definitions/pgsql/pgsql.js' {
  export const language: { keywords: string[]; operators: string[]; builtinFunctions: string[] }
}

declare module 'monaco-editor/languages/definitions/html/html.js' {
  import type * as Monaco from 'monaco-editor'
  export const conf: Monaco.languages.LanguageConfiguration
  export const language: Monaco.languages.IMonarchLanguage
}
