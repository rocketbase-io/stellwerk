import { cleanDeviceName, isDeviceId, isKey, REMOTE_PROTOCOL } from '@shared/remote'
import { Handshake, MAX_PLAINTEXT, type KeyPair, type Session } from './noise'
import { checkCommitment, commitment, deviceIdOf, newNonce, pairingCode, PAIRING_TIMEOUT_MS } from './pairing'

// Eine Verbindung zu einem anderen Gerät, unabhängig vom Transportweg (`Socket`): erst ein Hallo im Klartext
// (Version, Kennung, Zweck), dann entweder die Kopplung oder der Noise-Handshake und danach nur noch Verschlüsseltes.

/** Was der Transport liefern muss (WebSocket im WLAN, später derselbe Zuschnitt über einen Server). */
export interface Socket {
  send(data: Buffer | string): void
  close(): void
  onMessage(cb: (data: Buffer | string) => void): void
  onClose(cb: () => void): void
  /** Noch nicht gesendete Bytes. */
  buffered(): number
  readonly address: string
}

export interface Identity {
  id: string
  name: string
  keys: KeyPair
}

export interface PeerInfo {
  id: string
  name: string
  key: Buffer
}

export type LinkEnd =
  | 'closed'
  | 'version'
  | 'unknown' // Gegenseite kennt uns nicht (oder wir sie nicht)
  | 'refused' // Kopplung abgelehnt
  | 'timeout'
  | 'protocol'

export interface LinkEvents {
  /** Öffentlicher Schlüssel eines gekoppelten Geräts; null = nicht gekoppelt. */
  lookup(id: string): Buffer | null
  /** Verschlüsselte Verbindung steht. */
  onOpen(link: Link): void
  onMessage(link: Link, msg: Record<string, unknown>): void
  onClose(link: Link, why: LinkEnd): void
  /** Eingehende Kopplung annehmen? (aus, schon eine offen, zu viele Versuche → false) */
  acceptPairing?(link: Link): boolean
  /** Beide Schlüssel liegen vor: Code zeigen. Die Antwort kommt über `confirmPairing()`. */
  onPairingCode?(link: Link, peer: PeerInfo, code: string): void
  /** Beide Seiten haben bestätigt. */
  onPaired?(link: Link, peer: PeerInfo): void
}

const HANDSHAKE_TIMEOUT_MS = 10_000
/** Größte zusammengesetzte Nachricht. */
export const MAX_APP_MESSAGE = 8 * 1024 * 1024
const MAX_PLAIN_FRAME = 4096

type Stage = 'hello' | 'pair' | 'handshake' | 'open' | 'closed'

export class Link {
  private stage: Stage = 'hello'
  private session: Session | null = null
  private handshake: Handshake | null = null
  private timer: NodeJS.Timeout | null = null
  private parts: Buffer[] = []
  private partsSize = 0
  private mode: 'session' | 'pair'
  /** Kopplung: eigener Zufallswert, Festlegung des Anrufers, Daten der Gegenseite. */
  private nonce = newNonce()
  private commit: Buffer | null = null
  private pairPeer: PeerInfo | null = null
  private ownOk = false
  private peerOk = false
  /** Antwortende Seite: offen gilt erst, wenn die erste Nachricht der Gegenseite entschlüsselt ist. */
  private confirmed = false
  /** Schlüssel, mit dem der Handshake lief (der beim Hallo gemerkte der Gegenseite). */
  remoteKey: Buffer | null = null
  /** Kennung der Gegenseite; nach `onOpen` geprüft. */
  peerId = ''
  /** Name aus dem Hallo – bis zur Bestätigung nur eine Behauptung. */
  peerName = ''

  constructor(
    private socket: Socket,
    private self: Identity,
    readonly initiator: boolean,
    private events: LinkEvents,
    opts: { pair?: boolean; expect?: string } = {},
  ) {
    this.mode = opts.pair ? 'pair' : 'session'
    this.expect = opts.expect ?? null
    socket.onMessage((d) => {
      try {
        this.receive(d)
      } catch {
        this.end('protocol')
      }
    })
    socket.onClose(() => this.end('closed'))
    this.arm(HANDSHAKE_TIMEOUT_MS)
    if (initiator) this.sendHello()
  }

  private expect: string | null

  get address(): string {
    return this.socket.address
  }
  get open(): boolean {
    return this.stage === 'open' && this.confirmed
  }
  get pairing(): boolean {
    return this.mode === 'pair'
  }
  buffered(): number {
    return this.socket.buffered()
  }

