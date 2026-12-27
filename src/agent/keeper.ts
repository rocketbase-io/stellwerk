// Halter der Terminals auf einem Host. Der Agent endet mit seiner Leitung; die Terminals sollen aber weiterlaufen,
// wenn die Verbindung abreißt oder stellwerk beendet wird (Claude arbeitet dann einfach weiter). Deshalb gehören sie
// diesem eigenen, abgekoppelten Prozess. Agents sprechen über einen Unix-Socket mit ihm, JSON je Zeile.
//
// Ein Terminal braucht ein pty, und das gibt es in Node nur mit einem nativen Modul. Der Halter nimmt dafür
// `python3` aus dem System (`pty.fork`); fehlt es, bietet der Agent diese Terminals nicht an und stellwerk nimmt
// wieder ein Terminal über ssh.
//
// Das Protokoll (`KEEPER_PROTOCOL`) bleibt stabil: ein Halter überlebt Updates von stellwerk, neue Agents müssen
// mit einem älteren reden können. Unbekannte Felder und Befehle übergeht er.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, unlinkSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import type { Writable } from 'node:stream'

export const KEEPER_PROTOCOL = 1
/** Name des Sockets im Datenordner; die Nummer wechselt nur mit einem unverträglichen Protokoll. */
export const KEEPER_SOCKET = `keeper-v${KEEPER_PROTOCOL}.sock`
/** So viel Ausgabe je Terminal bleibt für das Wiederanhängen. */
const TAIL = 256 * 1024
/** Ohne Terminals und ohne Agent endet der Halter nach dieser Zeit. */
const IDLE_MS = 60_000

/**
 * Stellt ein pty und reicht es durch: stdin → Terminal, Terminal → stdout, auf Deskriptor 3 kommen Größen als
 * `spalten zeilen`. Was in `STELLWERK_CHILD_ENV` steht (JSON), kommt in die Umgebung des Programms. Endet stdin, bekommt das Programm SIGHUP wie bei einem geschlossenen Terminal.
 */
export const PTY_HELPER = `
import os, pty, sys, select, struct, fcntl, termios, signal, json
cols, rows = int(sys.argv[1]), int(sys.argv[2])
argv = sys.argv[3:]
def size(fd, c, r):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
    except OSError:
        pass
pid, fd = pty.fork()
if pid == 0:
    size(0, cols, rows)
    try:
        os.environ.update(json.loads(os.environ.pop('STELLWERK_CHILD_ENV', '{}')))
    except ValueError:
        pass
    try:
        os.close(3)
    except OSError:
        pass
    os.execvp(argv[0], argv)
size(fd, cols, rows)
def write_all(to, data):
    while data:
        try:
            n = os.write(to, data)
        except InterruptedError:
            continue
        data = data[n:]
pending = b''
watch = [fd, 0, 3]
alive = True
while alive:
    try:
        ready, _, _ = select.select(watch, [], [])
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b''
        if not data:
            break
        write_all(1, data)
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            alive = False
        else:
            try:
                write_all(fd, data)
            except OSError:
                break
    if 3 in ready:
        data = os.read(3, 4096)
        if not data:
            watch.remove(3)
        else:
            pending += data
            while b'\\n' in pending:
                line, pending = pending.split(b'\\n', 1)
                try:
                    c, r = line.split()
                    size(fd, int(c), int(r))
                except ValueError:
                    pass
if not alive:
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass
try:
    _, status = os.waitpid(pid, 0)
    code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
except OSError:
    code = 0
sys.exit(code)
`

interface Session {
  child: ChildProcess
  tail: Buffer
  clients: Set<Socket>
}

type Request = {
  op?: string
  id?: string
  cwd?: string
  cols?: number
  rows?: number
  data?: string
  env?: Record<string, string>
}

/** Leitung für Größen (Deskriptor 3 des Helfers). */
const control = (child: ChildProcess): Writable | null =>
  (child.stdio[3] as Writable | null | undefined) ?? null

const int = (v: unknown, fallback: number): number => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) && n >= 2 && n <= 1000 ? n : fallback
}

