import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '@shared/i18n'

/** Verschlüsselung über den Schlüsselbund (Electrons `safeStorage`, in Tests ersetzbar). */
export interface Crypto {
  available(): boolean
  encrypt(text: string): string
  decrypt(data: string): string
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

  secret(key: string): string | null {
    const v = readJson(join(this.dir, 'secrets.json'))[key]
    if (typeof v !== 'string') return null
    try {
      return this.crypto.decrypt(v)
    } catch {
      // Schlüsselbund verweigert oder Schlüssel gewechselt: wie nicht gesetzt.
      return null
    }
  }

  hasSecret(key: string): boolean {
    return typeof readJson(join(this.dir, 'secrets.json'))[key] === 'string'
  }

  setSecret(key: string, value: string | null): void {
    const all = readJson(join(this.dir, 'secrets.json'))
    if (value === null) delete all[key]
    else {
      // Lieber gar nicht speichern als im Klartext.
      if (!this.crypto.available()) throw new Error(t('plugins:errors.noKeychain'))
      all[key] = this.crypto.encrypt(value)
    }
    this.write('secrets.json', JSON.stringify(all))
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }

  private write(name: string, text: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const tmp = join(this.dir, `${name}.tmp`)
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, join(this.dir, name))
  }
}