  private arm(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.end('timeout'), ms)
  }

  private plain(msg: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(msg))
  }

  private sendHello(): void {
    this.plain({ t: 'hello', v: REMOTE_PROTOCOL, mode: this.mode, id: this.self.id, name: this.self.name })
  }

  /** Verschlüsselt senden; große Nachrichten gehen in Stücken (Noise erlaubt 64 KB je Nachricht). */
  send(msg: Record<string, unknown>): void {
    if (this.stage !== 'open' || !this.session || !this.confirmed) return
    const data = Buffer.from(JSON.stringify(msg), 'utf8')
    if (data.length > MAX_APP_MESSAGE) throw new Error('message too large')
    const step = MAX_PLAINTEXT - 1
    for (let at = 0; at === 0 || at < data.length; at += step) {
      const last = at + step >= data.length
      const chunk = Buffer.concat([Buffer.from([last ? 1 : 0]), data.subarray(at, at + step)])
      this.socket.send(this.session.send.encrypt(chunk))
    }
  }

  close(why: LinkEnd = 'closed'): void {
    this.end(why)
  }

  private end(why: LinkEnd): void {
    if (this.stage === 'closed') return
    this.stage = 'closed'
    if (this.timer) clearTimeout(this.timer)
    this.session = null
    this.parts = []
    try {
      this.socket.close()
    } catch {
      // schon zu
    }
    this.events.onClose(this, why)
  }

  private receive(data: Buffer | string): void {
    if (this.stage === 'closed') return
    if (this.stage === 'open') return this.receiveSecure(data)
    if (this.stage === 'handshake') return this.receiveHandshake(data)
    if (typeof data !== 'string' || data.length > MAX_PLAIN_FRAME) return this.end('protocol')
    const msg: unknown = JSON.parse(data)
    if (typeof msg !== 'object' || msg === null) return this.end('protocol')
    const m = msg as Record<string, unknown>
    if (this.stage === 'hello') return this.receiveHello(m)
    this.receivePair(m)
  }

  private receiveHello(m: Record<string, unknown>): void {
    if (m.t === 'no') {
      // Wer abgelehnt hat (nur ein Hinweis für die Liste der Geräte, ungeprüft wie alles im Hallo).
      if (isDeviceId(m.id) && m.id !== this.self.id && (!this.expect || this.expect === m.id)) {
        this.peerId = m.id
        this.peerName = cleanDeviceName(m.name) || m.id.slice(0, 8)
      }
      return this.end(m.why === 'version' ? 'version' : m.why === 'refused' ? 'refused' : 'unknown')
    }
    if (m.t !== 'hello' || !isDeviceId(m.id) || m.id === this.self.id) return this.end('protocol')
    this.peerId = m.id
    this.peerName = cleanDeviceName(m.name) || m.id.slice(0, 8)
    if (m.v !== REMOTE_PROTOCOL) {
      this.plain({ t: 'no', why: 'version', id: this.self.id, name: this.self.name })
      return this.end('version')
    }
    if (this.initiator) {
      if (m.mode !== this.mode || (this.expect && this.expect !== m.id)) return this.end('protocol')
    } else {
      if (m.mode !== 'session' && m.mode !== 'pair') return this.end('protocol')
      this.mode = m.mode
    }
    if (this.mode === 'pair') {
      if (!this.initiator) {
        if (!this.events.acceptPairing?.(this)) {
          this.plain({ t: 'no', why: 'refused' })
          return this.end('refused')
        }
        this.sendHello()
      }
      this.stage = 'pair'
      this.arm(PAIRING_TIMEOUT_MS)
      if (this.initiator)
        this.plain({ t: 'commit', hash: commitment(this.self.keys.public, this.nonce).toString('base64') })
      return
    }
    const key = this.events.lookup(m.id)
    if (!key) {
      if (!this.initiator) this.plain({ t: 'no', why: 'unknown', id: this.self.id, name: this.self.name })
      return this.end('unknown')
    }
    this.remoteKey = key
    const [a, b] = this.initiator ? [this.self.id, m.id] : [m.id, this.self.id]
    this.handshake = new Handshake({
      initiator: this.initiator,
      local: this.self.keys,
      remote: key,
      prologue: Buffer.from(`stellwerk-remote/${REMOTE_PROTOCOL}/${a}/${b}`, 'utf8'),
    })
    this.stage = 'handshake'
    if (this.initiator) this.socket.send(this.handshake.write())
    else this.sendHello()
  }

  private receiveHandshake(data: Buffer | string): void {
    if (typeof data === 'string') {
      // Die Gegenseite kennt uns nicht (mehr).
      const m = JSON.parse(data.slice(0, MAX_PLAIN_FRAME)) as Record<string, unknown>
      return this.end(m.t === 'no' && m.why === 'unknown' ? 'unknown' : 'protocol')
    }
    const hs = this.handshake!
    try {
      hs.read(data)
      if (!this.initiator) this.socket.send(hs.write())
    } catch {
      // Passt nicht zum gemerkten Schlüssel: für uns ein unbekanntes Gerät.
      return this.end('unknown')
    }
    this.session = hs.finish()
    this.handshake = null
    this.stage = 'open'
    // Die erste Handshake-Nachricht lässt sich wiederholen (wer sie mitgeschnitten hat, kann sie erneut schicken):
    // wer antwortet, wartet deshalb, bis die Gegenseite mit den neuen Schlüsseln etwas Entschlüsselbares schickt.
    if (this.initiator) this.confirm()
  }

  private confirm(): void {
    this.confirmed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.events.onOpen(this)
  }

  private receiveSecure(data: Buffer | string): void {
    if (typeof data === 'string' || !this.session) return this.end('protocol')
    const chunk = this.session.receive.decrypt(data)
    if (chunk.length < 1) return this.end('protocol')
    if (!this.confirmed) this.confirm()
    if (this.stage !== 'open' || !this.session) return // beim Öffnen als doppelte Verbindung geschlossen
    this.partsSize += chunk.length - 1
    if (this.partsSize > MAX_APP_MESSAGE) return this.end('protocol')
    this.parts.push(chunk.subarray(1))
    if (chunk[0] !== 1) return
    const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
    this.parts = []
    this.partsSize = 0
    const msg: unknown = JSON.parse(all.toString('utf8'))
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return this.end('protocol')
    this.events.onMessage(this, msg as Record<string, unknown>)
  }

  // ---------- Kopplung ----------

  private keyOf(m: Record<string, unknown>): { key: Buffer; nonce: Buffer } | null {
    if (!isKey(m.key) || !isKey(m.nonce)) return null
    return { key: Buffer.from(m.key, 'base64'), nonce: Buffer.from(m.nonce, 'base64') }
  }

  private receivePair(m: Record<string, unknown>): void {
    if (m.t === 'no') return this.end('refused')
    const own = { key: this.self.keys.public, nonce: this.nonce }
    const reveal = { t: '', key: own.key.toString('base64'), nonce: own.nonce.toString('base64') }
    if (m.t === 'commit' && !this.initiator && !this.commit) {
      // Der Anrufer hat sich festgelegt – erst jetzt geben wir unseren Schlüssel heraus.
      if (!isKey(m.hash)) return this.end('protocol')
      this.commit = Buffer.from(m.hash, 'base64')
      return this.plain({ ...reveal, t: 'key' })
    }
    if (m.t === 'key' && this.initiator && !this.pairPeer) {
      const peer = this.keyOf(m)
      if (!peer) return this.end('protocol')
      this.plain({ ...reveal, t: 'reveal' })
      return this.showCode(peer, pairingCode(own, peer))
    }
    if (m.t === 'reveal' && !this.initiator && this.commit && !this.pairPeer) {
      const peer = this.keyOf(m)
      if (!peer || !checkCommitment(this.commit, peer.key, peer.nonce)) return this.end('protocol')
      return this.showCode(peer, pairingCode(peer, own))
    }
    if (m.t === 'ok' && this.pairPeer && !this.peerOk) {
      this.peerOk = true
      return this.maybePaired()
    }
    this.end('protocol')
  }

  private showCode(peer: { key: Buffer }, code: string): void {
    // Die Kennung muss zum Schlüssel gehören, sonst könnte sich jemand als bekanntes Gerät ausgeben.
    if (deviceIdOf(peer.key) !== this.peerId) return this.end('protocol')
    this.pairPeer = { id: this.peerId, name: this.peerName, key: peer.key }
    this.events.onPairingCode?.(this, this.pairPeer, code)
  }

  /** Antwort des Nutzers auf den Code. */
  confirmPairing(ok: boolean): void {
    if (this.stage !== 'pair' || !this.pairPeer || this.ownOk) return
    if (!ok) {
      this.plain({ t: 'no', why: 'refused' })
      return this.end('refused')
    }
    this.ownOk = true
    this.plain({ t: 'ok' })
    this.maybePaired()
  }

  private maybePaired(): void {
    if (!this.ownOk || !this.peerOk || !this.pairPeer) return
    const peer = this.pairPeer
    this.events.onPaired?.(this, peer)
    // Die Gegenseite schließt ebenfalls; kurz warten, damit unser „ok“ sicher ankommt.
    setTimeout(() => this.end('closed'), 200)
  }
}
