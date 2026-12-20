// Nachrichten zwischen Main und Plugin-Prozess. Beide Seiten rufen einander mit `call`/`result` auf.

export interface HostInit {
  id: string
  /** Absoluter Pfad zum Code des Plugins. */
  main: string
  lang: string
  dataDir: string
  texts: Record<string, string>
}

export type HostMessage =
  | { t: 'init'; init: HostInit }
  | { t: 'ready' }
  | { t: 'fatal'; error: string }
  | { t: 'log'; text: string }
  | { t: 'ping'; id: number }
  | { t: 'pong'; id: number }
  | { t: 'call'; id: number; method: string; args: unknown[] }
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: string }
  /** Ohne Antwort. */
  | { t: 'event'; name: string; args: unknown[] }

export const errorMessage = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).slice(0, 1000) || 'unknown error'
