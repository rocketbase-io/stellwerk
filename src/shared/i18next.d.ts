import 'i18next'
import type { Texts } from './locales'

// Schlüssel und Namespaces typprüfen: Englisch ist die Referenz.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    returnNull: false
    resources: Texts
  }
}
