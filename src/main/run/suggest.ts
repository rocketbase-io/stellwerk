import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { BuildTool } from '@shared/types'
import type { RunProfile } from '@shared/run'

/** Aufgaben, die ein Programm starten statt es nur zu bauen – je Werkzeug die beste zuerst. */
const START: Record<string, string[]> = {
  npm: ['dev', 'start', 'serve', 'develop', 'start:dev'],
  maven: ['spring-boot:run', 'quarkus:dev'],
  gradle: ['bootRun', 'run'],
  make: ['dev', 'start', 'serve', 'run', 'up'],
  just: ['dev', 'start', 'serve', 'run', 'up'],
  composer: ['dev', 'serve', 'start'],
  cargo: ['run'],
  go: ['run'],
}

/** Bei Cargo und Go steht „run“ immer in der Liste; nur anbieten, wenn es ein Programm gibt. */
const NEEDS: Record<string, string> = { cargo: 'src/main.rs', go: 'main.go' }

const COMPOSE = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']

/** Vorschläge für Startprofile aus den erkannten Werkzeugen; was es schon gibt, fehlt. */
export function suggestRuns(
  root: string,
  project: string,
  tools: BuildTool[],
  have: readonly RunProfile[],
): Omit<RunProfile, 'id'>[] {
  const out: Omit<RunProfile, 'id'>[] = []
  const add = (name: string, command: string, dir: string): void => {
    if (have.some((r) => r.command === command && r.dir === dir)) return
    const taken = (n: string): boolean => [...have, ...out].some((r) => r.name === n)
    out.push({
      name: taken(name) ? `${name} (${command})`.slice(0, 60) : name,
      command,
      dir,
      env: '',
      url: '',
    })
  }
  for (const tool of tools) {
    const needs = NEEDS[tool.kind]
    if (needs && !existsSync(join(root, tool.dir, needs))) continue
    const task = START[tool.kind]?.map((n) => tool.tasks.find((t) => t.name === n)).find(Boolean)
    if (task) add(tool.dir ? basename(tool.dir) : project, task.command, tool.dir)
  }
  if (COMPOSE.some((f) => existsSync(join(root, f)))) add('Docker', 'docker compose up', '')
  return out.slice(0, 12)
}
