import i18next, { type i18n as I18n } from 'i18next'
import { resources, NAMESPACES } from './locales'

// Übersetzungen mit i18next. Texte liegen als JSON in `locales/<sprache>/<namespace>.json`, ein Namespace je Bereich
// (siehe `locales/index.ts`). Englisch ist Rückfallsprache und Referenz für die Typen. Main und Renderer laden dieses
// Modul jeweils selbst und setzen ihre Sprache mit `setLanguage`; ein Sprachwechsel lädt die Fenster neu.
// Erweiterungen (Plugins) bringen später eigene Namespaces mit: `addTranslations(lang, ns, texte)`.

/** Sprachcode wie `de` oder `en`. */
export type Lang = string
/** Gespeicherte Wahl: der Systemsprache folgen oder eine feste Sprache. */
export type LanguageChoice = 'system' | Lang

export const FALLBACK_LANG = 'en'

/** Sprachen, für die Texte vorliegen (von Erweiterungen ergänzte inklusive). */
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

/** Feste Wahl, sonst die erste Systemsprache, für die es Texte gibt, sonst Englisch. */
export function resolveLang(choice: LanguageChoice, systemLanguages: readonly string[]): Lang {
  const have = availableLanguages()
  if (choice !== 'system' && have.includes(choice)) return choice
  for (const l of systemLanguages) {
    const base = l.toLowerCase().split(/[-_]/)[0]
    if (have.includes(base)) return base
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

/** Texte nachladen, z. B. von einer Erweiterung mit eigenem Namespace. */
export function addTranslations(lang: Lang, ns: string, texts: Record<string, unknown>): void {
  i18n.addResourceBundle(lang, ns, texts, true, true)
}

export const t = i18n.t.bind(i18n)