/** Startet den Halter am Socket `path`. Läuft dort schon einer, endet dieser Prozess sofort. */
export function runKeeper(path: string): void {
  const sessions = new Map<string, Session>()
  const clients = new Set<Socket>()
  let idle: NodeJS.Timeout | null = null
  const send = (to: Socket, msg: object): void => {
    if (!to.destroyed) to.write(`${JSON.stringify(msg)}\n`)
  }
  const rest = (): void => {
    if (idle) clearTimeout(idle)
    idle = null
    if (!sessions.size && !clients.size)
      idle = setTimeout(() => {
        try {
          unlinkSync(path)
        } catch {
          // schon weg
        }
        process.exit(0)
      }, IDLE_MS)
  }

  const open = (client: Socket, r: Request): void => {
    const id = String(r.id ?? '')
    if (!id) return
    const have = sessions.get(id)
    if (have) {
      have.clients.add(client)
      // Größe des Geräts, das jetzt zuschaut.
      if (r.cols && r.rows) control(have.child)?.write(`${int(r.cols, 80)} ${int(r.rows, 24)}\n`)
      return send(client, { ev: 'opened', id, fresh: false, replay: have.tail.toString('base64') })
    }
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : null
    const program = shell ?? (existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh')
    const cwd = r.cwd && existsSync(r.cwd) ? r.cwd : (process.env.HOME ?? '/')
    let child: ChildProcess
    try {
      child = spawn(
        'python3',
        ['-c', PTY_HELPER, String(int(r.cols, 80)), String(int(r.rows, 24)), program, '-l'],
        {
          cwd,
          // Die Umgebung des Tabs bekommt erst das Programm im Terminal: an der Kennung darin erkennt der Agent die
          // Shell, und der Helfer davor soll nicht als sie gelten.
          env: {
            ...process.env,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            STELLWERK_CHILD_ENV: JSON.stringify(r.env ?? {}),
          },
          stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
        },
      )
    } catch (e) {
      return send(client, { ev: 'failed', id, message: e instanceof Error ? e.message : String(e) })
    }
    const s: Session = { child, tail: Buffer.alloc(0), clients: new Set([client]) }
    sessions.set(id, s)
    rest()
    child.stdin?.on('error', () => {})
    child.stdio[3]?.on('error', () => {})
    child.stdout?.on('data', (data: Buffer) => {
      s.tail = Buffer.concat([s.tail, data])
      if (s.tail.length > TAIL) s.tail = s.tail.subarray(s.tail.length - TAIL)
      const msg = { ev: 'data', id, data: data.toString('base64') }
      for (const c of s.clients) send(c, msg)
    })
    let ended = false
    const end = (code: number | null): void => {
      if (ended) return
      ended = true
      if (sessions.get(id) === s) sessions.delete(id)
      for (const c of s.clients) send(c, { ev: 'exit', id, code: code ?? 1 })
      rest()
    }
    child.on('error', () => end(127))
    child.on('close', (code) => end(code))
    send(client, { ev: 'opened', id, fresh: true, replay: '' })
  }

  const handle = (client: Socket, r: Request): void => {
    const s = r.id ? sessions.get(String(r.id)) : undefined
    if (r.op === 'open') open(client, r)
    else if (r.op === 'list') send(client, { ev: 'list', ids: [...sessions.keys()] })
    else if (!s) return
    else if (r.op === 'write' && typeof r.data === 'string')
      s.child.stdin?.write(Buffer.from(r.data, 'base64'))
    else if (r.op === 'resize') control(s.child)?.write(`${int(r.cols, 80)} ${int(r.rows, 24)}\n`)
    // stdin schließen: der Helfer schickt dem Programm SIGHUP, wie ein geschlossenes Terminal.
    else if (r.op === 'kill') s.child.stdin?.end()
    else if (r.op === 'detach') s.clients.delete(client)
  }

  const server = createServer((client) => {
    clients.add(client)
    rest()
    let buf = ''
    client.setEncoding('utf8')
    send(client, { ev: 'hello', protocol: KEEPER_PROTOCOL })
    client.on('data', (chunk: string) => {
      buf += chunk
      for (;;) {
        const at = buf.indexOf('\n')
        if (at < 0) break
        const line = buf.slice(0, at)
        buf = buf.slice(at + 1)
        try {
          handle(client, JSON.parse(line) as Request)
        } catch {
          // unlesbare Zeile übergehen
        }
      }
    })
    const gone = (): void => {
      clients.delete(client)
      for (const s of sessions.values()) s.clients.delete(client)
      rest()
    }
    client.on('close', gone)
    client.on('error', () => {})
  })

  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE') process.exit(1)
    // Lebt dort schon ein Halter? Sonst ist der Socket ein Rest: wegräumen und selbst lauschen.
    const probe = connect(path)
    probe.once('connect', () => process.exit(0))
    probe.once('error', () => {
      try {
        unlinkSync(path)
      } catch {
        // egal
      }
      server.listen(path)
    })
  })
  server.on('listening', () => {
    try {
      chmodSync(path, 0o600)
    } catch {
      // der Ordner darüber gehört ohnehin nur dem Nutzer
    }
    rest()
  })
  // Nichts hält diesen Prozess am Agent: eigene Sitzung, keine geerbten Signale.
  process.on('SIGHUP', () => {})
  process.on('uncaughtException', () => {})
  server.listen(path)
}
