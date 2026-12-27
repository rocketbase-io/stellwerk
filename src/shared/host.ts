// Projekte auf einem anderen Rechner: per SSH, in einem Container oder in WSL. Die Oberfläche bleibt hier, Dateien,
// git und Prozesse laufen dort über den Agent (`src/agent/`). Hier steht nur, was beide Seiten und der Renderer
// brauchen: wie ein Host heißt und mit welchem Befehl man dort ein sh-Skript startet.

import { shQuote } from './shell'

/** Wo ein Projekt liegt. Fehlt die Angabe an der Gruppe, ist es dieser Rechner. */
export type HostRef =
  /** `host`: Ziel, wie `ssh` es nimmt (Alias aus `~/.ssh/config` oder `nutzer@rechner`), optional `:port`. */
  | { kind: 'ssh'; host: string }
  /** Laufender Container; `via` = SSH-Ziel, auf dem er läuft (sonst das Docker dieses Rechners). */
  /** `user`: als dieser Nutzer im Container arbeiten (Dev Container: `remoteUser`), sonst dessen Vorgabe. */
  | { kind: 'container'; name: string; via?: string; user?: string }
  /** WSL-Distribution (nur unter Windows). */
  | { kind: 'wsl'; distro: string }

export const HOST_KINDS = ['ssh', 'container', 'wsl'] as const
export type HostKind = (typeof HOST_KINDS)[number]

/** Ordner des Agents auf dem Host (relativ zum Home). */
export const AGENT_DIR = '.stellwerk-server'

// Kein führendes `-` (wäre eine Option), keine Leer- oder Steuerzeichen, nichts, was eine Shell deutet.
const SSH_RE = /^(?!-)[A-Za-z0-9_.@[\]:-]{1,255}$/
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
const DISTRO_RE = /^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$/

export const isSshTarget = (v: unknown): v is string => typeof v === 'string' && SSH_RE.test(v)
export const isContainerName = (v: unknown): v is string => typeof v === 'string' && CONTAINER_RE.test(v)
export const isDistroName = (v: unknown): v is string =>
  typeof v === 'string' && DISTRO_RE.test(v) && v === v.trim()

/** Prüft eine gespeicherte oder vom Renderer kommende Angabe; Unbrauchbares → null. */
export function normalizeHost(raw: unknown): HostRef | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.kind === 'ssh') return isSshTarget(r.host) ? { kind: 'ssh', host: r.host } : null
  if (r.kind === 'container') {
    if (!isContainerName(r.name)) return null
    const user = typeof r.user === 'string' && USER_RE.test(r.user) ? { user: r.user } : {}
    if (r.user !== undefined && r.user !== null && r.user !== '' && !('user' in user)) return null
    if (r.via === undefined || r.via === null || r.via === '')
      return { kind: 'container', name: r.name, ...user }
    return isSshTarget(r.via) ? { kind: 'container', name: r.name, via: r.via, ...user } : null
  }
  if (r.kind === 'wsl') return isDistroName(r.distro) ? { kind: 'wsl', distro: r.distro } : null
  return null
}

/** Eindeutiger Schlüssel: Gruppen mit demselben Schlüssel teilen sich eine Verbindung. */
export function hostKey(h: HostRef): string {
  if (h.kind === 'ssh') return `ssh:${h.host}`
  if (h.kind === 'wsl') return `wsl:${h.distro}`
  const who = h.user ? `${h.user}@` : ''
  return h.via ? `container:${h.via}/${who}${h.name}` : `container:${who}${h.name}`
}

/** Kurzer Name für die Oberfläche. */
export function hostLabel(h: HostRef): string {
  if (h.kind === 'ssh') return h.host
  if (h.kind === 'wsl') return h.distro
  // Kennungen (Dev Container) kürzen wie `docker ps`.
  const name = /^[0-9a-f]{64}$/.test(h.name) ? h.name.slice(0, 12) : h.name
  return h.via ? `${name} @ ${h.via}` : name
}

export const sameHost = (a: HostRef | null | undefined, b: HostRef | null | undefined): boolean =>
  (a ? hostKey(a) : '') === (b ? hostKey(b) : '')

/** Zerlegt `ziel:port` (IPv6 nur in eckigen Klammern). */
export function splitSshTarget(target: string): { dest: string; port: number | null } {
  const m = /^(.*?):(\d{1,5})$/.exec(target)
  if (!m || /^\[.*[^\]]$/.test(target)) return { dest: target, port: null }
  const port = Number(m[2])
  return port > 0 && port < 65536 ? { dest: m[1], port } : { dest: target, port: null }
}

export interface HostCommand {
  file: string
  args: string[]
  /** Zusätzliche Umgebung für den lokalen Prozess. */
  env?: Record<string, string>
}

export interface HostCommandOptions {
  /** Terminal anfordern (interaktive Shell) statt einer reinen Leitung. */
  tty: boolean
  /** Ordner für die geteilte SSH-Verbindung; null = jede Verbindung meldet sich selbst an (Windows). */
  controlDir: string | null
  /** Zusätzliche Weiterleitungen `lokal → Port auf dem Host` (nur SSH). */
  forwards?: { local: number; remote: number }[]
}

function sshArgs(target: string, o: HostCommandOptions): string[] {
  const { dest, port } = splitSshTarget(target)
  const args = [o.tty ? '-tt' : '-T']
  if (o.controlDir)
    args.push('-o', 'ControlMaster=auto', '-o', `ControlPath=${o.controlDir}/%C`, '-o', 'ControlPersist=120')
  // Ohne Terminal kann niemand ein Passwort tippen: lieber gleich scheitern als hängen.
  if (!o.tty) args.push('-o', 'BatchMode=yes')
  args.push('-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=4')
  for (const f of o.forwards ?? []) args.push('-L', `127.0.0.1:${f.local}:127.0.0.1:${f.remote}`)
  if (port) args.push('-p', String(port))
  args.push('--', dest)
  return args
}

