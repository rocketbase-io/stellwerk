import { randomBytes } from 'node:crypto'
import { t } from '@shared/i18n'
import { keychainMessage } from '../keychainHint'
import {
  cleanDeviceName,
  cleanSize,
  cleanWireTabs,
  isRemoteMode,
  isTabId,
  parseAddress,
  parseRemoteId,
  remoteId,
  type PairingInfo,
  type RemoteDevice,
  type RemoteMode,
  type RemoteSession,
  type RemoteSettings,
  type RemoteState,
  type RemoteTab,
  type RemoteWatcher,
  type TermSize,
  type WireTab,
} from '@shared/remote'
import type { Discovery, FoundDevice } from './discovery'
import { Link, type Identity, type LinkEnd, type PeerInfo, type Socket } from './link'
import { generateKeyPair, KEY_LEN } from './noise'
import { deviceIdOf } from './pairing'
import type { Transport } from './transport'

// Kern der Geräte-Funktion. Kennt weder Electron noch Dateien: alles, was er von stellwerk braucht, kommt über
// `RemoteDeps`. Das ist zugleich die Liste der Rechte, die ein Plugin bräuchte, sollte dies einmal eines werden:
// Tabs lesen, Terminal-Ausgabe lesen, ins Terminal schreiben, Größe setzen.

/** Geheimnisse über den Schlüsselbund (wie bei den Plugins, `plugins/data.ts`). */
export interface Keychain {
  available(): Promise<boolean>
  encrypt(text: string): Promise<string>
  decrypt(data: string): Promise<string>
}

export interface RemoteDeps {
  settings(): RemoteSettings
  save(change: (s: RemoteSettings) => void): void
  keychain: Keychain
  /** Name des Rechners, falls der Nutzer keinen vergeben hat. */
  hostName(): string
  /** Eigene Adressen im lokalen Netz. */
  addresses(): string[]
  transport: Transport
  discovery: Discovery
  /** Eigene Tabs, wie sie gekoppelte Geräte sehen. */
  tabs(): WireTab[]
  /** Eigene Projekte mit dem Schlüssel ihres Repos (zum Zuordnen fremder Tabs). */
  groups(): { id: string; repo: string | null }[]
  /** Bisherige Ausgabe eines eigenen Terminals. */
  replay(tabId: string): string
  size(tabId: string): TermSize | null
  write(tabId: string, data: string): void
  /** Ein anderes Gerät steuert: dessen Größe gilt (null = wieder die eigene). */
  setOwner(tabId: string, size: TermSize | null): void
  /** Ausgabe eines entfernten Terminals an die Oberfläche. */
  output(remoteId: string, data: string): void
  onState(state: RemoteState): void
  /**
   * Anfrage eines gekoppelten Geräts beantworten (Übernehmen: Stand, Session, Code). Ein Fehler mit einem kurzen
   * Kennwort als Text geht als Ablehnung zurück.
   */
  serve?(kind: string, body: Record<string, unknown>): Promise<Answer>
  /** Gemerkte Ausgabe eines entfernten Terminals verwerfen (Kopplung aufgehoben). */
  forget?(remoteId: string): void
}

/** Antwort auf eine Anfrage: kleine Angaben als JSON, große Daten als Bytes daneben. */
export interface Answer {
  body: Record<string, unknown>
  blobs?: Record<string, Buffer>
}

export interface Reply {
  body: Record<string, unknown>
  blobs: Map<string, Buffer>
}

interface Pending {
  peer: string
  resolve(r: Reply): void
  reject(e: Error): void
  timer: NodeJS.Timeout
  parts: Map<string, Buffer[]>
  size: number
  /** Mehr Daten nimmt diese Anfrage nicht an. */
  max: number
}

interface Watch {
  mode: RemoteMode
}

/** Je Verbindung so viel ungesendete Ausgabe, bevor ein Zuschauer abgehängt wird. */
const MAX_BACKLOG = 16 * 1024 * 1024
const MAX_INPUT = 64 * 1024
/** Größte Antwort samt Daten (Transcript einer langen Session, Commits). */
export const MAX_TRANSFER = 256 * 1024 * 1024
const BLOB_CHUNK = 256 * 1024
/** Beim Senden großer Daten: so viel darf im Puffer stehen, bevor gewartet wird. */
const SEND_WINDOW = 4 * 1024 * 1024
/** Gleichzeitige Anfragen je Gerät. */
const MAX_SERVING = 2
/** Antworten ohne große Daten. */
const SMALL_REPLY = 1024 * 1024
/** So viele gefundene Geräte merkt sich die Liste (Bonjour-Einträge kann jeder im Netz erzeugen). */
const MAX_FOUND = 64
/** Nach „Trennen“ kann dasselbe Gerät den Tab so lange nicht wieder öffnen. */
const KICK_MS = 5 * 60_000
const RECONNECT_MS = 4000
const SLOW_RETRY_MS = 60_000
/** Eingehende Kopplungen: höchstens so viele je Zeitfenster. */
const PAIR_LIMIT = 5
const PAIR_WINDOW_MS = 10 * 60_000

