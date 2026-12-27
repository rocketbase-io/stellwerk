// Builder eines Projekts für das Scripts-Panel: npm/pnpm/yarn/bun (package.json), Maven, Gradle (Wrapper bevorzugt),
// Make, just, Cargo, Go, Composer – im Projektordner und bis zwei Ebenen tiefer (Monorepos). Main baut die Befehle; der
// Renderer nennt nur Werkzeug und Aufgabe.
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { BuildTool, BuildTask } from '@shared/types'
import { toPosix } from '@shared/paths'
import { commandLine } from '@shared/shell'
import { isBroadRoot, isProtectedDir } from './guard'
import { detectManager, parseScripts } from './scripts'

const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'vendor', 'src', 'test', 'tests'])

function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** Nächster Ordner ab `dir` aufwärts bis `root`, in dem `name` liegt. */
function upward(root: string, dir: string, name: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    if (!relative(root, d).startsWith('..') && existsSync(join(d, name))) return d
    if (d === root || dirname(d) === d) return null
  }
}

/** Ziele eines Makefiles (ohne Muster-, Spezial- und Variablenzeilen). */
export function makeTargets(text: string): string[] {
  const out: string[] = []
  for (const l of text.split('\n')) {
    const m = /^([A-Za-z0-9][\w.-]*)\s*:(?![=:])/.exec(l)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out.slice(0, 60)
}

/** Rezepte einer justfile. */
export function justRecipes(text: string): string[] {
  const out: string[] = []
  for (const l of text.split('\n')) {
    const m = /^@?([A-Za-z][\w-]*)(?:\s+[^:]*)?:(?!=)/.exec(l)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out.slice(0, 60)
}

function tool(
  root: string,
  dir: string,
  kind: BuildTool['kind'],
  label: string,
  tasks: BuildTask[],
): BuildTool {
  // Immer mit `/`: der Ordner landet in Startprofilen, die zwischen Geräten abgeglichen werden.
  const rel = toPosix(relative(root, dir))
  return { id: `${kind}:${rel || '.'}`, kind, label, dir: rel, tasks }
}

/**
 * Wrapper eines Build-Werkzeugs (`mvnw`, `gradlew`) als Programm für die Befehlszeile, von `dir` aus gesehen; null =
 * keiner. Windows führt nur `mvnw.cmd`/`gradlew.bat` aus – liegt allein das Unix-Skript im Projekt, gilt das als
 * kein Wrapper. Im selben Ordner `./mvnw` bzw. `.\mvnw.cmd` (ohne Ordner suchte die Shell in PATH).
 */
export function wrapperProgram(
  root: string,
  dir: string,
  name: 'mvnw' | 'gradlew',
  platform: string,
): string | null {
  const win = platform === 'win32'
  const file = win ? (name === 'mvnw' ? 'mvnw.cmd' : 'gradlew.bat') : name
  const at = upward(root, dir, file)
  if (!at) return null
  const rel = join(relative(dir, at) || '.', file)
  return win ? rel.replace(/\//g, '\\').replace(/^(?!\.)/, '.\\') : toPosix(rel).replace(/^(?!\.)/, './')
}

function buildersIn(root: string, dir: string, platform: string): BuildTool[] {
  const out: BuildTool[] = []
  const has = (f: string): boolean => existsSync(join(dir, f))
  // Befehle sind Text für die Shell der Tabs: unter PowerShell wäre ein gequotetes Programm am Zeilenanfang ein
  // Ausdruck, `commandLine` setzt dort `&` davor.
  const line = (program: string, ...args: string[]): string => commandLine(program, args, platform)

  const pkgText = read(join(dir, 'package.json'))
  if (pkgText) {
    let pkg: Record<string, unknown> = {}
    try {
      pkg = JSON.parse(pkgText)
    } catch {
      // kaputt – trotzdem als Projekt zeigen
    }
    const lockDir =
      ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json']
        .map((f) => upward(root, dir, f))
        .find(Boolean) ?? dir
    const manager = detectManager((f) => existsSync(join(lockDir, f)), pkg.packageManager)
    const tasks = parseScripts(pkg).map((s) => ({
      name: s.name,
      detail: s.command,
      command: line(manager, 'run', s.name),
    }))
    out.push(tool(root, dir, 'npm', manager, tasks))
  }

  const pom = read(join(dir, 'pom.xml'))
  if (pom !== null) {
    const wrapper = wrapperProgram(root, dir, 'mvnw', platform)
    const goals = ['clean', 'compile', 'test', 'package', 'verify', 'install']
    if (/spring-boot-maven-plugin|spring-boot-starter/.test(pom)) goals.push('spring-boot:run')
    if (/quarkus-maven-plugin/.test(pom)) goals.push('quarkus:dev')
    if (/spotless-maven-plugin/.test(pom)) goals.push('spotless:apply')
    out.push(
      tool(
        root,
        dir,
        'maven',
        wrapper ? 'mvnw' : 'Maven',
        goals.map((g) => ({ name: g, command: line(wrapper ?? 'mvn', g) })),
      ),
    )
  }

  const gradleFile = ['build.gradle.kts', 'build.gradle'].find(has)
  if (gradleFile) {
    const text = read(join(dir, gradleFile)) ?? ''
    const wrapper = wrapperProgram(root, dir, 'gradlew', platform)
    const tasks = ['build', 'test', 'clean', 'assemble', 'check']
    if (/org\.springframework\.boot/.test(text)) tasks.push('bootRun')
    if (/\bapplication\b/.test(text)) tasks.push('run')
    if (/spotless/.test(text)) tasks.push('spotlessApply')
    out.push(
      tool(
        root,
        dir,
        'gradle',
        wrapper ? 'gradlew' : 'Gradle',
        tasks.map((t) => ({ name: t, command: line(wrapper ?? 'gradle', t) })),
      ),
    )
  }

  const makefile = ['Makefile', 'makefile', 'GNUmakefile'].find(has)
  if (makefile) {
    const targets = makeTargets(read(join(dir, makefile)) ?? '')
    if (targets.length)
      out.push(
        tool(
          root,
          dir,
          'make',
          'make',
          targets.map((t) => ({ name: t, command: line('make', t) })),
        ),
      )
  }

  const justfile = ['justfile', 'Justfile', '.justfile'].find(has)
  if (justfile) {
    const recipes = justRecipes(read(join(dir, justfile)) ?? '')
    if (recipes.length)
      out.push(
        tool(
          root,
          dir,
          'just',
          'just',
          recipes.map((r) => ({ name: r, command: line('just', r) })),
        ),
      )
  }

  if (has('Cargo.toml'))
    out.push(
      tool(
        root,
        dir,
        'cargo',
        'cargo',
        ['build', 'run', 'test', 'check', 'clippy', 'fmt'].map((t) => ({
          name: t,
          command: line('cargo', t),
        })),
      ),
    )

  if (has('go.mod'))
    out.push(
      tool(root, dir, 'go', 'go', [
        { name: 'build', command: line('go', 'build', './...') },
        { name: 'test', command: line('go', 'test', './...') },
        { name: 'run', command: line('go', 'run', '.') },
        { name: 'vet', command: line('go', 'vet', './...') },
      ]),
    )

  const composer = read(join(dir, 'composer.json'))
  if (composer !== null) {
    let scripts: string[] = []
    try {
      const c = JSON.parse(composer) as { scripts?: Record<string, unknown> }
      scripts = Object.keys(c.scripts ?? {}).filter((s) => !/^(pre|post)-/.test(s))
    } catch {
      // ohne Scripts
    }
    out.push(
      tool(root, dir, 'composer', 'composer', [
        { name: 'install', command: 'composer install' },
        ...scripts.map((s) => ({ name: s, command: line('composer', 'run-script', s) })),
      ]),
    )
  }
  return out
}

/**
 * Alle Builder im Projekt (Wurzel zuerst, dann Unterordner bis `depth` Ebenen). `platform` bestimmt die Shell, für
 * die die Befehle gelten (PowerShell unter `win32`, sonst POSIX). Früher stand hier eine Quote-Funktion; wer noch
 * eine übergibt, bekommt die Befehle für das laufende System.
 */
export function readBuilders(root: string, platform: string = process.platform, depth = 2): BuildTool[] {
  const out: BuildTool[] = []
  if (isBroadRoot(root)) return out
  const walk = (dir: string, level: number): void => {
    out.push(...buildersIn(root, dir, platform))
    if (level >= depth || out.length > 40) return
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name)))
      if (
        e.isDirectory() &&
        !e.name.startsWith('.') &&
        !SKIP.has(e.name) &&
        !isProtectedDir(join(dir, e.name))
      )
        walk(join(dir, e.name), level + 1)
  }
  walk(root, 0)
  return out
}
