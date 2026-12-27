import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { readFile } from 'node:fs/promises'
import { AGENT_DIR, hostCommand, hostKey, type HostCommand, type HostRef, type HostState } from '@shared/host'
import { shQuote } from '@shared/shell'
import { spawnPiped } from '../proc/program'
import { Peer, remoteProxy, type Remote } from './rpc'
import type { HostApi, HostEvent } from './services'

// Verbindungen zu den Hosts entfernter Projekte. Je Host ein Agent (`src/agent/`), gestartet über ssh, docker oder
// wsl; fehlt er dort oder ist er veraltet, wird er vorher übertragen. Der Agent endet mit der Leitung.

/** Node für Hosts ohne eigenes: feste Version, geprüft per SHA-256 (nur Linux mit glibc). */
export const NODE_VERSION = 'v24.24.0'
export const NODE_SHA256: Record<string, string> = {
  x64: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  arm64: 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
}
/** Der Agent braucht mindestens dieses Node. */
export const MIN_NODE = 20

const PROBE_TIMEOUT = 30_000
const READY_TIMEOUT = 30_000
const UPLOAD_TIMEOUT = 120_000
const NODE_TIMEOUT = 300_000
const RETRY_MIN = 4000
const RETRY_MAX = 30_000

export interface HostDeps {
  /** Gebauter Agent (`out/agent/agent.cjs`). */
  agentFile: string
  /** Ordner für geteilte SSH-Verbindungen; null = keine (Windows). */
  controlDir: string | null
  lang(): string
  /** Umgebung für ssh/docker/wsl (PATH der Login-Shell: aus dem Finder gestartet fehlt sonst `docker`). */
  env(): Promise<NodeJS.ProcessEnv>
  confirm(o: { message: string; detail: string; ok: string }): Promise<boolean>
  /** Darf stellwerk Node auf den Host laden? */
  offerNode(host: HostRef): Promise<boolean>
  /** Nur für Tests: anderer Weg zum Host als ssh/docker/wsl. */
  wrap?(host: HostRef, script: string): HostCommand
  onEvent(host: HostRef, e: HostEvent): void
  onState(states: HostState[]): void
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
}

interface Conn {
  key: string
  host: HostRef
  state: HostState
  peer: Peer | null
  child: ChildProcessWithoutNullStreams | null
  connecting: Promise<Peer> | null
  failedAt: number
  retryMs: number
  /** Nachfrage nach Node schon gestellt (nicht bei jedem Versuch erneut). */
  askedNode: boolean
  home: string | null
  /** Offene weitergeleitete Verbindungen dieser Leitung. */
  sockets: Map<number, Socket>
  /** Lauschende lokale Ports → Port auf dem Host. */
  forwards: Map<number, { servers: Server[]; remote: number; users: number; open: Set<Socket> }>
}

/** Ein lokaler Port, der zu einem Port auf dem Host führt. */
export interface Forward {
  port: number
  close(): void
}

/** Ordner für `ControlPath`: kurz (Unix-Sockets sind auf ~100 Zeichen begrenzt) und nur für diesen Nutzer. */
export function sshControlDir(): string | null {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') return null
  const dir = `/tmp/stellwerk-${process.getuid()}`
  try {
    mkdirSync(dir, { mode: 0o700 })
    return dir
  } catch {
    try {
      const s = lstatSync(dir)
      return s.isDirectory() && s.uid === process.getuid() && (s.mode & 0o077) === 0 ? dir : null
    } catch {
      return null
    }
  }
}

/** Zeilen `STELLWERK:schlüssel=wert` aus der Ausgabe eines Skripts (dazwischen darf die Shell reden). */
export function parseProbe(out: string): Record<string, string> {
  const r: Record<string, string> = {}
  for (const line of out.split('\n')) {
    const m = /^STELLWERK:(\w+)=(.*)$/.exec(line.replace(/\r$/, ''))
    if (m) r[m[1]] = m[2]
  }
  return r
}

