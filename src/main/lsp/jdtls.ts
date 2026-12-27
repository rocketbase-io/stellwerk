// Eclipse jdtls (Java Language Server): Java finden, jdtls einmalig herunterladen, Startbefehl bauen.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import * as tar from 'tar'
import { exeName, findProgram } from '../proc/program'

/** jdtls braucht mindestens Java 21. */
export const MIN_JAVA = 21
const BASE = 'https://download.eclipse.org/jdtls'

export interface JavaHome {
  home: string
  version: number
}

/** Hauptversion aus `<JAVA_HOME>/release` (`JAVA_VERSION="25.0.1"`, alt `"1.8.0_402"`). */
export function parseJavaRelease(text: string): number | null {
  const m = /^JAVA_VERSION="([^"]+)"/m.exec(text)
  if (!m) return null
  const parts = m[1].split(/[._-]/).map(Number)
  const major = parts[0] === 1 ? parts[1] : parts[0]
  return Number.isFinite(major) ? major : null
}

/** Neuestes JDK ab `MIN_JAVA`; bei gleicher Version gewinnt das zuerst genannte (JAVA_HOME vor Funden). */
export function pickJava(found: JavaHome[]): JavaHome | null {
  let best: JavaHome | null = null
  for (const j of found) if (j.version >= MIN_JAVA && (!best || j.version > best.version)) best = j
  return best
}

const sh = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 5000, encoding: 'utf8', windowsHide: true }, (err, out) =>
      resolve(err ? '' : out.trim()),
    ),
  )

/** `java` eines JDK (`bin/java`, unter Windows `bin\\java.exe`). */
export const javaBin = (home: string, platform: string = process.platform): string =>
  (platform === 'win32' ? win32.join : join)(home, 'bin', exeName('java', platform))

function readHome(home: string): JavaHome | null {
  try {
    const v = parseJavaRelease(readFileSync(join(home, 'release'), 'utf8'))
    return v && existsSync(javaBin(home)) ? { home, version: v } : null
  } catch {
    return null
  }
}

const subdirs = (dir: string): string[] => {
  try {
    return readdirSync(dir).map((n) => join(dir, n))
  } catch {
    return []
  }
}

/**
 * Mögliche JDK-Ordner unter Windows: JAVA_HOME, das `java` aus PATH, die Ordner der üblichen Installer unter
 * „Programme“, von IntelliJ geladene JDKs und scoop. Ob dort wirklich ein JDK liegt, prüft `readHome`.
 */
export function winJavaCandidates(
  env: NodeJS.ProcessEnv,
  home: string,
  list: (dir: string) => string[] = subdirs,
  find: (name: string, path: string) => string | null = (name, path) =>
    findProgram(name, { path, platform: 'win32' }),
): string[] {
  const out: string[] = []
  if (env.JAVA_HOME) out.push(env.JAVA_HOME)
  // `…\bin\java.exe` → Ordner über `bin`. Der Verweis von Oracle (`…\javapath\java.exe`) fällt bei der Prüfung durch.
  const java = find('java', env.PATH ?? env.Path ?? '')
  if (java) out.push(win32.dirname(win32.dirname(java)))
  const programs = [...new Set([env.ProgramFiles, env.ProgramW6432].filter((d): d is string => !!d))]
  for (const base of programs) {
    for (const vendor of ['Java', 'Eclipse Adoptium', 'Zulu', 'Amazon Corretto', 'BellSoft'])
      out.push(...list(win32.join(base, vendor)))
    // Unter „Microsoft“ liegt vieles: nur die JDKs (`jdk-21.0.4.7-hotspot`).
    out.push(...list(win32.join(base, 'Microsoft')).filter((d) => /^jdk-/i.test(win32.basename(d))))
  }
  const user = env.USERPROFILE || home
  out.push(...list(win32.join(user, '.jdks')))
  for (const app of list(win32.join(user, 'scoop', 'apps')))
    if (/jdk|java|temurin|zulu|corretto|graalvm/i.test(win32.basename(app)))
      out.push(win32.join(app, 'current'))
  return out
}

/** Sucht ein JDK ≥ 21: JAVA_HOME der Login-Shell, java_home, SDKMAN, Homebrew, übliche JVM-Ordner (macOS, Linux, IntelliJ). */
export async function findJava(shell: string): Promise<JavaHome | null> {
  const home = homedir()
  // Windows: keine Login-Shell, die man fragen könnte, und kein java_home – nur Umgebung und feste Orte.
  if (process.platform === 'win32')
    return pickJava(
      winJavaCandidates(process.env, home)
        .map(readHome)
        .filter((j): j is JavaHome => !!j),
    )
  const candidates: string[] = []
  const shellHome = await sh(shell, ['-l', '-c', 'printf "%s" "$JAVA_HOME"'])
  if (shellHome) candidates.push(shellHome)
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME)
  const jh = await sh('/usr/libexec/java_home', ['-v', `${MIN_JAVA}+`])
  if (jh) candidates.push(jh)
  candidates.push(...subdirs(join(home, '.sdkman/candidates/java')).filter((d) => !d.endsWith('/current')))
  for (const dir of ['/opt/homebrew/opt', '/usr/local/opt'])
    for (const d of subdirs(dir))
      if (/\/openjdk(@\d+)?$/.test(d)) candidates.push(join(d, 'libexec/openjdk.jdk/Contents/Home'))
  for (const dir of [join(home, 'Library/Java/JavaVirtualMachines'), '/Library/Java/JavaVirtualMachines'])
    for (const d of subdirs(dir)) candidates.push(join(d, 'Contents/Home'))
  // Linux: Pakete der Distribution; überall: von IntelliJ geladene JDKs.
  for (const dir of ['/usr/lib/jvm', '/usr/lib64/jvm', '/usr/java', join(home, '.jdks')])
    candidates.push(...subdirs(dir))
  return pickJava(candidates.map(readHome).filter((j): j is JavaHome => !!j))
}

