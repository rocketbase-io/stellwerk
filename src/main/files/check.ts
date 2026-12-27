import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { toPosix } from '@shared/paths'
import type { CheckProblem, ProjectCheck } from '@shared/types'
import { isBroadRoot, pathOf } from './guard'
import { listFiles } from './list'

// Fehler im ganzen Projekt: `tsc --noEmit` mit dem TypeScript des Projekts. Der Sprachserver prüft nur offene
// Dateien – was Claude anderswo bricht, zeigt erst dieser Lauf. Andere Sprachen melden geschlossene Dateien selbst.

const MAX_CONFIGS = 30
const MAX_PROBLEMS = 2000
const TIMEOUT_MS = 180_000
const PARALLEL = 2

/** JSON mit Kommentaren und Komma am Ende (tsconfig); null = nicht lesbar. */
export function parseJsonc(text: string): Record<string, unknown> | null {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      const start = i++
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
      out += text.slice(start, i + 1)
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 1
    } else if (c === ',' && /^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i + 1, i + 500))) {
      // Komma vor der schließenden Klammer weglassen.
    } else out += c
  }
  try {
    const v = JSON.parse(out.replace(/^\uFEFF/, '')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Zu prüfende Konfigurationen (absolut): jede `tsconfig.json`, bei reinen Verweislisten deren Ziele. */
export function findConfigs(root: string, files: readonly string[]): string[] {
  const out = new Set<string>()
  const visit = (abs: string, depth: number): void => {
    if (out.has(abs) || out.size >= MAX_CONFIGS || depth > 4) return
    let json: Record<string, unknown> | null
    try {
      json = parseJsonc(readFileSync(abs, 'utf8'))
    } catch {
      return
    }
    const refs = Array.isArray(json?.references) ? (json.references as { path?: unknown }[]) : []
    const listOnly = Array.isArray(json?.files) && json.files.length === 0 && !json.include
    if (!(refs.length && listOnly)) out.add(abs)
    for (const r of refs) {
      if (typeof r?.path !== 'string') continue
      const target = resolve(dirname(abs), r.path)
      visit(target.endsWith('.json') ? target : join(target, 'tsconfig.json'), depth + 1)
    }
  }
  for (const f of files) if (/(^|\/)tsconfig\.json$/.test(f)) visit(join(root, f), 0)
  return [...out]
}

/**
 * `datei(zeile,spalte): error TS1234: Text` samt eingerückter Folgezeilen; Pfade relativ zu `root` und immer mit `/`
 * (so kennt sie der Renderer). tsc schreibt unter Windows `src/a.ts` oder `C:/x/src/a.ts`.
 */
export function parseTsc(
  out: string,
  cwd: string,
  root: string,
  platform: string = process.platform,
): CheckProblem[] {
  const { isAbsolute, relative, resolve } = pathOf(platform)
  const list: CheckProblem[] = []
  let last: CheckProblem | null = null
  for (const line of out.split(/\r?\n/)) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line)
    if (m) {
      last = null
      const path = relative(root, isAbsolute(m[1]) ? m[1] : resolve(cwd, m[1]))
      // „Verweis nicht gebaut“ ist kein Fehler im Code (wir bauen nichts).
      if (path.startsWith('..') || isAbsolute(path) || m[5] === 'TS6305') continue
      last = {
        path: platform === 'win32' ? toPosix(path) : path,
        line: Number(m[2]),
        col: Number(m[3]),
        severity: m[4] === 'error' ? 'error' : 'warning',
        message: m[6],
        source: m[5],
      }
      list.push(last)
    } else if (last && /^\s+\S/.test(line)) last.message += `\n${line.trimEnd()}`
    else last = null
  }
  return list
}

/** tsc (bei Vue-Projekten vue-tsc) aus dem nächsten `node_modules` ab der Konfiguration bis zum Projektordner. */
function findTsc(root: string, config: string, vue: boolean): string | null {
  const names = [...(vue ? ['vue-tsc/bin/vue-tsc.js'] : []), 'typescript/bin/tsc']
  for (const name of names)
    for (let d = dirname(config); ; d = dirname(d)) {
      const script = join(d, 'node_modules', name)
      if (existsSync(script)) return script
      if (d === root || dirname(d) === d) break
    }
  return null
}

const running = new Map<string, Set<ChildProcess>>()

function exec(root: string, script: string, args: string[], cwd: string): Promise<string | null> {
  return new Promise((done) => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    const child = spawn(process.execPath, ['--max-old-space-size=4096', script, ...args], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const set = running.get(root) ?? new Set()
    running.set(root, set.add(child))
    let out = ''
    let stopped = false
    const timer = setTimeout(() => {
      stopped = true
      child.kill()
    }, TIMEOUT_MS)
    const end = (text: string | null): void => {
      clearTimeout(timer)
      set.delete(child)
      done(text)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      if (out.length < 8 * 1024 * 1024) out += d
    })
    child.on('error', () => end(null))
    child.on('close', (_code, signal) => end(stopped || signal ? null : out))
  })
}

/** Läufe dieses Projekts beenden (Gruppe geschlossen, App beendet). */
export function stopCheck(root?: string): void {
  for (const [r, set] of running) if (!root || r === root) for (const c of set) c.kill()
}

export async function checkProject(root: string, cacheDir: string): Promise<ProjectCheck> {
  const none: ProjectCheck = { state: 'none', problems: [] }
  if (isBroadRoot(root)) return none
  const { files } = await listFiles(root)
  const vue = files.some((f) => f.endsWith('.vue'))
  const jobs = findConfigs(root, files).flatMap((config) => {
    const script = findTsc(root, config, vue)
    return script ? [{ config, script }] : []
  })
  if (!jobs.length) return none
  mkdirSync(cacheDir, { recursive: true })
  const seen = new Map<string, CheckProblem>()
  let failed = false
  const work = async (): Promise<void> => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { config, script } = job
      const cwd = dirname(config)
      const base = ['-p', config, '--noEmit', '--pretty', 'false']
      // Zwischenstand außerhalb des Projekts: der zweite Lauf prüft nur Geändertes.
      const info = join(cacheDir, `${createHash('sha1').update(config).digest('hex')}.tsbuildinfo`)
      let out = await exec(root, script, [...base, '--incremental', '--tsBuildInfoFile', info], cwd)
      // Verträgt die Konfiguration das nicht, ohne Zwischenstand.
      if (out !== null && /^error TS(5\d{3}|6\d{3}):/m.test(out)) out = await exec(root, script, base, cwd)
      if (out === null) failed = true
      else for (const p of parseTsc(out, cwd, root)) seen.set(`${p.path}:${p.line}:${p.col}:${p.source}`, p)
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, work))
  return { state: failed ? 'failed' : 'ok', problems: [...seen.values()].slice(0, MAX_PROBLEMS) }
}
