// Leitung zwischen stellwerk und dem Agent auf einem Host: JSON, eine Nachricht je Zeile, in beide Richtungen
// gleich. Davor darf beliebiger Text stehen (Begrüßung der Shell, Hinweise von ssh) – gelesen wird erst ab der Marke.

/** Erste Zeile des Agents; alles davor stammt nicht von ihm. */
export const READY_MARK = '\u0001stellwerk-agent-ready\u0001'

type Msg =
  | { i: number; m: string; a: unknown[] }
  | { i: number; r: unknown }
  | { i: number; e: string }
  | { n: string; p: unknown }

/** Bytes als base64: JSON kennt keine, und Bilder oder PDF gehen als Ganzes über die Leitung. */
export function encode(value: unknown): string {
  return JSON.stringify(value, function (this: Record<string, unknown>, key, v) {
    const raw = this[key]
    if (raw instanceof Uint8Array)
      return { $bin: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') }
    if (raw instanceof Map) return { $map: [...raw] }
    if (raw instanceof Set) return { $set: [...raw] }
    return v
  })
}

export function decode(line: string): unknown {
  return JSON.parse(line, (_k, v) => {
    if (v && typeof v === 'object') {
      if (typeof v.$bin === 'string') return Buffer.from(v.$bin, 'base64')
      if (Array.isArray(v.$map)) return new Map(v.$map)
      if (Array.isArray(v.$set)) return new Set(v.$set)
    }
    return v
  })
}

export type Handler = (method: string, args: unknown[]) => unknown

/** Ein Ende der Leitung: ruft die Gegenseite auf, beantwortet deren Aufrufe und reicht Ereignisse durch. */
export class Peer {
  private nextId = 1
  private waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
  private rest = ''
  private started: boolean
  private closed: Error | null = null
  onEvent: (name: string, payload: unknown) => void = () => {}
  /** Die Marke ist da: ab jetzt spricht der Agent. */
  onReady: () => void = () => {}

  /**
   * @param write eine Zeile senden (ohne Zeilenende)
   * @param handle Aufrufe der Gegenseite
   * @param waitForMark erst ab `READY_MARK` lesen (Seite von stellwerk)
   */
  constructor(
    private write: (line: string) => void,
    private handle: Handler,
    waitForMark = false,
  ) {
    this.started = !waitForMark
  }

  feed(chunk: string): void {
    this.rest += chunk
    for (;;) {
      const at = this.rest.indexOf('\n')
      if (at < 0) break
      const line = this.rest.slice(0, at).replace(/\r$/, '')
      this.rest = this.rest.slice(at + 1)
      if (!this.started) {
        if (line.endsWith(READY_MARK)) {
          this.started = true
          this.onReady()
        }
        continue
      }
      if (line) this.receive(line)
    }
    // Ohne Marke nie unbegrenzt sammeln (ein Host, der nur Text schickt).
    if (!this.started && this.rest.length > 65536) this.rest = this.rest.slice(-1024)
  }

  private receive(line: string): void {
    let msg: Msg
    try {
      msg = decode(line) as Msg
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    if ('n' in msg) {
      if (typeof msg.n === 'string') this.onEvent(msg.n, msg.p)
      return
    }
    if (typeof msg.i !== 'number') return
    if ('m' in msg) {
      const id = msg.i
      void (async () => {
        try {
          const r = await this.handle(String(msg.m), Array.isArray(msg.a) ? msg.a : [])
          this.send({ i: id, r: r === undefined ? null : r })
        } catch (e) {
          this.send({ i: id, e: e instanceof Error ? e.message : String(e) })
        }
      })()
      return
    }
    const w = this.waiting.get(msg.i)
    if (!w) return
    this.waiting.delete(msg.i)
    if ('e' in msg) w.reject(new Error(String(msg.e)))
    else w.resolve(msg.r)
  }

  private send(msg: Msg): void {
    if (this.closed) return
    try {
      this.write(encode(msg))
    } catch {
      // Leitung weg: `close()` kommt vom Besitzer.
    }
  }

  call(method: string, args: unknown[]): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closed)
    const i = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(i, { resolve, reject })
      this.send({ i, m: method, a: args })
    })
  }

  notify(name: string, payload: unknown): void {
    this.send({ n: name, p: payload })
  }

  /** Leitung ist weg: alle wartenden Aufrufe scheitern, neue auch. */
  close(reason: Error): void {
    if (this.closed) return
    this.closed = reason
    for (const w of this.waiting.values()) w.reject(reason)
    this.waiting.clear()
  }

  get isClosed(): boolean {
    return this.closed !== null
  }
}

/** Aufruf über einen Pfad wie `files.read` in einem Baum aus Funktionen; nur eigene Einträge, nie geerbte. */
export function dispatch(tree: unknown, method: string, args: unknown[]): unknown {
  let cur: unknown = tree
  let owner: unknown = null
  for (const part of method.split('.')) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part))
      throw new Error(`unknown method ${method}`)
    owner = cur
    cur = (cur as Record<string, unknown>)[part]
  }
  if (typeof cur !== 'function') throw new Error(`unknown method ${method}`)
  return (cur as (...a: unknown[]) => unknown).apply(owner, args)
}

/** Macht aus einem Baum von Funktionen denselben Baum mit Versprechen als Ergebnis. */
export type Remote<T> = {
  [K in keyof T]: T[K] extends (...a: infer A) => infer R
    ? (...a: A) => Promise<Awaited<R>>
    : T[K] extends object
      ? Remote<T[K]>
      : never
}

/** Stellvertreter: `proxy.files.read(a, b)` → `call('files.read', [a, b])`. */
export function remoteProxy<T>(call: (method: string, args: unknown[]) => Promise<unknown>): Remote<T> {
  const make = (path: string): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) =>
        typeof prop === 'string' && prop !== 'then' ? make(path ? `${path}.${prop}` : prop) : undefined,
      apply: (_t, _this, args: unknown[]) => call(path, args),
    })
  return make('') as Remote<T>
}