export class RemoteService {
  private identity: Identity | null = null
  private port: number | null = null
  private starting: Promise<void> = Promise.resolve()
  private found = new Map<string, FoundDevice>()
  /** Offene, geprüfte Verbindungen je Gerät. */
  private links = new Map<string, Link>()
  private dialing = new Set<string>()
  private remoteTabs = new Map<string, WireTab[]>()
  /** Eigener Tab → Gerät → Art des Zugriffs. */
  private watchers = new Map<string, Map<string, Watch>>()
  /** Entfernte Tabs, die hier offen sind. */
  private sessions = new Map<string, RemoteSession>()
  private pairing: { link: Link; info: PairingInfo } | null = null
  private pairTimes: number[] = []
  private retry = new Map<string, NodeJS.Timeout>()
  private error: string | null = null
  /** Zuletzt gesendete Tab-Liste je Gerät. */
  private sentTabs = new Map<string, string>()
  /** Vom Ursprung beendete Sitzungen: nach einer neuen Verbindung nicht von selbst wieder öffnen. */
  private refused = new Set<string>()
  private tabsTimer: NodeJS.Timeout | null = null
  private lastState = ''
  /** Nur solange die Geräte-Ansicht offen ist, nimmt das Gerät Kopplungen von anderen an. */
  private pairable = false
  /** Getrennte Zuschauer (`tab|gerät`): bis zu diesem Zeitpunkt abgewiesen. */
  private kicked = new Map<string, number>()
  private pending = new Map<string, Pending>()
  private serving = new Map<string, number>()

  constructor(private deps: RemoteDeps) {}

  // ---------- Ein und aus ----------

  start(): Promise<void> {
    return this.deps.settings().enabled ? this.setEnabled(true) : Promise.resolve(this.emit())
  }

  /** Nacheinander: ein schnelles Aus-Ein darf sich nicht überholen. */
  setEnabled(on: boolean): Promise<void> {
    this.starting = this.starting.then(() => (on ? this.enable() : this.disable())).catch(() => undefined)
    return this.starting
  }

  setName(name: string): void {
    this.deps.save((s) => {
      s.deviceName = cleanDeviceName(name)
    })
    if (this.identity) {
      this.identity.name = this.name()
      for (const l of this.links.values()) l.send({ t: 'info', name: this.identity.name })
      // Der Name steht auch im Netz: nur die Anmeldung dort erneuern, Verbindungen bleiben.
      this.starting = this.starting
        .then(async () => {
          if (!this.identity || this.port === null) return
          await this.deps.discovery.stop()
          if (!this.identity || this.port === null) return
          this.deps.discovery.start(
            { id: this.identity.id, name: this.identity.name, port: this.port },
            { onFound: (d) => this.onFound(d), onLost: (id) => this.onLost(id) },
          )
        })
        .catch(() => undefined)
    }
    this.emit()
  }

  private name(): string {
    return this.deps.settings().deviceName || cleanDeviceName(this.deps.hostName()) || 'stellwerk'
  }

