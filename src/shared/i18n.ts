import i18next, { type i18n as I18n } from 'i18next'
import { resources, NAMESPACES } from './locales'

// Übersetzungen mit i18next. Texte liegen als JSON in `locales/<sprache>.json`, darin ein Namespace je Bereich
// (siehe `locales/index.ts`). Englisch ist Rückfallsprache und Referenz für die Typen. Main und Renderer laden dieses
// Modul jeweils selbst und setzen ihre Sprache mit `setLanguage`; ein Sprachwechsel lädt die Fenster neu.
// Texte von Plugins gehören nicht hierher, die löst der Main auf (`main/plugins/manifest.ts`).

/** Sprachcode wie `de`, `pt-BR` oder `zh-Hans`. */
export type Lang = string
/** Gespeicherte Wahl: der Systemsprache folgen oder eine feste Sprache. */
export type LanguageChoice = 'system' | Lang

export const FALLBACK_LANG = 'en'

/** Sprachen, für die Texte vorliegen. */
export const availableLanguages = (): Lang[] => Object.keys(i18n.store?.data ?? resources)

/** Name einer Sprache in ihr selbst, für das Menü. */
export const languageName = (lang: Lang): string => {
  try {
    const n = new Intl.DisplayNames([lang], { type: 'language' }).of(lang) ?? lang
    return n.charAt(0).toLocaleUpperCase(lang) + n.slice(1)
  } catch {
    return lang
  }
}

export const isLanguageChoice = (v: unknown): v is LanguageChoice =>
  typeof v === 'string' && /^(system|[a-z]{2,3}(-[A-Za-z0-9]+)?)$/.test(v)

/** Sprache und Schrift: trennt vereinfachtes von traditionellem Chinesisch, auch bei `zh-TW` ohne Schriftangabe. */
const script = (tag: string): string | null => {
  try {
    const l = new Intl.Locale(tag.replaceAll('_', '-')).maximize()
    return `${l.language}-${l.script}`
  } catch {
    return null
  }
}

/** Feste Wahl, sonst die erste Systemsprache, für die es Texte gibt, sonst Englisch. */
export function resolveLang(choice: LanguageChoice, systemLanguages: readonly string[]): Lang {
  const have = availableLanguages()
  if (choice !== 'system' && have.includes(choice)) return choice
  for (const l of systemLanguages) {
    const want = script(l)
    const found = have.find((h) => h === l) ?? (want ? have.find((h) => script(h) === want) : undefined)
    if (found) return found
  }
  return FALLBACK_LANG
}

export const i18n: I18n = i18next.createInstance()
void i18n.init({
  resources,
  lng: FALLBACK_LANG,
  fallbackLng: FALLBACK_LANG,
  ns: [...NAMESPACES],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  returnNull: false,
  initAsync: false,
})

export function setLanguage(lang: Lang): void {
  void i18n.changeLanguage(lang)
}

export const language = (): Lang => i18n.language || FALLBACK_LANG

/** Locale für Datum und Zahlen (`toLocaleString(locale())`): Deutsch `de-DE`, Englisch `en-US`. */
export const locale = (): string => {
  const l = language()
  return l === 'de' ? 'de-DE' : l === 'en' ? 'en-US' : l
}

export const t = i18n.t.bind(i18n)