/** Sucht ein brauchbares Node und meldet, ob der Agent mit Stand `hash` schon liegt. */
export function probeScript(hash: string): string {
  return `
d="$HOME/${AGENT_DIR}"; mkdir -p "$d" && chmod 700 "$d"
ok() { [ -n "$1" ] && [ -x "$1" ] && "$1" -e 'process.exit(+process.versions.node.split(".")[0]>=${MIN_NODE}?0:1)' >/dev/null 2>&1; }
n=""
try() { [ -z "$n" ] && ok "$1" && n="$1"; return 0; }
try "$d/node/bin/node"
try "$(command -v node 2>/dev/null)"
[ -z "$n" ] && try "$("\${SHELL:-sh}" -lc 'command -v node' 2>/dev/null </dev/null | tail -n 1)"
[ -z "$n" ] && try "$("\${SHELL:-sh}" -lic 'command -v node' 2>/dev/null </dev/null | tail -n 1)"
for c in /usr/local/bin/node /opt/homebrew/bin/node "$HOME/.volta/bin/node" "$HOME/.local/bin/node" "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.local/share/fnm/aliases/default/bin/node; do try "$c"; done
libc=glibc; (ldd --version 2>&1 | grep -qi musl) && libc=musl
have=0; [ -f "$d/${hash}/agent.cjs" ] && have=1
printf 'STELLWERK:node=%s\\nSTELLWERK:have=%s\\nSTELLWERK:os=%s\\nSTELLWERK:arch=%s\\nSTELLWERK:libc=%s\\nSTELLWERK:home=%s\\n' "$n" "$have" "$(uname -s)" "$(uname -m)" "$libc" "$HOME"
`
}

/** Nimmt den Agent von stdin entgegen; ältere Stände, die lange niemand benutzt hat, räumt es weg. */
export function uploadScript(hash: string): string {
  return `
set -e
d="$HOME/${AGENT_DIR}/${hash}"; mkdir -p "$d"
cat > "$d/agent.cjs.tmp"
mv "$d/agent.cjs.tmp" "$d/agent.cjs"
find "$HOME/${AGENT_DIR}" -maxdepth 1 -type d -name '[0-9a-f][0-9a-f][0-9a-f][0-9a-f]*' ! -name ${hash} -mtime +30 -exec rm -rf {} + 2>/dev/null || true
echo STELLWERK:done=1
`
}

/** Lädt Node auf dem Host nach `~/.stellwerk-server/node` und prüft das Archiv. */
export function nodeScript(arch: 'x64' | 'arm64'): string {
  const name = `node-${NODE_VERSION}-linux-${arch}`
  const url = `https://nodejs.org/dist/${NODE_VERSION}/${name}.tar.gz`
  return `
set -e
d="$HOME/${AGENT_DIR}"; cd "$d"
rm -rf node.tmp node.tar.gz; mkdir node.tmp
if command -v curl >/dev/null 2>&1; then curl -fsSL -o node.tar.gz ${shQuote(url)}; else wget -q -O node.tar.gz ${shQuote(url)}; fi
if command -v sha256sum >/dev/null 2>&1; then sum="$(sha256sum node.tar.gz | cut -d' ' -f1)"; else sum="$(shasum -a 256 node.tar.gz | cut -d' ' -f1)"; fi
[ "$sum" = ${NODE_SHA256[arch]} ] || { rm -f node.tar.gz; echo STELLWERK:error=checksum; exit 1; }
tar -xzf node.tar.gz -C node.tmp --strip-components=1
rm -rf node node.tar.gz; mv node.tmp node
echo STELLWERK:done=1
`
}

const nodeArch = (uname: string): 'x64' | 'arm64' | null =>
  uname === 'x86_64' || uname === 'amd64' ? 'x64' : uname === 'aarch64' || uname === 'arm64' ? 'arm64' : null

/** Woran die Verbindung scheiterte: fehlende Anmeldung sieht anders aus als ein Fehler. */
export function classifyFailure(stderr: string): 'auth' | 'error' {
  return /Permission denied|Host key verification failed|Too many authentication failures|passphrase|password|authenticity of host/i.test(
    stderr,
  )
    ? 'auth'
    : 'error'
}

const lastLines = (s: string, n = 3): string =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .join(' · ')

export class HostManager {
  private conns = new Map<string, Conn>()
  private agent: Promise<{ data: Buffer; hash: string }> | null = null
  private closing = false

  constructor(private deps: HostDeps) {}

  /** Dienste des Hosts. Jeder Aufruf wartet auf die Verbindung und scheitert, wenn sie nicht zustande kommt. */
  api(host: HostRef): Remote<HostApi> {
    return remoteProxy<HostApi>(async (method, args) => (await this.ensure(host)).call(method, args))
  }

