import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { cleanServer, DEFAULT_SYNC_SERVER } from '@shared/sync'

// Schlüssel des Syncs. Alles leitet sich aus 32 zufälligen Bytes ab, die nur die eigenen Geräte kennen.

const pack = promisify(gzip)
const unpack = promisify(gunzip)

export interface SyncKeys {
  box: string
  token: string
  /** Verschlüsselt; `context` bindet den Inhalt an seinen Platz. */
  seal(data: Buffer, context?: string): Promise<Buffer>
  open(sealed: Buffer, context?: string, maxBytes?: number): Promise<Buffer>
  /** Kennung eines Blocks aus seinem Inhalt; ohne Schlüssel nicht nachzurechnen. */
  blobId(data: Buffer): string
}

export function syncKeys(key: Buffer): SyncKeys {
  const derive = (name: string, length: number): Buffer =>
    Buffer.from(hkdfSync('sha256', key, '', `stellwerk-sync/1/${name}`, length))
  const box = derive('box', 16).toString('hex')
  const content = derive('content', 32)
  const blob = derive('blob', 32)
  const aad = (context: string): Buffer => Buffer.from(context ? `${box}/${context}` : box)
  return {
    box,
    token: derive('token', 32).toString('base64url'),
    async seal(data, context = '') {
      const nonce = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', content, nonce).setAAD(aad(context))
      const zipped = await pack(data)
      return Buffer.concat([nonce, c.update(zipped), c.final(), c.getAuthTag()])
    },
    async open(sealed, context = '', maxBytes = 16 * 1024 * 1024) {
      if (sealed.length < 28) throw new Error('sealed')
      const d = createDecipheriv('aes-256-gcm', content, sealed.subarray(0, 12), { authTagLength: 16 })
      d.setAAD(aad(context))
      d.setAuthTag(sealed.subarray(-16))
      const zipped = Buffer.concat([d.update(sealed.subarray(12, -16)), d.final()])
      return unpack(zipped, { maxOutputLength: maxBytes })
    },
    blobId: (data) => createHmac('sha256', blob).update(data).digest('hex').slice(0, 32),
  }
}

// ---------- Sync-Code ----------

// Ohne I, L, O, U: beim Abtippen nicht zu verwechseln (Crockford).
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const checksum = (key: Buffer): Buffer =>
  createHash('sha256').update('stellwerk-sync/code').update(key).digest()

/** Schlüssel als Text zum Kopieren: 32 Bytes und 3 Bytes Prüfsumme; eine eigene Adresse steht dahinter. */
export function encodeCode(key: Buffer, server: string): string {
  let bits = ''
  for (const b of Buffer.concat([key, checksum(key).subarray(0, 3)])) bits += b.toString(2).padStart(8, '0')
  const chars = (bits.match(/.{5}/g) ?? []).map((x) => ALPHABET[parseInt(x, 2)]).join('')
  const code = (chars.match(/.{4}/g) ?? []).join('-')
  return server === DEFAULT_SYNC_SERVER ? code : `${code}@${server}`
}

/** null = kein gültiger Code (Tippfehler, unvollständig, unbrauchbare Adresse). */
export function decodeCode(text: string): { key: Buffer; server: string } | null {
  const clean = text.trim()
  const at = clean.indexOf('@')
  const server = at < 0 ? DEFAULT_SYNC_SERVER : cleanServer(clean.slice(at + 1))
  const chars = (at < 0 ? clean : clean.slice(0, at))
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
  if (!server || chars.length !== 56 || [...chars].some((c) => !ALPHABET.includes(c))) return null
  const bits = [...chars].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('')
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map((x) => parseInt(x, 2)))
  const key = bytes.subarray(0, 32)
  return checksum(key).subarray(0, 3).equals(bytes.subarray(32)) ? { key, server } : null
}