const semver = (v: string): number[] => v.split('.').map((x) => Number.parseInt(x, 10) || 0)
const cmpVer = (a: string, b: string): number => {
  const x = semver(a)
  const y = semver(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/** Neuestes Lombok aus dem lokalen Maven-Repository (als Java-Agent, sonst kennt jdtls `@Builder` & Co. nicht). */
export function findLombok(): string | null {
  const dir = join(homedir(), '.m2/repository/org/projectlombok/lombok')
  const versions = subdirs(dir)
    .map((d) => d.slice(dir.length + 1))
    .filter((v) => /^\d+(\.\d+)+$/.test(v))
    .sort(cmpVer)
    .reverse()
  for (const v of versions) {
    const jar = join(dir, v, `lombok-${v}.jar`)
    if (existsSync(jar)) return jar
  }
  return null
}

/** Höchste Version aus der Verzeichnisliste `milestones/`. */
export function latestMilestone(html: string): string | null {
  const all = [...html.matchAll(/milestones\/(\d+\.\d+\.\d+)/g)].map((m) => m[1])
  return all.sort(cmpVer).at(-1) ?? null
}

const launcherIn = (dir: string): string | null => {
  const jar = subdirs(join(dir, 'plugins')).find((p) => /org\.eclipse\.equinox\.launcher_.*\.jar$/.test(p))
  return jar ?? null
}

/** Installiertes jdtls unter `base` (Ordner je Version, `current` nennt die aktive). */
export function installedJdtls(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    const dir = join(base, v)
    return v && launcherIn(dir) ? dir : null
  } catch {
    return null
  }
}

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { headers: { 'User-Agent': 'stellwerk' } })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r
}

/** Lädt den neuesten Meilenstein von jdtls (~50 MB), prüft die SHA-256 und entpackt ihn nach `base/<version>`. */
export async function installJdtls(base: string, onProgress: (pct: number) => void): Promise<string> {
  const version = latestMilestone(await (await get(`${BASE}/milestones/`)).text())
  if (!version) throw new Error('jdtls: keine Version gefunden')
  const name = (await (await get(`${BASE}/milestones/${version}/latest.txt`)).text()).trim()
  if (!/^jdt-language-server-[\w.-]+\.tar\.gz$/.test(name))
    throw new Error(`jdtls: unerwarteter Name ${name}`)
  const url = `${BASE}/milestones/${version}/${name}`
  const expected = (await (await get(`${url}.sha256`)).text()).trim().split(/\s+/)[0].toLowerCase()

  const res = await get(url)
  const total = Number(res.headers.get('content-length')) || 0
  const chunks: Buffer[] = []
  let got = 0
  const reader = res.body!.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    got += value.length
    if (total) onProgress(Math.round((got / total) * 100))
  }
  const data = Buffer.concat(chunks)
  const hash = createHash('sha256').update(data).digest('hex')
  if (expected && hash !== expected) throw new Error('jdtls: Prüfsumme stimmt nicht')

  await mkdir(base, { recursive: true })
  const archive = join(base, name)
  const tmp = join(base, `${version}.tmp`)
  const dir = join(base, version)
  await writeFile(archive, data)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  try {
    await tar.x({ file: archive, cwd: tmp })
  } finally {
    await rm(archive, { force: true })
  }
  await rm(dir, { recursive: true, force: true })
  await rename(tmp, dir)
  await writeFile(join(base, 'current'), version)
  return dir
}

/**
 * Ordner der Konfiguration je System (das Archiv von jdtls ist für alle gleich und bringt jeden mit). Für Windows
 * gibt es nur `config_win`, auch auf ARM.
 */
export function jdtlsConfig(platform: string, arm: boolean): string {
  if (platform === 'win32') return 'config_win'
  if (platform === 'darwin') return arm ? 'config_mac_arm' : 'config_mac'
  return arm ? 'config_linux_arm' : 'config_linux'
}

/** Startargumente für `java` (wie das mitgelieferte Python-Skript, mit geteilter, schreibgeschützter Konfiguration). */
export function jdtlsArgs(opts: {
  install: string
  data: string
  lombok: string | null
  arm: boolean
  platform?: string
}): string[] {
  const launcher = launcherIn(opts.install)
  if (!launcher) throw new Error('jdtls: Launcher fehlt')
  const config = join(opts.install, jdtlsConfig(opts.platform ?? process.platform, opts.arm))
  return [
    '-Declipse.application=org.eclipse.jdt.ls.core.id1',
    '-Dosgi.bundles.defaultStartLevel=4',
    '-Declipse.product=org.eclipse.jdt.ls.core.product',
    '-Dosgi.checkConfiguration=true',
    `-Dosgi.sharedConfiguration.area=${config}`,
    '-Dosgi.sharedConfiguration.area.readOnly=true',
    '-Dosgi.configuration.cascaded=true',
    '-Dlog.level=ERROR',
    // .project/.classpath/.settings im Arbeitsbereich statt im Projekt ablegen (wirkt nur als JVM-Argument).
    '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
    '-Xms256m',
    '-Xmx2G',
    '-XX:+UseParallelGC',
    '--add-modules=ALL-SYSTEM',
    '--add-opens',
    'java.base/java.util=ALL-UNNAMED',
    '--add-opens',
    'java.base/java.lang=ALL-UNNAMED',
    ...(opts.lombok ? [`-javaagent:${opts.lombok}`] : []),
    '-jar',
    launcher,
    '-configuration',
    join(opts.data, 'config'),
    '-data',
    join(opts.data, 'workspace'),
  ]
}
