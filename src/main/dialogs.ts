import type { AskOptions, DialogRequest, FolderOptions, HostPickOptions } from '@shared/dialogs'
import { normalizeHost, type HostRef } from '@shared/host'
import type { MenuItem } from '@shared/menu'

/** Meldet sich der Renderer nicht (lädt noch, hängt), übernimmt nach dieser Zeit der Dialog des Systems. */
const ACK_MS = 1500

export interface DialogDeps {
  /** Schickt die Anfrage ans Fenster und holt es nach vorn; false = es gibt keins. */
  open(r: DialogRequest): boolean
  /** Der Renderer soll diesen Dialog wieder schließen. */
  close(id: number): void
  nativeAsk(o: AskOptions): Promise<string>
  nativeFolder(o: FolderOptions): Promise<string | null>
  nativeMenu(items: MenuItem[]): Promise<string | null>
}

interface Pending {
  type: DialogRequest['type']
  timer: NodeJS.Timeout
  resolve(value: unknown): void
  /** Antwort, wenn das Fenster verschwindet. */
  cancelled: string | null
  /** Bei einer Ordnerauswahl: der Host, dessen Ordner sie zeigt. */
  host: HostRef | null
}

/**
 * Rückfragen und Ordnerauswahl im Fenster der App statt als Systemdialog. Ohne Fenster oder wenn der Renderer nicht
 * antwortet, kommt der Systemdialog – eine Rückfrage geht nie verloren.
 */
export class Dialogs {
  private seq = 0
  private pending = new Map<number, Pending>()

  constructor(private deps: DialogDeps) {}

  async ask(options: AskOptions): Promise<string> {
    const id = ++this.seq
    const r = await this.run({ id, type: 'ask', options }, options.cancel, () => this.deps.nativeAsk(options))
    return options.buttons.some((b) => b.id === r) ? (r as string) : options.cancel
  }

  async folder(options: FolderOptions): Promise<string | null> {
    const id = ++this.seq
    const r = await this.run({ id, type: 'folder', options }, null, () => this.deps.nativeFolder(options))
    return typeof r === 'string' && r ? r : null
  }

  /** Host für ein entferntes Projekt wählen; ohne Fenster gibt es keine Auswahl. */
  async host(options: HostPickOptions): Promise<HostRef | null> {
    const id = ++this.seq
    const r = await this.run({ id, type: 'host', options }, null, () => Promise.resolve(null))
    return normalizeHost(r)
  }

  /** Kontextmenü an der Maus; liefert die id des gewählten Eintrags. */
  async menu(items: MenuItem[]): Promise<string | null> {
    const id = ++this.seq
    const r = await this.run({ id, type: 'menu', items }, null, () => this.deps.nativeMenu(items))
    return typeof r === 'string' && r ? r : null
  }

  private run(
    r: DialogRequest,
    cancelled: string | null,
    native: () => Promise<string | null>,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const fallback = (): void => {
        this.pending.delete(r.id)
        native().then(resolve, reject)
      }
      if (!this.deps.open(r)) return fallback()
      const timer = setTimeout(() => {
        this.deps.close(r.id)
        fallback()
      }, ACK_MS)
      const host = r.type === 'folder' ? (r.options.host ?? null) : null
      this.pending.set(r.id, { type: r.type, timer, resolve, cancelled, host })
    })
  }

  /** Der Renderer zeigt den Dialog. */
  shown(id: number): void {
    const p = this.pending.get(id)
    if (p) clearTimeout(p.timer)
  }

  done(id: number, value: unknown): void {
    const p = this.pending.get(id)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(id)
    p.resolve(value)
  }

  /** Läuft gerade diese Ordnerauswahl? Nur dann darf der Renderer Ordner auflisten. */
  isPicking(id: number): boolean {
    return this.pending.get(id)?.type === 'folder'
  }

  /** Läuft gerade diese Auswahl eines Hosts? Nur dann fragt der Renderer nach Containern auf einem Server. */
  isPickingHost(id: number): boolean {
    return this.pending.get(id)?.type === 'host'
  }

  /** Host der laufenden Ordnerauswahl; null = dieser Rechner. */
  pickingHost(id: number): HostRef | null {
    return this.pending.get(id)?.host ?? null
  }

  /** Fenster zu, neu geladen oder abgestürzt: offene Fragen gelten als abgebrochen. */
  abort(): void {
    for (const [id, p] of [...this.pending]) this.done(id, p.cancelled)
  }
}
