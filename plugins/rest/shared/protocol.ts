import type { AssertResult } from './assert'
import type { Pair } from './bru'
import type { AuthMode, RestRequest } from './request'

export interface TreeItem {
  /** Kennung: Pfad in der Bruno-Sammlung, sonst `spec:get /items` (aus der Beschreibung) oder `own:…`. */
  path: string
  folder: string
  name: string
  /** null = nicht lesbar oder keine HTTP-Anfrage. */
  method: string | null
  seq: number
  /** Weicht von der Beschreibung ab und lässt sich zurücksetzen. */
  changed: boolean
  /** Lässt sich löschen; Anfragen aus der Beschreibung kämen wieder. */
  removable: boolean
}
export interface Collection {
  /** `local:…` (in den App-Daten) oder Ordner einer Bruno-Sammlung relativ zum Projekt; '' = das Projekt selbst. */
  id: string
  name: string
}
export const isLocal = (id: string): boolean => id.startsWith('local:')

export interface AuthChoice {
  auth: AuthMode
  authFields: Record<string, string>
}
/** Was für alle Anfragen einer Sammlung gilt. */
export interface Settings extends AuthChoice {
  name: string
  /** OpenAPI-Beschreibung, aus der die Anfragen kommen (Datei im Projekt oder Adresse). */
  source: string | null
  headers: Pair[]
  otherAuth: string
  /** Anmeldungen, die die Beschreibung nennt – als Vorbelegung beim Wechsel der Art. */
  known: AuthChoice[]
  hash: string
}
export interface CollectionInfo extends Collection {
  folders: string[]
  items: TreeItem[]
  envs: string[]
  /** Hinweis zur Beschreibung, wenn sie gerade nicht lesbar ist. */
  note: string | null
}
export interface Env {
  name: string
  /** Stand beim Lesen; null = neu, dann darf es den Namen noch nicht geben. */
  hash: string | null
  vars: Pair[]
  /** Geheime Werte liegen im Schlüsselbund, gespeichert ist hier nur der Name. `value` null = unverändert lassen. */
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
  /** Variablen ohne Wert, deretwegen Anmeldung oder gemeinsame Header fehlten. */
  skipped: string[]
  /** Aus der Antwort gemerkte Variablen. */
  vars: Record<string, string>
}
/** `conflict`: die Datei ist inzwischen anders; `hash` = ihr jetziger Stand. */
export type Saved = { ok: true; hash: string } | { ok: false; hash: string }
export type Outcome = { ok: true; sent: Sent } | { ok: false; error: string }

export type Request =
  | { type: 'init' }
  /** `fresh`: eine Beschreibung aus dem Netz neu holen. */
  | { type: 'load'; coll: string; fresh?: boolean }
  | { type: 'newCollection'; name: string }
  | { type: 'open'; coll: string; path: string }
  | { type: 'save'; coll: string; path: string; request: RestRequest; hash: string }
  | { type: 'create'; coll: string; folder: string; request: RestRequest }
  | { type: 'remove'; coll: string; path: string }
  | { type: 'settings'; coll: string }
  | { type: 'saveSettings'; coll: string; settings: Settings }
  | { type: 'removeCollection'; coll: string }
  | { type: 'env'; coll: string; name: string }
  | { type: 'saveEnv'; coll: string; env: Env }
  | { type: 'send'; coll: string; path: string; request: RestRequest; env: string | null }
  | { type: 'cancel' }
  | { type: 'curl'; coll: string; path: string; request: RestRequest; env: string | null }
  | { type: 'run'; coll: string; folder: string; env: string | null }
  | { type: 'specs' }
  | { type: 'browse'; dir: string }
  | { type: 'import'; source: string }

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
  count: number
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
