import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
} from 'node:crypto'

// Noise_KK_25519_AESGCM_SHA256 (noiseprotocol.org, Revision 34) aus den Bausteinen von `node:crypto`.
// KK: beide Seiten kennen den festen Schlüssel der anderen schon (aus der Kopplung) – die Verbindung ist damit
// beidseitig geprüft, und frische Schlüssel je Verbindung schützen frühere Mitschnitte. AES-GCM statt ChaCha20,
// weil Electrons Node ChaCha20-Poly1305 nicht anbietet. Geprüft gegen die Testvektoren von cacophony
// (`test/fixtures/noise-kk.json`). Dieselbe Schicht sprechen später Server-Weg und iOS-App (CryptoKit kann alles davon).

const NAME = 'Noise_KK_25519_AESGCM_SHA256'
export const KEY_LEN = 32
const TAG_LEN = 16
/** Größte Noise-Nachricht laut Spezifikation. */
export const MAX_MESSAGE = 65535
/** Größter Klartext je Nachricht. */
export const MAX_PLAINTEXT = MAX_MESSAGE - TAG_LEN

const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const SPKI = Buffer.from('302a300506032b656e032100', 'hex')

export interface KeyPair {
  secret: Buffer
  public: Buffer
}

const raw = (b: Buffer, name: string): Buffer => {
  if (b.length !== KEY_LEN) throw new Error(`invalid ${name}`)
  return b
}

/** Öffentlicher Schlüssel zu einem geheimen X25519-Schlüssel. */
export function publicKey(secret: Buffer): Buffer {
  const key = createPrivateKey({
    key: Buffer.concat([PKCS8, raw(secret, 'secret key')]),
    format: 'der',
    type: 'pkcs8',
  })
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(SPKI.length)
}

export function generateKeyPair(secret: Buffer = randomBytes(KEY_LEN)): KeyPair {
  return { secret, public: publicKey(secret) }
}

function dh(secret: Buffer, pub: Buffer): Buffer {
  const out = diffieHellman({
    privateKey: createPrivateKey({ key: Buffer.concat([PKCS8, secret]), format: 'der', type: 'pkcs8' }),
    publicKey: createPublicKey({
      key: Buffer.concat([SPKI, raw(pub, 'public key')]),
      format: 'der',
      type: 'spki',
    }),
  })
  // Punkt kleiner Ordnung ergibt nur Nullen: so ein Schlüssel trägt nichts zum Geheimnis bei.
  if (out.every((b) => b === 0)) throw new Error('invalid public key')
  return out
}

const sha = (...parts: Buffer[]): Buffer => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest()
}
const hmac = (key: Buffer, ...parts: Buffer[]): Buffer => {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest()
}

/** HKDF wie in Noise: zwei Ausgaben aus Verkettungsschlüssel und Eingabe. */
function hkdf(ck: Buffer, input: Buffer): [Buffer, Buffer] {
  const temp = hmac(ck, input)
  const a = hmac(temp, Buffer.from([1]))
  return [a, hmac(temp, a, Buffer.from([2]))]
}

/** 96 Bit: 32 Nullbits, dann der Zähler (big endian) – so legt Noise es für AES-GCM fest. */
function nonce(n: bigint): Buffer {
  const b = Buffer.alloc(12)
  b.writeBigUInt64BE(n, 4)
  return b
}

const MAX_NONCE = 2n ** 64n - 1n

function seal(key: Buffer, n: bigint, ad: Buffer, plain: Buffer): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce(n), { authTagLength: TAG_LEN })
  c.setAAD(ad)
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()])
}

function open(key: Buffer, n: bigint, ad: Buffer, data: Buffer): Buffer {
  if (data.length < TAG_LEN) throw new Error('message too short')
  const d = createDecipheriv('aes-256-gcm', key, nonce(n), { authTagLength: TAG_LEN })
  d.setAAD(ad)
  d.setAuthTag(data.subarray(data.length - TAG_LEN))
  return Buffer.concat([d.update(data.subarray(0, data.length - TAG_LEN)), d.final()])
}

/** Eine Richtung der fertigen Verbindung: Schlüssel und Zähler. */
export class CipherState {
  private n = 0n
  constructor(private key: Buffer) {}

  encrypt(plain: Buffer): Buffer {
    if (plain.length > MAX_PLAINTEXT) throw new Error('message too long')
    if (this.n >= MAX_NONCE) throw new Error('nonce exhausted')
    return seal(this.key, this.n++, Buffer.alloc(0), plain)
  }