  private async enable(): Promise<void> {
    if (this.port !== null) return
    this.error = null
    try {
      this.identity = await this.loadIdentity()
      this.port = await this.deps.transport.listen((s) => this.accept(s))
      this.deps.save((s) => {
        s.enabled = true
      })
      this.deps.discovery.start(
        { id: this.identity.id, name: this.identity.name, port: this.port },
        { onFound: (d) => this.onFound(d), onLost: (id) => this.onLost(id) },
      )
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e)
      await this.disable(false)
    }
    this.emit()
  }

  private async disable(save = true): Promise<void> {
    this.kicked.clear()
    this.refused.clear()
    this.sentTabs.clear()
    if (save)
      this.deps.save((s) => {
        s.enabled = false
      })
    // Zuerst: ab hier wählt niemand mehr neu an.
    this.port = null
    for (const timer of this.retry.values()) clearTimeout(timer)
    this.retry.clear()
    this.pairing?.link.close()
    for (const l of [...this.links.values()]) l.close()
    this.found.clear()
    await Promise.allSettled([this.deps.discovery.stop(), this.deps.transport.stop()])
    this.identity = null
    this.emit()
  }

  /** Beim Beenden der App. */
  async stop(): Promise<void> {
    await this.starting
    if (this.port !== null) await this.disable(false)
  }

  /** Eigener Schlüssel: beim ersten Einschalten erzeugt, verschlüsselt im Store. */
  private async loadIdentity(): Promise<Identity> {
    const s = this.deps.settings()
    if (s.secret) {
      let secret: Buffer
      try {
        secret = Buffer.from(await this.deps.keychain.decrypt(s.secret), 'base64')
      } catch {
        // Schlüsselbund verweigert: nicht still einen neuen Schlüssel erzeugen, sonst wären alle Kopplungen weg.
        throw new Error(keychainMessage(t('remote:errors.keychain')))
      }
      if (secret.length === KEY_LEN) {
        const keys = generateKeyPair(secret)
        return { id: deviceIdOf(keys.public), name: this.name(), keys }
      }
    }
    if (!(await this.deps.keychain.available())) throw new Error(t('remote:errors.keychain'))
    const keys = generateKeyPair(randomBytes(KEY_LEN))
    const secret = await this.deps.keychain.encrypt(keys.secret.toString('base64'))
    const id = deviceIdOf(keys.public)
    this.deps.save((x) => {
      x.secret = secret
      x.deviceId = id
      x.peers = [] // zum alten Schlüssel gehörten andere Kopplungen
    })
    return { id, name: this.name(), keys }
  }

  // ---------- Verbindungen ----------

  private peerKey(id: string): Buffer | null {
    const p = this.deps.settings().peers.find((x) => x.id === id)
    return p ? Buffer.from(p.key, 'base64') : null
  }

  private events() {
    return {
      lookup: (id: string) => this.peerKey(id),
      onOpen: (l: Link) => this.onOpen(l),
      onMessage: (l: Link, m: Record<string, unknown>) => this.onMessage(l, m),
      onClose: (l: Link, why: LinkEnd) => this.onClose(l, why),
      acceptPairing: () => this.acceptPairing(),
      onPairingCode: (l: Link, peer: PeerInfo, code: string) => this.onPairingCode(l, peer, code),
      onPaired: (_l: Link, peer: PeerInfo) => this.onPaired(peer),
    }
  }

  private accept(socket: Socket): void {
    if (!this.identity) return socket.close()
    new Link(socket, this.identity, false, this.events())
  }

  private onFound(d: FoundDevice): void {
    if (!this.found.has(d.id) && !this.peerKey(d.id) && this.found.size >= MAX_FOUND) return
    this.found.set(d.id, d)
    this.emit()
    this.connectSoon(d.id, 0)
  }

  private onLost(id: string): void {
    this.found.delete(id)
    this.emit()
  }

  /** Gekoppeltes Gerät anwählen. Beide Seiten dürfen; die mit der größeren Kennung wartet kurz, damit es bei einer Verbindung bleibt. */
  private connectSoon(id: string, delay: number): void {
    if (!this.identity || this.port === null) return
    if (!this.peerKey(id) || this.links.has(id) || this.retry.has(id)) return
    const wait = delay + (this.identity.id < id ? 0 : 1500)
    this.retry.set(
      id,
      setTimeout(() => {
        this.retry.delete(id)
        void this.connect(id)
      }, wait),
    )
  }

  private async dial(d: FoundDevice): Promise<Socket | null> {
    for (const host of d.addresses) {
      try {
        return await this.deps.transport.dial(host, d.port)
      } catch {
        // nächste Adresse
      }
    }
    return null
  }

  private async connect(id: string): Promise<void> {
    const d = this.found.get(id)
    if (!this.identity || !d || !this.peerKey(id) || this.links.has(id) || this.dialing.has(id)) return
    this.dialing.add(id)
    this.emit()
    const socket = await this.dial(d)
    this.dialing.delete(id)
    if (!socket) {
      this.emit()
      return this.connectSoon(id, RECONNECT_MS)
    }
    if (!this.identity || this.port === null || this.links.has(id)) return socket.close()
    new Link(socket, this.identity, true, this.events(), { expect: id })
  }

  /** Verbindung von Hand (`host:port`), wenn das Netz die Suche nicht durchlässt. */
  async connectAddress(input: string): Promise<void> {
    const a = parseAddress(input)
    if (!this.identity || !a) {
      this.fail(t('remote:errors.address'))
      return
    }
    let socket: Socket
    try {
      socket = await this.deps.transport.dial(a.host, a.port)
    } catch {
      this.fail(t('remote:errors.unreachable'))
      return
    }
    if (!this.identity) return socket.close()
    this.error = null
    const link = new Link(socket, this.identity, true, this.events())
    this.manual.set(link, a)
  }

  /** Von Hand angewählte Verbindungen: ihre Gegenstelle wird wie ein gefundenes Gerät gemerkt. */
  private manual = new Map<Link, { host: string; port: number }>()

  private remember(link: Link): void {
    const a = this.manual.get(link)
    this.manual.delete(link)
    if (!a || !link.peerId || this.found.has(link.peerId)) return
    this.found.set(link.peerId, { id: link.peerId, name: link.peerName, port: a.port, addresses: [a.host] })
  }

  private onOpen(link: Link): void {
    // Zwischen Hallo und Handshake kann die Kopplung aufgehoben worden sein: nur wer jetzt noch gekoppelt ist.
    const key = this.peerKey(link.peerId)
    if (!this.identity || this.port === null || !key || !link.remoteKey?.equals(key)) return link.close()
    this.remember(link)
    const old = this.links.get(link.peerId)
    if (old) {
      // Beide haben gleichzeitig angewählt: es bleibt die Verbindung, die das Gerät mit der kleineren Kennung aufgebaut hat.
      const startedBy = (l: Link): string => (l.initiator ? this.identity!.id : l.peerId)
      if (startedBy(old) <= startedBy(link)) return link.close()
      this.links.delete(link.peerId)
      old.close()
    }
    this.links.set(link.peerId, link)
    link.send({ t: 'info', name: this.identity!.name })
    const tabs = this.deps.tabs()
    this.sentTabs.set(link.peerId, JSON.stringify(tabs))
    link.send({ t: 'tabs', tabs })
    // Was hier offen war, als die Verbindung abriss, wieder aufnehmen.
    for (const s of this.sessions.values()) {
      const p = parseRemoteId(s.remoteId)
      if (p?.deviceId !== link.peerId || this.refused.has(s.remoteId)) continue
      s.ended = false
      link.send({ t: 'open', tab: p.tabId, mode: s.mode, ...(s.mode === 'control' ? s.size : null) })
    }
    this.emit()
  }

  private onClose(link: Link, why: LinkEnd): void {
    if (this.pairing?.link === link) {
      const paired = this.peerKey(this.pairing.info.deviceId)
      this.pairing = null
      if (!paired)
        this.error = t(why === 'timeout' ? 'remote:errors.pairTimeout' : 'remote:errors.pairRefused')
    } else if (link.pairing && link.initiator && why !== 'closed') {
      this.error = t(why === 'version' ? 'remote:errors.version' : 'remote:errors.pairRefused')
    }
    this.remember(link)
    const id = link.peerId
    if (id && this.links.get(id) === link) {
      this.links.delete(id)
      this.sentTabs.delete(id)
      this.remoteTabs.delete(id)
      // Eigene Tabs, auf die das Gerät schaute, freigeben.
      for (const tabId of [...this.watchers.keys()]) this.unwatch(tabId, id, false)
      for (const s of this.sessions.values()) if (parseRemoteId(s.remoteId)?.deviceId === id) s.ended = true
      for (const [req, p] of [...this.pending]) if (p.peer === id) this.settle(req, new Error('offline'))
    }
    if (id && why === 'version') this.error = t('remote:errors.version')
    // „Unbekannt“ kann jeder im Netz behaupten: die Kopplung bleibt, es wird nur seltener neu versucht.
    else if (id) this.connectSoon(id, why === 'unknown' || why === 'protocol' ? SLOW_RETRY_MS : RECONNECT_MS)
    this.emit()
  }

  private fail(message: string): void {
    this.error = message
    this.emit()
  }

  // ---------- Kopplung ----------

  /** Geräte-Ansicht offen: nur dann darf ein anderes Gerät eine Kopplung anfragen. */
  setPairable(on: boolean): void {
    this.pairable = on
  }

  private acceptPairing(): boolean {
    if (!this.pairable) return false
    const now = Date.now()
    this.pairTimes = this.pairTimes.filter((x) => now - x < PAIR_WINDOW_MS)
    if (this.pairing || this.pairTimes.length >= PAIR_LIMIT) return false
    this.pairTimes.push(now)
    return true
  }

  /** Kopplung mit einem gefundenen Gerät beginnen. */
  async pair(deviceId: string): Promise<void> {
    const d = this.found.get(deviceId)
    if (!this.identity || !d || this.pairing) return
    this.error = null
    const socket = await this.dial(d)
    if (!socket) return this.fail(t('remote:errors.unreachable'))
    if (!this.identity || this.port === null || this.pairing) return socket.close()
    new Link(socket, this.identity, true, this.events(), { pair: true, expect: deviceId })
  }

  private onPairingCode(link: Link, peer: PeerInfo, code: string): void {
    if (this.pairing) return link.close('refused')
    this.pairing = { link, info: { deviceId: peer.id, deviceName: peer.name, code, confirmed: false } }
    this.emit()
  }

  /** Antwort des Nutzers: Code stimmt (oder nicht). */
  confirmPairing(ok: boolean): void {
    const p = this.pairing
    if (!p) return
    if (ok) p.info = { ...p.info, confirmed: true }
    p.link.confirmPairing(ok)
    // Abbrechen gilt auch, nachdem man selbst schon bestätigt hat und die Gegenseite noch aussteht.
    if (!ok) p.link.close('refused')
    this.emit()
  }

  private onPaired(peer: PeerInfo): void {
    this.deps.save((s) => {
      s.peers = [
        ...s.peers.filter((x) => x.id !== peer.id),
        { id: peer.id, name: peer.name, key: peer.key.toString('base64'), addedAt: Date.now() },
      ]
    })
    this.error = null
    this.emit()
    this.connectSoon(peer.id, 500)
  }

  private removePeer(id: string): void {
    this.deps.save((s) => {
      s.peers = s.peers.filter((x) => x.id !== id)
    })
    const timer = this.retry.get(id)
    if (timer) clearTimeout(timer)
    this.retry.delete(id)
    for (const rid of [...this.sessions.keys()])
      if (parseRemoteId(rid)?.deviceId === id) {
        this.sessions.delete(rid)
        this.deps.forget?.(rid)
      }
    // Auch Verbindungen, die noch im Aufbau sind, enden – sonst käme das Gerät nach dem Entkoppeln noch hinein.
    for (const tabId of [...this.watchers.keys()]) this.unwatch(tabId, id, false)
    this.remoteTabs.delete(id)
  }

  unpair(deviceId: string): void {
    const link = this.links.get(deviceId)
    link?.send({ t: 'unpaired' })
    this.removePeer(deviceId)
    // Kurz warten, damit die Nachricht noch hinausgeht.
    if (link) setTimeout(() => link.close(), 200)
    this.emit()
  }

  // ---------- Nachrichten ----------

  private onMessage(link: Link, m: Record<string, unknown>): void {
    const peer = link.peerId
    if (this.links.get(peer) !== link) return
    if (!this.peerKey(peer)) return link.close() // inzwischen entkoppelt
    const tab = isTabId(m.tab) ? m.tab : null
    switch (m.t) {
      case 'info': {
        const name = cleanDeviceName(m.name)
        if (name)
          this.deps.save((s) => {
            const p = s.peers.find((x) => x.id === peer)
            if (p) p.name = name
          })
        break
      }
      case 'tabs':
        this.remoteTabs.set(peer, cleanWireTabs(m.tabs))
        // Offenes, das es drüben nicht mehr gibt, ist zu Ende.
        for (const s of this.sessions.values()) {
          const p = parseRemoteId(s.remoteId)
          if (p?.deviceId === peer && !this.remoteTabs.get(peer)!.some((x) => x.id === p.tabId))
            s.ended = true
        }
        break
      case 'unpaired':
        this.removePeer(peer)
        link.close()
        break
      // --- als Ursprung: ein Gerät schaut auf unsere Tabs ---
      case 'open': {
        if (
          !tab ||
          !isRemoteMode(m.mode) ||
          !this.deps.tabs().some((x) => x.id === tab) ||
          this.isKicked(tab, peer)
        ) {
          if (tab) link.send({ t: 'end', tab })
          break
        }
        this.watch(tab, peer, m.mode, cleanSize(m.cols, m.rows))
        const size = this.deps.size(tab)
        link.send({ t: 'snapshot', tab, mode: m.mode, data: this.deps.replay(tab), ...size })
        break
      }
      case 'close':
        if (tab) this.unwatch(tab, peer, false)
        break
      case 'input':
        if (tab && this.watchers.get(tab)?.get(peer)?.mode === 'control')
          if (typeof m.data === 'string' && m.data.length <= MAX_INPUT) this.deps.write(tab, m.data)
        break
      case 'resize': {
        const size = cleanSize(m.cols, m.rows)
        if (tab && size && this.watchers.get(tab)?.get(peer)?.mode === 'control')
          this.deps.setOwner(tab, size)
        break
      }
      // --- als Zuschauer: Antworten auf das, was wir geöffnet haben ---
      case 'snapshot': {
        const s = tab && this.sessions.get(remoteId(peer, tab))
        if (!s || typeof m.data !== 'string') break
        s.ended = false
        s.size = cleanSize(m.cols, m.rows)
        if (isRemoteMode(m.mode)) s.mode = m.mode
        this.refused.delete(s.remoteId)
        // Erst der Zustand (das Terminal bekommt die Größe des Ursprungs), dann der Verlauf – geleert, er beginnt von vorn.
        this.emit()
        this.deps.output(s.remoteId, `\x1bc${m.data}`)
        return
      }
      case 'data':
        if (tab && typeof m.data === 'string' && this.sessions.has(remoteId(peer, tab)))
          this.deps.output(remoteId(peer, tab), m.data)
        return // kein neuer Zustand
      case 'size': {
        const s = tab && this.sessions.get(remoteId(peer, tab))
        if (s) s.size = cleanSize(m.cols, m.rows)
        break
      }
      case 'mode': {
        const s = tab && this.sessions.get(remoteId(peer, tab))
        if (s && isRemoteMode(m.mode)) s.mode = m.mode
        break
      }
      case 'end': {
        const s = tab && this.sessions.get(remoteId(peer, tab))
        if (s) {
          s.ended = true
          this.refused.add(s.remoteId)
        }
        break
      }
      case 'req':
        void this.answer(link, m)
        return
      case 'blob':
        this.onBlob(peer, m)
        return
      case 'res':
        this.onResult(peer, m)
        return
      default:
        return // Unbekanntes kommt von einer neueren Version: übergehen
    }
    this.emit()
  }

  // ---------- Anfragen (Übernehmen) ----------

  /** Anfrage an ein verbundenes Gerät; wirft mit einem kurzen Kennwort (`offline`, `timeout`, `tooLarge`, …). */
  request(
    deviceId: string,
    kind: string,
    body: Record<string, unknown>,
    timeoutMs = 60_000,
    maxBytes = SMALL_REPLY,
  ): Promise<Reply> {
    const link = this.links.get(deviceId)
    if (!link) return Promise.reject(new Error('offline'))
    const id = randomBytes(8).toString('hex')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, new Error('timeout')), timeoutMs)
      const max = Math.min(maxBytes, MAX_TRANSFER)
      this.pending.set(id, { peer: deviceId, resolve, reject, timer, parts: new Map(), size: 0, max })
      link.send({ t: 'req', id, kind, body })
    })
  }

  private settle(id: string, result: Reply | Error): void {
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    clearTimeout(p.timer)
    if (result instanceof Error) p.reject(result)
    else p.resolve(result)
  }

  private onBlob(peer: string, m: Record<string, unknown>): void {
    const p = typeof m.id === 'string' ? this.pending.get(m.id) : undefined
    if (!p || p.peer !== peer || typeof m.name !== 'string' || typeof m.data !== 'string') return
    const data = Buffer.from(m.data, 'base64')
    p.size += data.length
    if (p.size > p.max || m.name.length > 200 || p.parts.size > 5000)
      return this.settle(m.id as string, new Error('tooLarge'))
    const list = p.parts.get(m.name)
    if (list) list.push(data)
    else p.parts.set(m.name, [data])
  }

  private onResult(peer: string, m: Record<string, unknown>): void {
    const id = typeof m.id === 'string' ? m.id : ''
    const p = this.pending.get(id)
    if (!p || p.peer !== peer) return
    if (m.ok !== true)
      return this.settle(id, new Error(typeof m.error === 'string' ? m.error.slice(0, 40) : 'failed'))
    const body = typeof m.body === 'object' && m.body !== null ? (m.body as Record<string, unknown>) : {}
    const blobs = new Map([...p.parts].map(([name, list]) => [name, Buffer.concat(list)]))
    this.settle(id, { body, blobs })
  }

  /** Anfrage eines gekoppelten Geräts beantworten; große Daten gehen in Stücken, ohne den Puffer zu füllen. */
  private async answer(link: Link, m: Record<string, unknown>): Promise<void> {
    const id = typeof m.id === 'string' && /^[a-f0-9]{16}$/.test(m.id) ? m.id : null
    if (!id) return
    const peer = link.peerId
    const busy = this.serving.get(peer) ?? 0
    if (!this.deps.serve || typeof m.kind !== 'string' || busy >= MAX_SERVING)
      return link.send({ t: 'res', id, ok: false, error: busy >= MAX_SERVING ? 'busy' : 'unsupported' })
    this.serving.set(peer, busy + 1)
    try {
      const body = typeof m.body === 'object' && m.body !== null ? (m.body as Record<string, unknown>) : {}
      const answer = await this.deps.serve(m.kind, body)
      for (const [name, data] of Object.entries(answer.blobs ?? {}))
        // Auch eine leere Datei bekommt ein Stück – sonst fehlte sie beim Empfänger.
        for (let at = 0; at === 0 || at < data.length; at += BLOB_CHUNK) {
          while (link.open && link.buffered() > SEND_WINDOW) await new Promise((r) => setTimeout(r, 15))
          if (!link.open) return
          link.send({ t: 'blob', id, name, data: data.subarray(at, at + BLOB_CHUNK).toString('base64') })
        }
      link.send({ t: 'res', id, ok: true, body: answer.body })
    } catch (e) {
      // Nur ein Kennwort hinaus, nie eine Meldung mit Pfaden.
      const code = e instanceof Error && /^[a-zA-Z]{1,30}$/.test(e.message) ? e.message : 'failed'
      link.send({ t: 'res', id, ok: false, error: code })
    } finally {
      const n = (this.serving.get(peer) ?? 1) - 1
      if (n > 0) this.serving.set(peer, n)
      else this.serving.delete(peer)
    }
  }

  // ---------- Ursprung: eigene Tabs ----------

  private watch(tabId: string, peer: string, mode: RemoteMode, size: TermSize | null): void {
    let all = this.watchers.get(tabId)
    if (!all) this.watchers.set(tabId, (all = new Map()))
    const was = all.get(peer)?.mode
    if (mode === 'control') {
      // Nur ein Gerät steuert: ein anderes liest ab jetzt.
      for (const [other, w] of all)
        if (other !== peer && w.mode === 'control') {
          w.mode = 'read'
          this.links.get(other)?.send({ t: 'mode', tab: tabId, mode: 'read' })
        }
      if (size) this.deps.setOwner(tabId, size)
    } else if (was === 'control') this.deps.setOwner(tabId, null)
    all.set(peer, { mode })
  }

  private unwatch(tabId: string, peer: string, tell: boolean): void {
    const all = this.watchers.get(tabId)
    const w = all?.get(peer)
    if (!all || !w) return
    all.delete(peer)
    if (!all.size) this.watchers.delete(tabId)
    if (w.mode === 'control') this.deps.setOwner(tabId, null)
    if (tell) this.links.get(peer)?.send({ t: 'end', tab: tabId })
  }

  /** Ausgabe eines eigenen Terminals: an alle, die zuschauen. */
  output(tabId: string, data: string): void {
    const all = this.watchers.get(tabId)
    if (!all) return
    for (const peer of [...all.keys()]) {
      const link = this.links.get(peer)
      if (!link) continue
      if (link.buffered() > MAX_BACKLOG) {
        // Kommt nicht hinterher (schlechtes WLAN): lieber abhängen, als den Speicher zu füllen.
        this.unwatch(tabId, peer, true)
        this.emit()
        continue
      }
      link.send({ t: 'data', tab: tabId, data })
    }
  }

  /** Größe eines eigenen Terminals hat sich geändert. */
  sizeChanged(tabId: string, size: TermSize): void {
    const all = this.watchers.get(tabId)
    if (all) for (const peer of all.keys()) this.links.get(peer)?.send({ t: 'size', tab: tabId, ...size })
  }

  /** Eigene Tabs haben sich geändert (gebündelt, nur wenn es für andere sichtbar ist). */
  tabsChanged(): void {
    if (!this.links.size && !this.watchers.size) return
    if (this.tabsTimer) return
    this.tabsTimer = setTimeout(() => {
      this.tabsTimer = null
      const tabs = this.deps.tabs()
      const ids = new Set(tabs.map((x) => x.id))
      for (const tabId of [...this.watchers.keys()])
        if (!ids.has(tabId))
          for (const peer of [...this.watchers.get(tabId)!.keys()]) this.unwatch(tabId, peer, true)
      const json = JSON.stringify(tabs)
      for (const [id, l] of this.links) {
        if (this.sentTabs.get(id) === json) continue
        this.sentTabs.set(id, json)
        l.send({ t: 'tabs', tabs })
      }
      this.emit()
    }, 300)
  }

  private isKicked(tabId: string, peer: string): boolean {
    const until = this.kicked.get(`${tabId}|${peer}`)
    if (until && until > Date.now()) return true
    this.kicked.delete(`${tabId}|${peer}`)
    return false
  }

  /** Zuschauer eines eigenen Tabs trennen (alle oder ein Gerät); sie kommen einige Minuten nicht wieder hinein. */
  kick(tabId: string, deviceId?: string): void {
    for (const peer of [...(this.watchers.get(tabId)?.keys() ?? [])])
      if (!deviceId || deviceId === peer) {
        this.kicked.set(`${tabId}|${peer}`, Date.now() + KICK_MS)
        this.unwatch(tabId, peer, true)
      }
    this.emit()
  }

  /** Wird der eigene Tab gerade von einem anderen Gerät gesteuert? */
  controlled(tabId: string): boolean {
    for (const w of this.watchers.get(tabId)?.values() ?? []) if (w.mode === 'control') return true
    return false
  }

  // ---------- Zuschauer: Tabs anderer Geräte ----------

  /** Entfernten Tab öffnen oder die Art des Zugriffs wechseln. */
  open(rid: string, mode: RemoteMode, size: TermSize | null): void {
    const p = parseRemoteId(rid)
    const link = p && this.links.get(p.deviceId)
    if (!p || !link) return
    this.refused.delete(rid)
    const s = this.sessions.get(rid)
    if (s) s.mode = mode
    else this.sessions.set(rid, { remoteId: rid, mode, size: null, ended: false })
    link.send({ t: 'open', tab: p.tabId, mode, ...(mode === 'control' ? size : null) })
    this.emit()
  }

  close(rid: string): void {
    const p = parseRemoteId(rid)
    if (!p || !this.sessions.delete(rid)) return
    this.refused.delete(rid)
    this.links.get(p.deviceId)?.send({ t: 'close', tab: p.tabId })
    this.emit()
  }

  /** Eingabe im entfernten Terminal; beim Lesen geht nichts hinaus. */
  write(rid: string, data: string): void {
    const p = parseRemoteId(rid)
    const s = this.sessions.get(rid)
    if (!p || !s || s.mode !== 'control' || s.ended || data.length > MAX_INPUT) return
    this.links.get(p.deviceId)?.send({ t: 'input', tab: p.tabId, data })
  }

  resize(rid: string, cols: number, rows: number): void {
    const p = parseRemoteId(rid)
    const s = this.sessions.get(rid)
    const size = cleanSize(cols, rows)
    if (!p || !s || !size || s.mode !== 'control' || s.ended) return
    s.size = size
    this.links.get(p.deviceId)?.send({ t: 'resize', tab: p.tabId, ...size })
  }

  // ---------- Zustand ----------

  state(): RemoteState {
    const s = this.deps.settings()
    const devices = new Map<string, RemoteDevice>()
    for (const p of s.peers)
      devices.set(p.id, {
        id: p.id,
        name: p.name,
        paired: true,
        status: this.links.has(p.id) ? 'online' : this.dialing.has(p.id) ? 'connecting' : 'offline',
        visible: this.found.has(p.id),
      })
    for (const d of this.found.values())
      if (!devices.has(d.id))
        devices.set(d.id, { id: d.id, name: d.name, paired: false, status: 'offline', visible: true })
    const groups = this.deps.groups()
    const tabs: RemoteTab[] = []
    for (const [peer, list] of this.remoteTabs) {
      const deviceName = devices.get(peer)?.name ?? peer.slice(0, 8)
      for (const x of list)
        tabs.push({
          ...x,
          remoteId: remoteId(peer, x.id),
          deviceId: peer,
          deviceName,
          groupId: (x.repo && groups.find((g) => g.repo === x.repo)?.id) || null,
        })
    }
    const watchers: RemoteWatcher[] = []
    for (const [tabId, all] of this.watchers)
      for (const [peer, w] of all)
        watchers.push({
          tabId,
          deviceId: peer,
          deviceName: devices.get(peer)?.name ?? peer.slice(0, 8),
          mode: w.mode,
        })
    return {
      enabled: this.port !== null,
      deviceId: this.identity?.id ?? s.deviceId,
      deviceName: this.name(),
      port: this.port,
      addresses: this.port === null ? [] : this.deps.addresses(),
      devices: [...devices.values()],
      tabs,
      watchers,
      sessions: [...this.sessions.values()].map((x) => ({ ...x })),
      pairing: this.pairing?.info ?? null,
      error: this.error,
    }
  }

  private emit(): void {
    const state = this.state()
    const json = JSON.stringify(state)
    if (json === this.lastState) return
    this.lastState = json
    this.deps.onState(state)
  }

  /** Fehlermeldung in der Oberfläche schließen. */
  clearError(): void {
    this.error = null
    this.emit()
  }
}
