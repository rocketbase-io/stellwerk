// Baut stellwerk und ersetzt /Applications/stellwerk.app (`pnpm install:app`, mit offenen Änderungen `--dirty`).
// Läuft stellwerk gerade, bleibt es offen: ein abgekoppelter Prozess wartet auf das Beenden, tauscht dann die App
// und startet die neue. So überlebt der Tausch auch, wenn dieser Befehl in einem stellwerk-Tab läuft.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const APP = '/Applications/stellwerk.app'
const NEXT = '/Applications/.stellwerk-neu.app'
const OLD = '/Applications/.stellwerk-alt.app'
const LOG = join(homedir(), 'Library/Logs/stellwerk-install.log')
// Die App hieß früher „pitstop“: sie wird beim Tausch in den Papierkorb gelegt (ihre Daten übernimmt stellwerk).
const LEGACY = '/Applications/pitstop.app'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' })
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const remove = (path) => rmSync(path, { recursive: true, force: true })

function isRunning() {
  // -a: macOS-pgrep lässt sonst die eigenen Elternprozesse weg – läuft der Befehl in einem stellwerk-Tab, ist
  // stellwerk einer davon und würde nie gefunden.
  // Die alte pitstop-App zählt mit: stellwerk darf ihre Daten erst übernehmen, wenn sie beendet ist.
  const pattern =
    '^/Applications/(stellwerk\\.app/Contents/MacOS/stellwerk|pitstop\\.app/Contents/MacOS/pitstop)'
  const r = spawnSync('/usr/bin/pgrep', ['-a', '-f', pattern])
  if (r.status === 0) return true
  if (r.status === 1) return false
  // Im Zweifel nicht tauschen: eine laufende App würde Dateien der neuen Version nachladen.
  throw new Error(`pgrep fehlgeschlagen: ${r.error ?? r.stderr}`)
}

function swapAndOpen() {
  remove(OLD)
  if (existsSync(APP)) renameSync(APP, OLD)
  try {
    renameSync(NEXT, APP)
  } catch (e) {
    if (existsSync(OLD)) renameSync(OLD, APP)
    throw e
  }
  remove(OLD)
  if (existsSync(LEGACY)) {
    const trash = join(homedir(), '.Trash', `pitstop-${Date.now()}.app`)
    renameSync(LEGACY, trash)
    console.log(`Alte App in den Papierkorb gelegt: ${trash}`)
  }
  // `open` reicht seine Umgebung weiter: Variablen aus Dev-Modus oder Claude gehören nicht in die App.
  const { HOME, USER, LOGNAME, SHELL, TMPDIR } = process.env
  const env = { HOME, USER, LOGNAME, SHELL, TMPDIR, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  execFileSync('/usr/bin/open', [APP], { env })
}

async function waitAndSwap() {
  while (isRunning()) await sleep(500)
  // Nach mehreren Installationen warten mehrere Prozesse: der erste tauscht, die anderen finden nichts mehr.
  if (existsSync(NEXT)) swapAndOpen()
}

function install() {
  if (process.platform !== 'darwin') throw new Error('Die lokale Installation gibt es nur für macOS.')
  const dirty = git('status', '--porcelain', '--untracked-files=no')
  if (dirty && !process.argv.includes('--dirty'))
    throw new Error(`Es gibt offene Änderungen. Erst committen oder mit --dirty bauen:\n${dirty}`)

  const hash = git('rev-parse', '--short', 'HEAD')
  const base = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const version = `${base}-local.g${hash}${dirty ? '.dirty' : ''}`
  console.log(`stellwerk ${version} (Branch ${git('branch', '--show-current') || 'ohne'})`)

  run('pnpm', ['typecheck'])
  run('pnpm', ['test'])
  run('pnpm', ['exec', 'electron-vite', 'build'])
  run('pnpm', ['build:plugins'])
  run('pnpm', ['build:agent'])
  run('pnpm', ['build:native'])
  run('pnpm', ['build:licenses'])
  run('pnpm', [
    ...['exec', 'electron-builder', '--mac', '--dir', '--arm64', '--publish', 'never'],
    `-c.extraMetadata.version=${version}`,
  ])

  // Erst vollständig kopieren, dann umbenennen: ein schon wartender Prozess sieht nie eine halbe App.
  const copy = `${NEXT}.${process.pid}`
  try {
    run('/usr/bin/ditto', [join(root, 'dist/mac-arm64/stellwerk.app'), copy])
    remove(NEXT)
    renameSync(copy, NEXT)
  } finally {
    remove(copy)
  }

  if (!isRunning()) {
    swapAndOpen()
    console.log(`Installiert und gestartet: ${APP}`)
    return
  }
  mkdirSync(dirname(LOG), { recursive: true })
  const log = openSync(LOG, 'a')
  spawn(process.execPath, [fileURLToPath(import.meta.url), '--wait'], {
    cwd: '/',
    detached: true,
    stdio: ['ignore', log, log],
  }).unref()
  console.log('stellwerk läuft noch. Beim Beenden (⌘Q) wird es ersetzt und neu gestartet.')
}

try {
  if (process.argv.includes('--wait')) await waitAndSwap()
  else install()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
}
