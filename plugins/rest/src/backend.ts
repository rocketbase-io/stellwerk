import type { Block, Pair } from '../shared/bru'
import { printSafely } from '../shared/bru'
import type { CollectionInfo, Env, Opened, Saved, Settings } from '../shared/protocol'
import type { Defaults, RestRequest, Vars } from '../shared/request'

/** Umgebung ohne die geheimen Werte selbst. */
export interface StoredEnv {
  name: string
  vars: Pair[]
  secrets: string[]
}

/** Ablage einer Sammlung: in den App-Daten (`local.ts`) oder als Bruno-Ordner im Projekt (`bruno.ts`). */
export interface Backend {
  /** Kennung für geheime und gemerkte Werte. */
  key: string
  /** Ordner, ab dem `@file(…)` gilt. */
  files: string
  load(fresh: boolean): Promise<CollectionInfo>
  open(path: string): Promise<Opened>
  save(path: string, request: RestRequest, hash: string): Promise<Saved>
  create(folder: string, request: RestRequest): Promise<string>
  remove(path: string): Promise<void>
  settings(): Promise<Settings>
  saveSettings(next: Settings): Promise<void>
  /** Was für die Anfrage von Sammlung und Ordnern gilt. */
  defaults(path: string): Promise<Defaults & { vars: Pair[] }>
  /** `process.env.NAME` aus einer `.env`. */
  dotEnv(): Promise<Vars>
  env(name: string): Promise<StoredEnv & { hash: string }>
  /** Die Umgebung und alle, von denen sie erbt, die unterste zuerst. */
  envChain(name: string): Promise<StoredEnv[]>
  /** Legt an oder überschreibt und liefert den Namen, unter dem sie liegt. */
  saveEnv(env: Env): Promise<string>
}

/** Fehler mit einem Schlüssel aus den Sprachdateien. */
export class UserError extends Error {
  constructor(
    readonly text: string,
    readonly vars: Record<string, string> = {},
  ) {
    super(text)
  }
}

/** Text für die Platte; wirft, wenn er sich nicht unverändert wieder lesen ließe. */
export function printBlocks(blocks: readonly Block[]): string {
  const text = printSafely(blocks)
  if (text === null) throw new UserError('error.value')
  return text
}

export const isSecretName = (n: string): boolean => /^[\w.-]+$/.test(n)
