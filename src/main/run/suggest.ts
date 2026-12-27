import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { baseName, toPosix } from '@shared/paths'
import type { BuildTool } from '@shared/types'
import type { RunProfile, RunSuggestion } from '@shared/run'

/** Aufgaben, die ein Programm starten statt es nur zu bauen – je Werkzeug die beste zuerst. */
const START: Record<string, string[]> = {
  npm: ['dev', 'start', 'serve', 'develop', 'start:dev'],
  make: ['dev', 'start', 'serve', 'run', 'up'],
  just: ['dev', 'start', 'serve', 'run', 'up'],
  maven: ['spring-boot:run', 'quarkus:dev'],
  gradle: ['bootRun', 'run'],
  composer: ['dev', 'serve', 'start'],
  cargo: ['run'],
  go: ['run'],
}
/** Im Projektordner zählt zuerst, was der Nutzer selbst als Start geschrieben hat, dann die Werkzeuge der Sprache. */
const ORDER = Object.keys(START)

/** Bei Cargo und Go steht „run“ immer in der Liste; nur anbieten, wenn es ein Programm gibt. */
const NEEDS: Record<string, string> = { cargo: 'src/main.rs', go: 'main.go' }

const COMPOSE = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']
const MAX = 16

/**
 * Vorschläge für Startprofile. Monorepos startet man im Projektordner (`dev` mit turbo, concurrently …): gibt es dort
 * eine Start-Aufgabe, ist sie der Hauptvorschlag (`main`). Teile davon (`dev:frontend`, einzelne Ordner) kommen danach.
 * Was es schon als Profil gibt, fehlt.
 */
export function suggestRuns(root: string, tools: BuildTool[], have: readonly RunProfile[]): RunSuggestion[] {
  const out: RunSuggestion[] = []
  const known = (command: string, dir: string): boolean =>
    [...have, ...out].some((r) => r.command === command && r.dir === dir)
  const add = (name: string, command: string, folder: string, main = false): void => {
    // Immer mit `/`: Profile wandern über den Sync auf andere Systeme.
    const dir = toPosix(folder)
    if (known(command, dir) || out.length >= MAX) return
    const taken = [...have, ...out].some((r) => r.name === name)
    out.push({
      name: taken ? `${name} (${command})`.slice(0, 60) : name,
      command,
      dir,
      env: '',
      url: '',
      main,
    })
  }
  const start = (tool: BuildTool): BuildTool['tasks'][number] | undefined => {
    const needs = NEEDS[tool.kind]
    if (needs && !existsSync(join(root, tool.dir, needs))) return undefined
    return START[tool.kind]?.map((n) => tool.tasks.find((t) => t.name === n)).find(Boolean)
  }

  const own = tools
    .filter((t) => !t.dir)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
    .flatMap((tool) => {
      const task = start(tool)
      return task ? [{ tool, task }] : []
    })
  own.forEach(({ task }, i) => add(task.name, task.command, '', i === 0))
  // `dev:frontend`, `start:api` …: Teile desselben Starts.
  for (const tool of tools.filter((t) => !t.dir && t.kind === 'npm'))
    for (const t of tool.tasks) {
      const m = /^(dev|start|serve):(.+)$/.exec(t.name)
      if (m) add(m[2], t.command, '')
    }
  for (const tool of tools.filter((t) => t.dir)) {
    const task = start(tool)
    if (task) add(baseName(tool.dir), task.command, tool.dir)
  }
  if (COMPOSE.some((f) => existsSync(join(root, f)))) add('Docker', 'docker compose up', '')
  return out
}
