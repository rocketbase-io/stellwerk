// Nachrichten zwischen Oberfläche (`ui-src/`) und Plugin-Prozess (`src/main.ts`). Nur Typen – beide Seiten
// importieren sie. Jede Anfrage trägt eine `id`, die Antwort kommt mit derselben `id` zurück.
import type { RowEdit } from './edit'

export type Dialect = 'postgres' | 'mysql' | 'sqlite'

export interface ConnectionConfig {
  id: string
  name: string
  dialect: Dialect
  host: string
  port: number
  database: string
  user: string
  /** SQLite: Pfad zur Datei, relativ zum Projektordner oder absolut. */
  file: string
  /** Sitzung ist nur lesend (in der Datenbank erzwungen). */
  readOnly: boolean
  /** Markiert produktive Datenbanken (roter Rand, Nachfrage bei Änderungen). */
  production: boolean
}

/** Vorschlag aus dem Projekt (Spring, .env, docker-compose, SQLite-Datei). */
export interface DetectedConnection {
  config: Omit<ConnectionConfig, 'id'>
  password: string
  /** Datei, aus der der Vorschlag stammt (relativ zum Projekt). */
  source: string
}

export type ObjectKind = 'table' | 'view' | 'matview' | 'foreign'

export interface DbObject {
  name: string
  kind: ObjectKind
}

export interface ColumnInfo {
  name: string
  type: string
  nullable: boolean
  default: string | null
  primaryKey: boolean
  comment?: string | null
}

export interface IndexInfo {
  name: string
  columns: string[]
  unique: boolean
  primary: boolean
  definition?: string
}

export interface ForeignKeyInfo {
  name: string
  columns: string[]
  refSchema: string | null
  refTable: string
  refColumns: string[]
}

export interface TableStructure {
  columns: ColumnInfo[]
  indexes: IndexInfo[]
  foreignKeys: ForeignKeyInfo[]
  ddl: string
  /** Geschätzte Zeilenzahl, falls die Datenbank sie billig kennt. */
  estimatedRows: number | null
}

/** Ganzes Schema für das Diagramm: Tabellen mit Spalten und alle Fremdschlüssel, in einem Aufruf. */
export interface GraphColumn {
  name: string
  type: string
  nullable: boolean
  primaryKey: boolean
}

export interface GraphTable {
  name: string
  kind: ObjectKind
  columns: GraphColumn[]
  comment?: string | null
}

export interface GraphForeignKey {
  name: string
  /** Tabelle mit dem Fremdschlüssel (im Schema des Graphen). */
  table: string
  columns: string[]
  /** null = dasselbe Schema. */
  refSchema: string | null
  refTable: string
  refColumns: string[]
}

export interface SchemaGraph {
  schema: string
  tables: GraphTable[]
  foreignKeys: GraphForeignKey[]
}

/** Zellen kommen immer als einfache Werte an: Datumswerte als Text, Binärdaten als `\x…`. */
export type Cell = string | number | boolean | null

export interface ResultColumn {
  name: string
  type: string
  numeric: boolean
}

export interface QueryResult {
  columns: ResultColumn[]
  rows: Cell[][]
  /** Betroffene Zeilen bei INSERT/UPDATE/DELETE, sonst Zahl der Zeilen. */
  rowCount: number | null
  /** Es gäbe weitere Zeilen. */
  more: boolean
  command: string
  durationMs: number
}

export interface StatementResult {
  sql: string
  result?: QueryResult
  error?: string
}

export interface TableRef {
  schema: string
  table: string
}

export interface DataRequest extends TableRef {
  offset: number
  limit: number
  where: string
  orderBy: { column: string; desc: boolean } | null
}

/** Schema für die Vervollständigung: Schema → Tabelle → Spalten. */
export type CompletionSchema = Record<string, Record<string, string[]>>

export type Request =
  | { type: 'init' }
  | { type: 'detect' }
  | { type: 'hasPassword'; connId: string }
  | { type: 'save'; config: ConnectionConfig; password: string | null }
  | { type: 'remove'; connId: string }
  | { type: 'test'; config: ConnectionConfig; password: string | null }
  | { type: 'connect'; connId: string }
  | { type: 'disconnect'; connId: string }
  | { type: 'schemas'; connId: string }
  | { type: 'objects'; connId: string; schema: string }
  | { type: 'structure'; connId: string; ref: TableRef; kind: ObjectKind }
  | { type: 'data'; connId: string; req: DataRequest }
  | { type: 'run'; connId: string; statements: string[]; schema: string | null }
  | { type: 'cancel'; connId: string }
  | { type: 'completion'; connId: string }
  | { type: 'graph'; connId: string; schema: string }
  | { type: 'saveFile'; name: string; data: string; encoding: 'utf8' | 'base64' }
  | { type: 'history'; connId: string }
  | { type: 'confirm'; message: string; detail?: string; ok: string }
  | { type: 'previewEdits'; connId: string; ref: TableRef; edits: RowEdit[] }
  | { type: 'applyEdits'; connId: string; ref: TableRef; edits: RowEdit[] }

export interface InitResponse {
  connections: ConnectionConfig[]
  texts: Record<string, string>
  project: { name: string; folder: string } | null
  pageSize: number
  maxRows: number
}

export interface SchemasResponse {
  schemas: string[]
  /** Schema, das die Verbindung ohne Angabe benutzt. */
  current: string | null
}

export interface RunResponse {
  results: StatementResult[]
}

/** Plugin → Oberfläche. */
export type Outgoing =
  | { type: 'reply'; id: number; ok: true; data: unknown }
  | { type: 'reply'; id: number; ok: false; error: string }
  | { type: 'state'; connId: string; state: 'connected' | 'disconnected' }

/** Oberfläche → Plugin. */
export interface Incoming {
  id: number
  req: Request
}
