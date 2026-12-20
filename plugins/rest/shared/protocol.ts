import type { AssertResult } from './assert'
import type { Pair } from './bru'
import type { RestRequest } from './request'

export interface TreeItem {
  /** Pfad in der Sammlung. */
  path: string
  name: string
  /** null = nicht lesbar oder keine HTTP-Anfrage. */
  method: string | null
  seq: number
}
export interface Collection {
  /** Ordner relativ zum Projekt; '' = das Projekt selbst. */
  id: string
  name: string
}
export interface CollectionInfo extends Collection {
  folders: string[]
  items: TreeItem[]
  envs: string[]
}
export interface Env {
  name: string
  /** Stand der Datei; null = neu, dann darf es den Namen noch nicht geben. */
  hash: string | null
  vars: Pair[]
  /** Geheime Werte liegen im Schlüsselbund, in der Datei steht nur der Name. `value` null = unverändert lassen. */
  secrets: { name: string; isSet: boolean; value: string | null }[]
}
export interface Opened {
  request: RestRequest
  /** Stand der Datei, auf dem Änderungen beruhen. */
  hash: string
}
export interface Sent {
  status: number
  statusText: string
  url: string
  redirects: string[]
  ms: number
  size: number
  headers: [string, string][]
  /** null = kein Text (Bild, Archiv …). */
  text: string | null
  truncated: boolean
  asserts: AssertResult[]
  /** Aus der Antwort gemerkte Variablen. */
  vars: Record<string, string>
}
/** `conflict`: die Datei ist inzwischen anders; `hash` = ihr jetziger Stand. */
export type Saved = { ok: true; hash: string } | { ok: false; hash: string }
export type Outcome = { ok: true; sent: Sent } | { ok: false; error: string }

export type Request =
  | { type: 'init' }
  | { type: 'load'; coll: string }
  | { type: 'newCollection'; name: string }
  | { type: 'open'; coll: string; path: string }
  | { type: 'save'; coll: string; path: string; request: RestRequest; hash: string }
  | { type: 'create'; coll: string; folder: string; request: RestRequest }
  | { type: 'remove'; coll: string; path: string }
  | { type: 'env'; coll: string; name: string }
  | { type: 'saveEnv'; coll: string; env: Env }
  | { type: 'send'; coll: string; path: string; request: RestRequest; env: string | null }
  | { type: 'cancel' }
  | { type: 'curl'; coll: string; path: string; request: RestRequest; env: string | null }
  | { type: 'run'; coll: string; folder: string; env: string | null }
  | { type: 'specs' }
  | { type: 'browse'; dir: string }
  | { type: 'import'; coll: string | null; source: string }

export interface InitResponse {
  texts: Record<string, string>
  collections: Collection[]
}
/** Ein Ordner des Projekts für die Dateiauswahl: Unterordner und mögliche Beschreibungen (YAML, JSON). */
export interface Listing {
  dirs: string[]
  files: string[]
}
export interface ImportResponse {
  coll: string
  created: number
  skipped: number
}
export interface RunStep {
  path: string
  outcome: Outcome
}

export interface Incoming {
  id: number
  req: Request
}
export type Outgoing =
  | { type: 'reply'; id: number; ok: true; data: unknown }
  | { type: 'reply'; id: number; ok: false; error: string }
  | { type: 'step'; step: RunStep }
