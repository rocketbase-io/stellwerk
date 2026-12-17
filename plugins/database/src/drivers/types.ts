import type {
  Cell,
  CompletionSchema,
  DbObject,
  ObjectKind,
  QueryResult,
  SchemaGraph,
  SchemasResponse,
  TableRef,
  TableStructure,
} from '../../shared/protocol'

/** Eine offene Verbindung. Abfragen einer Verbindung laufen nacheinander. */
export interface Session {
  schemas(): Promise<SchemasResponse>
  objects(schema: string): Promise<DbObject[]>
  structure(ref: TableRef, kind: ObjectKind): Promise<TableStructure>
  completion(): Promise<CompletionSchema>
  /** Tabellen, Views, Spalten und Fremdschlüssel eines Schemas (Diagramm). */
  graph(schema: string): Promise<SchemaGraph>
  /** Höchstens `maxRows` Zeilen; `more` sagt, ob es weitere gäbe. */
  query(sql: string, maxRows: number): Promise<QueryResult>
  /** Parametrisierte Anweisung (Bearbeiten im Grid); Ergebnis = betroffene Zeilen. */
  exec(sql: string, params: Cell[]): Promise<number>
  /** Schema für folgende Abfragen (Konsole); null = Vorgabe der Verbindung. */
  useSchema(schema: string | null): Promise<void>
  /** Bricht die laufende Abfrage ab, falls die Datenbank das kann. */
  cancel(): Promise<void>
  close(): Promise<void>
}

export interface ConnectOptions {
  host: string
  port: number
  database: string
  user: string
  password: string
  /** SQLite: absoluter Pfad. */
  file: string
  readOnly: boolean
}

/** Binärdaten als `\x…`, gekürzt – zum Ansehen, nicht zum Zurückschreiben. */
export function hex(bytes: Uint8Array, max = 256): string {
  const head = Buffer.from(bytes.subarray(0, max)).toString('hex')
  return `\\x${head}${bytes.length > max ? `… (${bytes.length} B)` : ''}`
}
