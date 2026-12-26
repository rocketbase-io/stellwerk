import { t } from '@shared/i18n'

/** Electrons Ablage unter Linux ohne Schlüsselbund-Dienst: ein festes Passwort, also kein Schutz. */
export const isWeakBackend = (backend: string): boolean => backend === 'basic_text'

/** Meldung „Schlüsselbund nicht verfügbar“, unter Linux mit dem Hinweis, was fehlt. */
export function keychainMessage(message: string, platform: string = process.platform): string {
  return platform === 'linux' ? `${message} ${t('app:keychainLinux')}` : message
}
