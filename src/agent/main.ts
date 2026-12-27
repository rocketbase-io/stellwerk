// Agent von stellwerk auf einem entfernten Rechner (SSH, Container, WSL). stellwerk überträgt diese eine Datei nach
// `~/.stellwerk-server/<stand>/` und startet sie mit dem Node des Hosts. Gesprochen wird über stdin/stdout
// (`main/host/rpc.ts`); endet die Leitung, endet der Agent. Er führt dieselben Dienste aus wie der Hauptprozess
// für lokale Projekte (`main/host/services.ts`).
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_DIR } from '@shared/host'
import { setLanguage } from '@shared/i18n'
import { dispatch, Peer, READY_MARK } from '../main/host/rpc'
import { createServices, folderTrash } from '../main/host/services'
import { runKeeper } from './keeper'

const arg = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? (process.argv[at + 1] ?? null) : null
}

const dataDir = join(homedir(), AGENT_DIR, 'data')
mkdirSync(dataDir, { recursive: true, mode: 0o700 })

// Dieselbe Datei ist auch der Halter der Terminals: als eigener Prozess gestartet, mit dem Socket als Argument.
if (process.argv.includes('--keeper')) {
  const socket = arg('keeper')
  if (socket) runKeeper(socket)
  else process.exit(2)
} else serve()

function serve(): void {
  // stdout gehört der Leitung: was sonst jemand dorthin schriebe, geht nach stderr.
  const out = process.stdout.write.bind(process.stdout)
  console.log = (...a: unknown[]) => console.error(...a)
  console.info = console.log

  const lang = arg('lang')
  if (lang && /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)?$/.test(lang)) setLanguage(lang)

  const peer: Peer = new Peer(
    (line) => out(`${line}\n`),
    (method, args) => dispatch(services, method, args),
  )

  const services = createServices({
    dataDir,
    trash: folderTrash(join(dataDir, 'trash')),
    emit: (event) => peer.notify('host', event),
    confirm: async (o) => (await peer.call('confirm', [o])) === true,
    keeper: { node: process.execPath, script: process.argv[1] },
  })

  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => peer.feed(chunk))
  const bye = (): void => process.exit(0)
  process.stdin.on('end', bye)
  process.stdin.on('close', bye)
  process.stdout.on('error', bye)
  process.on('SIGHUP', bye)
  // Ein Fehler in einem Dienst darf die Leitung nicht kappen.
  process.on('uncaughtException', (e) => console.error('[stellwerk-agent]', e))
  process.on('unhandledRejection', (e) => console.error('[stellwerk-agent]', e))

  out(`${READY_MARK}\n`)
}