  /** Wirft bei jeder Veränderung, Wiederholung oder falschen Reihenfolge. */
  decrypt(data: Buffer): Buffer {
    if (data.length > MAX_MESSAGE) throw new Error('message too long')
    if (this.n >= MAX_NONCE) throw new Error('nonce exhausted')
    const out = open(this.key, this.n, Buffer.alloc(0), data)
    this.n += 1n
    return out
  }
}

export interface Session {
  send: CipherState
  receive: CipherState
  /** Bindet die Verbindung an genau diesen Handshake. */
  hash: Buffer
}

export interface HandshakeOptions {
  initiator: boolean
  /** Eigener fester Schlüssel. */
  local: KeyPair
  /** Fester öffentlicher Schlüssel der Gegenseite (aus der Kopplung). */
  remote: Buffer
  /** Beide Seiten müssen dasselbe angeben (Protokollversion, Gerätekennungen). */
  prologue: Buffer
  /** Nur für Tests mit festen Vektoren. */
  ephemeral?: KeyPair
}

/**
 * Handshake KK in zwei Nachrichten: der Anrufer schreibt die erste und liest die zweite, der Angerufene umgekehrt.
 * Danach liefert `finish()` die beiden Richtungen.
 */
export class Handshake {
  private h: Buffer
  private ck: Buffer
  private key: Buffer | null = null
  private n = 0n
  private e: KeyPair
  private re: Buffer | null = null
  private step = 0

  constructor(private o: HandshakeOptions) {
    raw(o.remote, 'remote key')
    this.h = Buffer.alloc(KEY_LEN)
    Buffer.from(NAME, 'ascii').copy(this.h) // kürzer als der Hash: mit Nullen aufgefüllt
    this.ck = this.h
    this.mixHash(o.prologue)
    // Vorab bekannt: erst der Schlüssel des Anrufers, dann der des Angerufenen.
    this.mixHash(o.initiator ? o.local.public : o.remote)
    this.mixHash(o.initiator ? o.remote : o.local.public)
    this.e = o.ephemeral ?? generateKeyPair()
  }

  private mixHash(data: Buffer): void {
    this.h = sha(this.h, data)
  }

  private mixKey(input: Buffer): void {
    const [ck, key] = hkdf(this.ck, input)
    this.ck = ck
    this.key = key
    this.n = 0n
  }

  private encryptAndHash(plain: Buffer): Buffer {
    const out = this.key ? seal(this.key, this.n++, this.h, plain) : plain
    this.mixHash(out)
    return out
  }

  private decryptAndHash(data: Buffer): Buffer {
    const out = this.key ? open(this.key, this.n++, this.h, data) : data
    this.mixHash(data)
    return out
  }

  /** Nächste eigene Nachricht (Anrufer: die erste, Angerufener: die zweite). */
  write(payload: Buffer = Buffer.alloc(0)): Buffer {
    const { initiator, local, remote } = this.o
    if (this.step !== (initiator ? 0 : 1)) throw new Error('handshake out of order')
    this.step += 1
    this.mixHash(this.e.public)
    if (initiator) {
      this.mixKey(dh(this.e.secret, remote)) // es
      this.mixKey(dh(local.secret, remote)) // ss
    } else {
      this.mixKey(dh(this.e.secret, this.re!)) // ee
      this.mixKey(dh(this.e.secret, remote)) // se
    }
    return Buffer.concat([this.e.public, this.encryptAndHash(payload)])
  }

  /** Nachricht der Gegenseite; wirft, wenn sie nicht zum erwarteten Schlüssel passt. */
  read(message: Buffer): Buffer {
    const { initiator, local, remote } = this.o
    if (this.step !== (initiator ? 1 : 0)) throw new Error('handshake out of order')
    if (message.length < KEY_LEN || message.length > MAX_MESSAGE) throw new Error('invalid handshake message')
    this.step += 1
    this.re = Buffer.from(message.subarray(0, KEY_LEN))
    this.mixHash(this.re)
    if (initiator) {
      this.mixKey(dh(this.e.secret, this.re)) // ee
      this.mixKey(dh(local.secret, this.re)) // se
    } else {
      this.mixKey(dh(local.secret, this.re)) // es
      this.mixKey(dh(local.secret, remote)) // ss
    }
    return this.decryptAndHash(message.subarray(KEY_LEN))
  }

  finish(): Session {
    if (this.step !== 2) throw new Error('handshake not finished')
    const [a, b] = hkdf(this.ck, Buffer.alloc(0))
    // Erster Schlüssel: Anrufer → Angerufener.
    const [out, back] = this.o.initiator ? [a, b] : [b, a]
    return { send: new CipherState(out), receive: new CipherState(back), hash: this.h }
  }
}
