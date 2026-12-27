import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

// Seite des Agents zu den Terminals, die der Halter auf dem Host führt (`src/agent/keeper.ts`): öffnen oder wieder
// anhängen, schreiben, Größe ändern. Läuft kein Halter, startet der Agent einen – abgekoppelt, damit er die Leitung
// überlebt.

export interface KeeperOptions {
  /** Unix-Socket des Halters. */
  socket: string
  /** Halter starten (abgekoppelt). */
  start(): void
  onData(id: string, data: string): void
  onExit(id: string, code: number): void
}

export interface Opened {
  /** false = das Terminal lief schon, `replay` ist seine letzte Ausgabe. */
  fresh: boolean
  replay: string
}

type Event = {
  ev?: string
  id?: string
  data?: string
  code?: number
  fresh?: boolean
  replay?: string
  message?: string
}

/**
 * Socket des Halters: im Datenordner. Unix-Sockets sind auf rund 100 Zeichen begrenzt; ist der Pfad länger, liegt er
 * in einem eigenen Ordner unter /tmp, der nur dem Nutzer gehört (sonst könnte sich dort ein Fremder als Halter ausgeben).
 */
export function keeperSocket(dataDir: string, name: string): string | null {
  const path = join(dataDir, name)
  if (path.length <= 100) return path
  if (typeof process.getuid !== 'function') return null
  const dir = `/tmp/stellwerk-${process.getuid()}`
  try {
    mkdirSync(dir, { mode: 0o700 })
  } catch {
    try {
      const s = lstatSync(dir)
      if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & 0o077) !== 0) return null
    } catch {
      return null
    }
  }
  return join(dir, `${createHash('sha256').update(dataDir).digest('hex').slice(0, 16)}-${name}`)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class KeeperClient {
  private socket: Socket | null = null
  private connecting: Promise<Socket> | null = null
  private opening = new Map<string, { resolve(o: Opened): void; reject(e: Error): void }>()
  private decoders = new Map<string, StringDecoder>()
  private python: Promise<boolean> | null = null

  constructor(private o: KeeperOptions) {}

  /** Der Halter braucht `python3` für das pty. */
  available(): Promise<boolean> {
    this.python ??= new Promise((resolve) => {
      execFile('python3', ['-c', 'import pty, termios, fcntl'], { timeout: 5000 }, (err) => resolve(!err))
    })
    return this.python
  }

  private attempt(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = connect(this.o.socket)
      s.once('connect', () => resolve(s))
      s.once('error', reject)
    })
  }

  private link(): Promise<Socket> {
    if (this.socket && !this.socket.destroyed) return Promise.resolve(this.socket)
    this.connecting ??= (async () => {
      let s: Socket | null = await this.attempt().catch(() => null)
      if (!s) {
        this.o.start()
        for (let i = 0; i < 40 && !s; i++) {
          await sleep(100)
          s = await this.attempt().catch(() => null)
        }
      }
      if (!s) throw new Error('keeper not reachable')
      this.wire(s)
      return s
    })().finally(() => (this.connecting = null))
    return this.connecting
  }

  private wire(s: Socket): void {
    this.socket = s
    let buf = ''
    s.setEncoding('utf8')
    s.on('data', (chunk: string) => {
      buf += chunk
      for (;;) {
        const at = buf.indexOf('\n')
        if (at < 0) break
        const line = buf.slice(0, at)
        buf = buf.slice(at + 1)
        try {
          this.receive(JSON.parse(line) as Event)
        } catch {
          // unlesbare Zeile übergehen
        }
      }
    })
    s.on('error', () => {})
    s.on('close', () => {
      if (this.socket === s) this.socket = null
      for (const w of this.opening.values()) w.reject(new Error('keeper gone'))
      this.opening.clear()
    })
  }

  private text(id: string, b64: string): string {
    let d = this.decoders.get(id)
    if (!d) {
      d = new StringDecoder('utf8')
      this.decoders.set(id, d)
    }
    return d.write(Buffer.from(b64, 'base64'))
  }

  private receive(e: Event): void {
    const id = String(e.id ?? '')
    if (e.ev === 'data' && typeof e.data === 'string') {
      const text = this.text(id, e.data)
      if (text) this.o.onData(id, text)
    } else if (e.ev === 'exit') {
      this.decoders.delete(id)
      this.o.onExit(id, Number(e.code) || 0)
    } else if (e.ev === 'opened') {
      const w = this.opening.get(id)
      this.opening.delete(id)
      // Die bisherige Ausgabe beginnt mitten im Strom: eigener Decoder, damit kein halbes Zeichen übrig bleibt.
      const replay = e.replay ? Buffer.from(e.replay, 'base64').toString('utf8') : ''
      w?.resolve({ fresh: e.fresh === true, replay })
    } else if (e.ev === 'failed') {
      const w = this.opening.get(id)
      this.opening.delete(id)
      w?.reject(new Error(e.message || 'failed'))
    }
  }

  private async send(msg: object): Promise<void> {
    const s = await this.link()
    s.write(`${JSON.stringify(msg)}\n`)
  }

  /** Terminal öffnen; gibt es `id` schon, hängt sich diese Verbindung wieder an. */
  async open(
    id: string,
    cwd: string,
    cols: number,
    rows: number,
    env: Record<string, string>,
  ): Promise<Opened> {
    const done = new Promise<Opened>((resolve, reject) => this.opening.set(id, { resolve, reject }))
    await this.send({ op: 'open', id, cwd, cols, rows, env })
    return done
  }

  write(id: string, data: string): void {
    void this.send({ op: 'write', id, data: Buffer.from(data, 'utf8').toString('base64') }).catch(() => {})
  }

  resize(id: string, cols: number, rows: number): void {
    void this.send({ op: 'resize', id, cols, rows }).catch(() => {})
  }

  kill(id: string): void {
    void this.send({ op: 'kill', id }).catch(() => {})
  }
}

/** Startet den Halter als eigenen, abgekoppelten Prozess: er überlebt den Agent und dessen Leitung. */
export function startKeeper(node: string, script: string, socket: string): void {
  const child = spawn(node, [script, '--keeper', socket], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}