/**
 * Befehl, der `script` (POSIX sh) auf dem Host ausführt. stdin/stdout des Befehls sind die des Skripts.
 * SSH reicht den Befehl an die Login-Shell des Nutzers; deshalb ausdrücklich `sh -c` mit einem einzigen,
 * für jede übliche Shell gleich gequoteten Argument.
 */
export function hostCommand(h: HostRef, script: string, o: HostCommandOptions): HostCommand {
  if (h.kind === 'ssh') return { file: 'ssh', args: [...sshArgs(h.host, o), `exec sh -c ${shQuote(script)}`] }
  if (h.kind === 'container') {
    const flags = [o.tty ? '-it' : '-i', ...(h.user ? ['-u', h.user] : [])]
    if (!h.via) return { file: 'docker', args: ['exec', ...flags, h.name, 'sh', '-c', script] }
    const inner = `exec docker exec ${flags.join(' ')} ${shQuote(h.name)} sh -c ${shQuote(script)}`
    return { file: 'ssh', args: [...sshArgs(h.via, o), `exec sh -c ${shQuote(inner)}`] }
  }
  // Das Skript reist in der Umgebung: so muss es durch keine Windows-Befehlszeile (Anführungszeichen, `$`).
  return {
    file: 'wsl.exe',
    args: ['-d', h.distro, '-e', 'sh', '-c', 'eval "$STELLWERK_SCRIPT"'],
    env: { STELLWERK_SCRIPT: script, WSLENV: 'STELLWERK_SCRIPT/u' },
  }
}

/** Befehlszeile für eine POSIX-Shell (Terminals starten über die Login-Shell, damit `docker` im PATH liegt). */
export const commandLine = (c: HostCommand): string => [c.file, ...c.args].map(shQuote).join(' ')

/**
 * Skript für ein interaktives Terminal im Ordner `cwd`. Die Kennung des Tabs steht in der Umgebung: daran findet
 * der Agent die Shell wieder (`/proc/<pid>/environ`), und der Gruppen-Hook seinen Kontext.
 */
export function terminalScript(tabId: string, cwd: string): string {
  return [
    `cd -- ${shQuote(cwd)} 2>/dev/null || cd`,
    `export STELLWERK_TAB_ID=${shQuote(tabId)} STELLWERK_DATA_DIR="$HOME/${AGENT_DIR}/data"`,
    'export TERM=xterm-256color COLORTERM=truecolor TERM_PROGRAM=stellwerk',
    's="${SHELL:-}"; [ -x "$s" ] || s="$(command -v bash || command -v sh)"',
    'exec "$s" -l',
  ].join('; ')
}

/**
 * Skript für einen Befehl im Ordner `cwd` (Startprofil): interaktiv über die Login-Shell, damit nvm, mise usw. gelten.
 * `id` steht wie beim Terminal in der Umgebung, daran findet der Agent den Prozess.
 */
export function runScript(id: string, cwd: string, command: string, env: Record<string, string>): string {
  const vars = Object.entries(env)
    .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    .map(([k, v]) => `${k}=${shQuote(v)}`)
  return [
    `cd -- ${shQuote(cwd)} || exit 1`,
    `export STELLWERK_TAB_ID=${shQuote(id)} TERM=xterm-256color COLORTERM=truecolor ${vars.join(' ')}`.trim(),
    's="${SHELL:-}"; [ -x "$s" ] || s="$(command -v bash || command -v sh)"',
    `exec "$s" -l -i -c ${shQuote(command)}`,
  ].join('; ')
}

/** Ziele aus `~/.ssh/config` (nur benannte, ohne Muster), in der Reihenfolge der Datei. */
export function sshConfigHosts(text: string): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*Host\s+(.+?)\s*$/i.exec(line.replace(/#.*$/, ''))
    if (!m) continue
    for (const name of m[1].split(/\s+/))
      if (!/[*?!]/.test(name) && isSshTarget(name) && !out.includes(name)) out.push(name)
  }
  return out
}

/** Ergebnis von `devcontainer up` (eine JSON-Zeile auf stdout): Container, Nutzer und Ordner des Projekts darin. */
export function parseDevContainerUp(out: string): { host: HostRef; folder: string } | { error: string } {
  for (const line of out.split('\n').reverse()) {
    let r: unknown
    try {
      r = JSON.parse(line)
    } catch {
      continue
    }
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (o.outcome !== 'success') return { error: String(o.message ?? o.description ?? o.outcome ?? '') }
    const host = normalizeHost({
      kind: 'container',
      name: o.containerId,
      ...(typeof o.remoteUser === 'string' && o.remoteUser ? { user: o.remoteUser } : {}),
    })
    const folder = typeof o.remoteWorkspaceFolder === 'string' ? o.remoteWorkspaceFolder : ''
    return host && folder.startsWith('/') ? { host, folder } : { error: '' }
  }
  return { error: '' }
}

/** Zustand der Verbindung zu einem Host, für die Oberfläche. */
export interface HostState {
  key: string
  host: HostRef
  /**
   * `connecting`: Verbindung wird aufgebaut, `installing`: Agent wird übertragen, `ready`: verbunden,
   * `auth`: Anmeldung nötig (im Terminal anmelden), `no-node`: auf dem Host fehlt Node.js, `error`: sonst.
   */
  status: 'connecting' | 'installing' | 'ready' | 'auth' | 'no-node' | 'error'
  message: string
}
