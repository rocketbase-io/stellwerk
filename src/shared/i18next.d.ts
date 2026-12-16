import 'i18next'
import type { resources } from './locales'

// Schlüssel und Namespaces typprüfen: Englisch ist die Referenz.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    returnNull: false
    resources: (typeof resources)['en']
  }
}