  /** Dienste nur, wenn die Verbindung steht (für den Poll: nie auf einen Verbindungsaufbau warten). */
  ready(host: HostRef): Remote<HostApi> | null {
    const c = this.conns.get(hostKey(host))
    if (!c?.peer || c.peer.isClosed) return null
    const peer = c.peer
    return remoteProxy<HostApi>((method, args) => peer.call(method, args))
  }

  /** Home auf dem Host, sobald bekannt. */
  home(host: HostRef): string | null {
    return this.conns.get(hostKey(host))?.home ?? null
  }

  states(): HostState[] {
    return [...this.conns.values()].map((c) => c.state)
  }

  /** Verbindung aufbauen, falls nötig; scheitert sofort, solange nach einem Fehler gewartet wird. */
  ensure(host: HostRef): Promise<Peer> {
    const key = hostKey(host)
    let c = this.conns.get(key)
    if (!c) {
      c = {
        key,
        host,
        state: { key, host, status: 'connecting', message: '' },
        peer: null,
        child: null,
        connecting: null,
        failedAt: 0,
        retryMs: RETRY_MIN,
        askedNode: false,
        home: null,
        sockets: new Map(),
        forwards: new Map(),
      }
      this.conns.set(key, c)
    }
    if (c.peer && !c.peer.isClosed) return Promise.resolve(c.peer)
    if (c.connecting) return c.connecting
    if (this.closing) return Promise.reject(new Error('closing'))
    if (c.failedAt && Date.now() - c.failedAt < c.retryMs)
      return Promise.reject(new Error(c.state.message || c.state.status))
    const conn = c
    conn.connecting = this.connect(conn).then(
      (peer) => {
        conn.connecting = null
        conn.failedAt = 0
        conn.retryMs = RETRY_MIN
        return peer
      },
      (e: Error) => {
        conn.connecting = null
        conn.failedAt = Date.now()
        conn.retryMs = Math.min(conn.retryMs * 2, RETRY_MAX)
        throw e
      },
    )
    // Wer nicht wartet (der Poll), soll keinen unbehandelten Fehler auslösen.
    conn.connecting.catch(() => {})
    return conn.connecting
  }

  /** Sofort neu versuchen (Knopf in der Oberfläche, oder ein Terminal hat sich gerade angemeldet). */
  retry(host: HostRef): void {
    const c = this.conns.get(hostKey(host))
    if (c) {
      c.failedAt = 0
      c.askedNode = false
    }
    void this.ensure(host).catch(() => {})
  }

  /** Verbindung zu einem Host beenden, den keine Gruppe mehr braucht. */
  drop(key: string): void {
    const c = this.conns.get(key)
    if (!c) return
    this.conns.delete(key)
    c.peer?.close(new Error('closed'))
    c.child?.kill()
    for (const f of c.forwards.values()) for (const server of f.servers) server.close()
    for (const s of c.sockets.values()) s.destroy()
    this.deps.onState(this.states())
  }

  closeAll(): void {
    this.closing = true
    for (const key of [...this.conns.keys()]) this.drop(key)
  }

  /**
   * Lokalen Port öffnen, der zu `remote` auf dem Host führt. Die Bytes reisen über die Leitung des Agents: das geht
   * mit ssh, Containern und WSL gleich. Möglichst dieselbe Nummer wie drüben (Seiten nennen sich oft selbst).
   * Mehrere Nutzer desselben Ports teilen sich die Weiterleitung.
   */
  async forward(host: HostRef, remote: number): Promise<Forward> {
    await this.ensure(host)
    const c = this.conns.get(hostKey(host))
    if (!c) throw new Error('closed')
    for (const [port, f] of c.forwards)
      if (f.remote === remote) {
        f.users++
        return { port, close: () => this.unforward(c, port) }
      }
    const open = new Set<Socket>()
    const { port, servers } = await this.listen(remote, (socket) => void this.tunnel(c, socket, remote, open))
    c.forwards.set(port, { servers, remote, users: 1, open })
    return { port, close: () => this.unforward(c, port) }
  }

