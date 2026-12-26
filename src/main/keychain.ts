import { safeStorage } from 'electron'
import { isWeakBackend } from './keychainHint'

/**
 * Kann der Schlüsselbund wirklich verschlüsseln? Unter Linux meldet Electron auch ohne GNOME Keyring oder KWallet
 * „verfügbar“ und nimmt dann ein festes Passwort (`basic_text`) – das wäre Klartext mit Umweg.
 */
export async function keychainAvailable(): Promise<boolean> {
  if (process.platform === 'linux' && isWeakBackend(safeStorage.getSelectedStorageBackend())) return false
  return safeStorage.isAsyncEncryptionAvailable()
}
