import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { KEY_LEN } from './noise'

// Kopplung zweier Geräte ohne gemeinsames Geheimnis: Schlüssel tauschen, dann vergleicht der Mensch auf beiden Geräten
// einen kurzen Code (wie bei Bluetooth). Damit ein Angreifer im Netz seinen Schlüssel nicht so lange wählen kann, bis
// die Codes zufällig gleich sind, legt sich der Anrufer vorab fest (Commitment) und deckt erst auf, nachdem die
// Gegenseite geantwortet hat. Ein Angriff gelingt dann höchstens mit 1 : 1 000 000 je Versuch – und fällt sonst auf.

export const NONCE_LEN = 32
/** So lange darf eine Kopplung auf die Bestätigungen warten. */
export const PAIRING_TIMEOUT_MS = 2 * 60_000

const sha = (...parts: (Buffer | string)[]): Buffer => {
  const h = createHash('sha256')
  // Längen mitschreiben: sonst ließen sich Teile gegeneinander verschieben.
  for (const p of parts) {
    const b = typeof p === 'string' ? Buffer.from(p, 'utf8') : p
    const len = Buffer.alloc(4)
    len.writeUInt32BE(b.length)
    h.update(len).update(b)
  }
  return h.digest()
}

/** Gerätekennung = Fingerabdruck des öffentlichen Schlüssels; niemand kann sich eine fremde geben. */
export function deviceIdOf(publicKey: Buffer): string {
  return sha('stellwerk-device-v1', publicKey).subarray(0, 16).toString('hex')
}

export const newNonce = (): Buffer => randomBytes(NONCE_LEN)

export function commitment(publicKey: Buffer, nonce: Buffer): Buffer {
  return sha('stellwerk-pair-commit-v1', publicKey, nonce)
}

export function checkCommitment(hash: Buffer, publicKey: Buffer, nonce: Buffer): boolean {
  if (publicKey.length !== KEY_LEN || nonce.length !== NONCE_LEN || hash.length !== 32) return false
  return timingSafeEqual(hash, commitment(publicKey, nonce))
}

/** Sechsstelliger Code aus allem, was beide Seiten gesehen haben. */
export function pairingCode(
  init: { key: Buffer; nonce: Buffer },
  resp: { key: Buffer; nonce: Buffer },
): string {
  const h = sha('stellwerk-pair-code-v1', init.key, resp.key, init.nonce, resp.nonce)
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}