  /**
   * Lauscht auf 127.0.0.1 und ::1 unter derselben Nummer: `localhost` meint je nach System das eine oder das andere,
   * und auf dem jeweils anderen dürfte sonst ein fremdes Programm antworten. Ist `wanted` auf einem der beiden
   * belegt, gilt eine freie Nummer.
   */
  private async listen(
    wanted: number,
    onSocket: (socket: Socket) => void,
  ): Promise<{ port: number; servers: Server[] }> {
    const open = (port: number, address: string): Promise<Server> =>
      new Promise((resolve, reject) => {
        const server = createServer(onSocket)
        server.once('error', reject)
        server.listen(port, address, () => {
          server.off('error', reject)
          server.on('error', () => {})
          resolve(server)
        })
      })
    const portOf = (server: Server): number => {
      const a = server.address()
      return typeof a === 'object' && a ? a.port : 0
    }
    let last: unknown = null
    for (const port of [wanted, 0, 0, 0, 0]) {
      let v4: Server
      try {
        v4 = await open(port, '127.0.0.1')
      } catch (e) {
        last = e
        continue
      }
      try {
        return { port: portOf(v4), servers: [v4, await open(portOf(v4), '::1')] }
      } catch (e) {
        // Ohne IPv6 auf diesem Rechner reicht die eine Adresse.
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') return { port: portOf(v4), servers: [v4] }
        last = e
        v4.close()
      }
    }
    throw last instanceof Error ? last : new Error('no free port')
  }

  private unforward(c: Conn, port: number): void {
    const f = c.forwards.get(port)
    if (!f || --f.users > 0) return
    c.forwards.delete(port)
    for (const server of f.servers) server.close()
    // `close()` nimmt nur keine neuen Verbindungen an: bestehende (Keep-Alive des Browsers) enden hier mit.
    for (const socket of f.open) socket.destroy()
  }

  private nextSocket = 1

  private async tunnel(c: Conn, socket: Socket, remote: number, open: Set<Socket>): Promise<void> {
    const id = this.nextSocket++
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    socket.on('error', () => {})
    // Bis die Gegenseite steht, sammelt der Socket selbst.
    socket.pause()
    try {
      const peer = await this.ensure(c.host)
      await peer.call('net.open', [id, remote])
      c.sockets.set(id, socket)
      socket.on('data', (data) => void peer.call('net.write', [id, data]).catch(() => socket.destroy()))
      socket.on('close', () => {
        if (c.sockets.delete(id)) void peer.call('net.close', [id]).catch(() => {})
      })
      socket.resume()
    } catch {
      socket.destroy()
    }
  }

  private set(c: Conn, status: HostState['status'], message = ''): void {
    c.state = { key: c.key, host: c.host, status, message }
    if (this.conns.get(c.key) === c) this.deps.onState(this.states())
  }

  private loadAgent(): Promise<{ data: Buffer; hash: string }> {
    this.agent ??= readFile(this.deps.agentFile).then((data) => ({
      data,
      hash: createHash('sha256').update(data).digest('hex').slice(0, 16),
    }))
    return this.agent
  }

  private command(host: HostRef, script: string): HostCommand {
    return (
      this.deps.wrap?.(host, script) ??
      hostCommand(host, script, { tty: false, controlDir: this.deps.controlDir })
    )
  }

