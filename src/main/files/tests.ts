// Tests aus dem Editor starten („▶“ über Testklassen und -methoden). Der Renderer nennt nur Datei und Testnamen;
// den Befehl baut Main – je nach Projekt Maven/Gradle (Wrapper bevorzugt), Vitest/Jest oder pytest – und startet ihn
// in einem Terminal der Gruppe. Kein beliebiger Befehl aus dem Renderer.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { TestRun } from '@shared/types'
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
 * null, wenn das Projekt kein bekanntes Testwerkzeug hat.
 */
export function testCommand(
  root: string,
  abs: string,
  run: TestRun,
  quote: (s: string) => string,
): TestCommand | null {
  const dir = dirname(abs)
  const label = run.method ?? run.test ?? run.className ?? abs.split('/').pop()!

  if (abs.endsWith('.java') || abs.endsWith('.kt')) {
    if (!run.className || !JAVA_NAME.test(run.className)) return null
    if (run.method && !IDENT.test(run.method)) return null
    const maven = upward(root, dir, (d) => existsSync(join(d, 'pom.xml')))
    const gradle = upward(root, dir, (d) =>
      ['build.gradle', 'build.gradle.kts'].some((f) => existsSync(join(d, f))),
    )
    // Das nähere Build-Werkzeug gewinnt (Monorepos mit beidem sind selten).
    if (maven && (!gradle || maven.length >= gradle.length)) {
      const wrapper = upward(root, maven, (d) => existsSync(join(d, 'mvnw')))
      const mvn = wrapper ? quote(join(wrapper, 'mvnw')) : 'mvn'
      const simple = run.className.split('.').pop()!
      const filter = run.method ? `${simple}#${run.method}` : simple
      return {
        cwd: maven,
        command: `${mvn} test -Dtest=${quote(filter)} -Dsurefire.failIfNoSpecifiedTests=false`,
        name: `Test ${label}`,
      }
    }
    if (gradle) {
      const wrapper = upward(root, gradle, (d) => existsSync(join(d, 'gradlew')))
      const cwd = wrapper ?? gradle
      const project = relative(cwd, gradle)
      const filter = run.method ? `${run.className}.${run.method}` : run.className
      return {
        cwd,
        command: `${wrapper ? './gradlew' : 'gradle'}${project ? ` -p ${quote(project)}` : ''} test --tests ${quote(filter)}`,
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
    const exec = manager === 'npm' ? 'npx' : manager === 'bun' ? 'bunx' : `${manager} exec`
    const tool = 'vitest' in deps ? 'vitest' : 'jest' in deps ? 'jest' : null
    if (!tool) return null
    const file = relative(pkgDir, abs)
    const name = run.test ? ` -t ${quote(run.test.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}` : ''
    return {
      cwd: pkgDir,
      command: `${exec} ${tool}${tool === 'vitest' ? ' run' : ''} ${quote(file)}${name}`,
      name: `Test ${label}`,
    }
  }

  if (abs.endsWith('.py')) {
    const proj = upward(root, dir, (d) =>
      ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini'].some((f) => existsSync(join(d, f))),
    )
    const cwd = proj ?? root
    const venv = ['.venv', 'venv'].map((v) => join(cwd, v, 'bin', 'pytest')).find((p) => existsSync(p))
    const node = [relative(cwd, abs), run.className, run.method ?? run.test].filter(Boolean).join('::')
    if ([run.className, run.method, run.test].some((x) => x && !IDENT.test(x))) return null
    return {
      cwd,
      command: `${venv ? quote(venv) : 'python -m pytest'} ${quote(node)}`,
      name: `Test ${label}`,
    }
  }
  return null
}
