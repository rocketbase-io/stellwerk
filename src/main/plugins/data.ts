import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replaceFileSync } from '../files/replace'
import { t } from '@shared/i18n'
import { keychainMessage } from '../keychainHint'

/**
 * Verschlüsselung über den Schlüsselbund (Electrons `safeStorage`, in Tests ersetzbar). Immer asynchron: Die App ist nur
 * ad-hoc signiert, macOS fragt deshalb nach jedem Update um Erlaubnis – synchron stünde so lange die ganze App.
 */
export interface Crypto {
  available(): Promise<boolean>
  encrypt(text: string): Promise<string>
  decrypt(data: string): Promise<string>
}

const MAX_STORAGE = 1024 * 1024

function readJson(file: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Eigene Daten eines Plugins unter `userData/plugin-data/<id>/`: Werte und verschlüsselte Zugangsdaten. */
export class PluginStorage {
  constructor(
    private dir: string,
    private crypto: Crypto,
  ) {}

  /** Ordner für größere eigene Dateien; legt das Plugin bei Bedarf selbst an. */
  get files(): string {
    return join(this.dir, 'files')
  }

  get(key: string): unknown {
    const all = readJson(join(this.dir, 'storage.json'))
    return Object.hasOwn(all, key) ? all[key] : undefined
  }

  set(key: string, value: unknown): void {
    const all = readJson(join(this.dir, 'storage.json'))
    if (value === undefined || value === null) delete all[key]
    else Object.defineProperty(all, key, { value, enumerable: true, configurable: true, writable: true })
    const text = JSON.stringify(all)
    if (text.length > MAX_STORAGE) throw new Error('storage is full (1 MB)')
    this.write('storage.json', text)
  }

  async secret(key: string): Promise<string | null> {
    const v = readJson(join(this.dir, 'secrets.json'))[key]
    if (typeof v !== 'string') return null
    try {
      return await this.crypto.decrypt(v)
    } catch {
      // Schlüsselbund verweigert oder Schlüssel gewechselt: wie nicht gesetzt.
      return null
    }
  }

  hasSecret(key: string): boolean {
    return typeof readJson(join(this.dir, 'secrets.json'))[key] === 'string'
  }

  async setSecret(key: string, value: string | null): Promise<void> {
    let data: string | null = null
    if (value !== null) {
      // Lieber gar nicht speichern als im Klartext.
      if (!(await this.crypto.available())) throw new Error(keychainMessage(t('plugins:errors.noKeychain')))
      data = await this.crypto.encrypt(value)
    }
    // Erst jetzt lesen: während der Verschlüsselung kann ein anderer Wert dazugekommen sein.
    const all = readJson(join(this.dir, 'secrets.json'))
    if (data === null) delete all[key]
    else all[key] = data
    this.write('secrets.json', JSON.stringify(all))
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }

  private write(name: string, text: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const tmp = join(this.dir, `${name}.tmp`)
    writeFileSync(tmp, text, { mode: 0o600 })
    // Unter Windows hält ein Virenscanner die Datei nach dem letzten Schreiben oft noch kurz offen.
    replaceFileSync(tmp, join(this.dir, name))
  }
}
