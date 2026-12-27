// Tests aus dem Editor starten („▶“ über Testklassen und -methoden). Der Renderer nennt nur Datei und Testnamen;
// den Befehl baut Main – je nach Projekt Maven/Gradle (Wrapper bevorzugt), Vitest/Jest oder pytest – und startet ihn
// in einem Terminal der Gruppe. Kein beliebiger Befehl aus dem Renderer.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { TestRun } from '@shared/types'
import { baseName, toPosix } from '@shared/paths'
import { commandLine } from '@shared/shell'
import { exeName, venvBin } from '../proc/program'
import { cmdSafe } from './names'
import { detectManager } from './scripts'

export interface TestCommand {
  /** Arbeitsordner (absolut). */
  cwd: string
  command: string
  /** Name des Terminals. */
  name: string
}

/** Nächster Ordner ab `dir` aufwärts (höchstens bis `root`), in dem `test(dir)` zutrifft. */
function upward(root: string, dir: string, test: (d: string) => boolean): string | null {
  for (let d = dir; ; d = dirname(d)) {
    if (!relative(root, d).startsWith('..') && test(d)) return d
    if (d === root || dirname(d) === d) return null
  }
}

const JAVA_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/
const IDENT = /^[A-Za-z_$][\w$]*$/

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Befehl für einen Testlauf. `root` = Gruppenordner, `abs` = Testdatei (schon über `resolveInside` geprüft).
 * null, wenn das Projekt kein bekanntes Testwerkzeug hat. `platform` bestimmt die Shell des Terminals (PowerShell
 * unter `win32`): jedes Argument geht einzeln durch `commandLine`, Namen aus der Datei können dort also weder mit
 * `;`, `$( )` noch mit `'` einen zweiten Befehl beginnen.
 */
export function testCommand(
  root: string,
  abs: string,
  run: TestRun,
  platform: string = process.platform,
): TestCommand | null {
  const win = platform === 'win32'
  const dir = dirname(abs)
  const label = run.method ?? run.test ?? run.className ?? baseName(abs)
  const line = (program: string, ...args: string[]): string => commandLine(program, args, platform)
  // Windows: Maven, Gradle, npm & Co. sind `.cmd`/`.bat`. Was dort ankommt, liest cmd.exe noch einmal – ein
  // Dateiname mit `&` wäre ein zweiter Befehl. Solche Dateien starten wir nicht.
  const safe = (arg: string): boolean => !win || cmdSafe(arg)

  if (abs.endsWith('.java') || abs.endsWith('.kt')) {
    if (!run.className || !JAVA_NAME.test(run.className)) return null
    if (run.method && !IDENT.test(run.method)) return null
    const maven = upward(root, dir, (d) => existsSync(join(d, 'pom.xml')))
    const gradle = upward(root, dir, (d) =>
      ['build.gradle', 'build.gradle.kts'].some((f) => existsSync(join(d, f))),
    )
    // Das nähere Build-Werkzeug gewinnt (Monorepos mit beidem sind selten).
    if (maven && (!gradle || maven.length >= gradle.length)) {
      // Windows führt nur `mvnw.cmd` aus; liegt allein das Unix-Skript im Projekt, bleibt `mvn`.
      const script = win ? 'mvnw.cmd' : 'mvnw'
      const wrapper = upward(root, maven, (d) => existsSync(join(d, script)))
      const simple = run.className.split('.').pop()!
      const filter = run.method ? `${simple}#${run.method}` : simple
      return {
        cwd: maven,
        // Ganze Argumente gequotet: PowerShell 5.1 trennte `-Dsurefire.fail…=false` sonst am Punkt.
        command: line(
          wrapper ? join(wrapper, script) : 'mvn',
          'test',
          `-Dtest=${filter}`,
          '-Dsurefire.failIfNoSpecifiedTests=false',
        ),
        name: `Test ${label}`,
      }
    }
    if (gradle) {
      const script = win ? 'gradlew.bat' : 'gradlew'
      const wrapper = upward(root, gradle, (d) => existsSync(join(d, script)))
      const cwd = wrapper ?? gradle
      const project = toPosix(relative(cwd, gradle))
      if (!safe(project)) return null
      const filter = run.method ? `${run.className}.${run.method}` : run.className
      return {
        cwd,
        command: line(
          wrapper ? (win ? `.\\${script}` : `./${script}`) : 'gradle',
          ...(project ? ['-p', project] : []),
          'test',
          '--tests',
          filter,
        ),
        name: `Test ${label}`,
      }
    }
    return null
  }

  if (/\.[cm]?[jt]sx?$/.test(abs)) {
    const pkgDir = upward(root, dir, (d) => existsSync(join(d, 'package.json')))
    if (!pkgDir) return null
    const pkg = readJson(join(pkgDir, 'package.json')) ?? {}
    const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) } as Record<
      string,
      unknown
    >
    const lockDir = upward(root, pkgDir, (d) =>
      ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'].some((f) =>
        existsSync(join(d, f)),
      ),
    )
    const manager = detectManager(
      (f) => !!lockDir && existsSync(join(lockDir, f)),
      (pkg as { packageManager?: unknown }).packageManager,
    )
    const exec = manager === 'npm' ? ['npx'] : manager === 'bun' ? ['bunx'] : [manager, 'exec']
    const tool = 'vitest' in deps ? 'vitest' : 'jest' in deps ? 'jest' : null
    if (!tool) return null
    // Vitest und Jest nehmen den Pfad auch unter Windows mit `/` (für Jest wäre `\` ein Fluchtzeichen im Muster).
    const file = win ? toPosix(relative(pkgDir, abs)) : relative(pkgDir, abs)
    if (!safe(file)) return null
    const pattern = run.test?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Ein Testname, den cmd.exe auswerten würde, fällt weg: dann läuft die ganze Datei.
    const name = pattern && safe(pattern) ? ['-t', pattern] : []
    return {
      cwd: pkgDir,
      command: line(exec[0], ...exec.slice(1), tool, ...(tool === 'vitest' ? ['run'] : []), file, ...name),
      name: `Test ${label}`,
    }
  }

  if (abs.endsWith('.py')) {
    const proj = upward(root, dir, (d) =>
      ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini'].some((f) => existsSync(join(d, f))),
    )
    const cwd = proj ?? root
    const venv = ['.venv', 'venv']
      .map((v) => join(venvBin(join(cwd, v), platform), exeName('pytest', platform)))
      .find((p) => existsSync(p))
    const file = win ? toPosix(relative(cwd, abs)) : relative(cwd, abs)
    const node = [file, run.className, run.method ?? run.test].filter(Boolean).join('::')
    if ([run.className, run.method, run.test].some((x) => x && !IDENT.test(x))) return null
    return {
      cwd,
      command: venv ? line(venv, node) : line('python', '-m', 'pytest', node),
      name: `Test ${label}`,
    }
  }
  return null
}