  /** Ein Skript auf dem Host ausführen und auf sein Ende warten. */
  async exec(host: HostRef, script: string, o: { input?: Buffer; timeoutMs: number }): Promise<ExecResult> {
    const cmd = this.command(host, script)
    const env = { ...(await this.deps.env()), ...cmd.env }
    return new Promise((resolve) => {
      const child = spawnPiped(cmd.file, cmd.args, { env })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs)
      child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d))
      child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr = (stderr + d).slice(-8192)))
      child.on('error', (e) => {
        clearTimeout(timer)
        resolve({ code: null, stdout, stderr: `${stderr}\n${e.message}` })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code, stdout, stderr })
      })
      child.stdin.on('error', () => {})
      child.stdin.end(o.input)
    })
  }

  private async connect(c: Conn): Promise<Peer> {
    try {
      this.set(c, 'connecting')
      const agent = await this.loadAgent()
      let probe = await this.probe(c, agent.hash)
      if (!probe.node) probe = await this.installNode(c, probe, agent.hash)
      c.home = probe.home || null
      if (probe.have !== '1') {
        this.set(c, 'installing')
        const r = await this.exec(c.host, uploadScript(agent.hash), {
          input: agent.data,
          timeoutMs: UPLOAD_TIMEOUT,
        })
        if (parseProbe(r.stdout).done !== '1') throw new Error(lastLines(r.stderr) || 'upload failed')
      }
      const peer = await this.start(c, probe.node, agent.hash)
      this.set(c, 'ready')
      return peer
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (c.state.status !== 'auth' && c.state.status !== 'no-node') this.set(c, 'error', message)
      throw e
    }
  }

  private async probe(c: Conn, hash: string): Promise<Record<string, string>> {
    const r = await this.exec(c.host, probeScript(hash), { timeoutMs: PROBE_TIMEOUT })
    const probe = parseProbe(r.stdout)
    if (probe.os) return probe
    const message = lastLines(r.stderr) || `exit ${r.code ?? 'timeout'}`
    this.set(c, classifyFailure(r.stderr), message)
    throw new Error(message)
  }

  private async installNode(
    c: Conn,
    probe: Record<string, string>,
    hash: string,
  ): Promise<Record<string, string>> {
    const arch = nodeArch(probe.arch)
    const loadable = probe.os === 'Linux' && probe.libc === 'glibc' && arch !== null
    this.set(c, 'no-node', loadable ? '' : `${probe.os} ${probe.arch} ${probe.libc}`)
    if (!loadable || c.askedNode) throw new Error('no node')
    c.askedNode = true
    if (!(await this.deps.offerNode(c.host))) throw new Error('no node')
    this.set(c, 'installing')
    const r = await this.exec(c.host, nodeScript(arch), { timeoutMs: NODE_TIMEOUT })
    if (parseProbe(r.stdout).done !== '1') {
      const message = lastLines(r.stderr) || parseProbe(r.stdout).error || 'download failed'
      this.set(c, 'error', message)
      throw new Error(message)
    }
    const again = await this.probe(c, hash)
    if (!again.node) throw new Error('no node')
    return again
  }

  private async start(c: Conn, node: string, hash: string): Promise<Peer> {
    const lang = /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)?$/.test(this.deps.lang()) ? this.deps.lang() : 'en'
    const script = `exec ${shQuote(node)} "$HOME/${AGENT_DIR}/${hash}/agent.cjs" --lang ${lang}`
    const cmd = this.command(c.host, script)
    const env = { ...(await this.deps.env()), ...cmd.env }
    const child = spawnPiped(cmd.file, cmd.args, { env })
    let stderr = ''
    const peer = new Peer(
      (line) => child.stdin.write(`${line}\n`),
      (method, args) => {
        if (method === 'confirm') return this.deps.confirm(args[0] as never)
        throw new Error(`unknown method ${method}`)
      },
      true,
    )
    peer.onEvent = (name, payload) => {
      if (name !== 'host') return
      const e = payload as HostEvent
      if (e.type === 'net-data') c.sockets.get(e.id)?.write(e.data)
      else if (e.type === 'net-end') {
        const s = c.sockets.get(e.id)
        c.sockets.delete(e.id)
        s?.end()
      } else this.deps.onEvent(c.host, e)
    }
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8').on('data', (d: string) => peer.feed(d))
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr = (stderr + d).slice(-4096)))
    return new Promise<Peer>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => child.kill('SIGKILL'), READY_TIMEOUT)
      const gone = (why: string): void => {
        clearTimeout(timer)
        const message = lastLines(stderr) || why
        peer.close(new Error(message))
        // Weitergeleitete Verbindungen hingen an dieser Leitung; die lokalen Ports lauschen weiter.
        for (const s of c.sockets.values()) s.destroy()
        c.sockets.clear()
        if (c.child === child) {
          c.child = null
          c.peer = null
          // Leitung im Betrieb weg: gleich neu versuchen, sobald jemand etwas braucht.
          if (settled && this.conns.get(c.key) === c && !this.closing) this.set(c, 'connecting', message)
        }
        if (!settled) {
          settled = true
          reject(new Error(message))
        }
      }
      child.on('error', (e) => gone(e.message))
      child.on('close', (code) => gone(`exit ${code ?? 'signal'}`))
      peer.onReady = () => {
        clearTimeout(timer)
        if (settled) return
        settled = true
        c.child = child
        c.peer = peer
        resolve(peer)
      }
    })
  }
}
