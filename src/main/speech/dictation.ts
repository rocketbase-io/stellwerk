// Diktat über den nativen Helfer `stellwerk-speech` (Apples Spracherkennung). Immer nur eine Aufnahme zugleich.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { DictationEvent } from '@shared/types'

export function helperPath(isPackaged: boolean, appPath: string, resourcesPath: string): string {
  return isPackaged ? join(resourcesPath, 'stellwerk-speech') : join(appPath, 'out/native/stellwerk-speech')
}

export class Dictation {
  private proc: ChildProcessWithoutNullStreams | null = null
  private tabId: string | null = null

  constructor(
    private readonly bin: string,
    private readonly emit: (e: DictationEvent) => void,
  ) {}

  get available(): boolean {
    return process.platform === 'darwin' && existsSync(this.bin)
  }

  start(tabId: string, locale: string): void {
    this.cancel()
    if (!this.available) {
      this.emit({ tabId, type: 'error', code: 'missing', text: '' })
      return
    }
    const proc = spawn(this.bin, ['--locale', locale], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.tabId = tabId
    let done = false
    const send = (e: Omit<DictationEvent, 'tabId'>): void => {
      if (this.proc !== proc) return
      if (e.type === 'final' || e.type === 'error') done = true
      this.emit({ ...e, tabId })
    }
    createInterface({ input: proc.stdout }).on('line', (line) => {
      try {
        const m = JSON.parse(line) as { type: string; text?: string; code?: string; message?: string }
        if (m.type === 'ready') send({ type: 'ready', text: '' })
        else if (m.type === 'partial') send({ type: 'partial', text: m.text ?? '' })
        else if (m.type === 'final') send({ type: 'final', text: m.text ?? '' })
        else if (m.type === 'error') send({ type: 'error', code: m.code ?? 'error', text: m.message ?? '' })
      } catch {
        // keine JSON-Zeile – ignorieren
      }
    })
    proc.on('error', (err) => send({ type: 'error', code: 'spawn', text: err.message }))
    proc.on('exit', (code, signal) => {
      // Ohne Nutzungsbeschreibung beendet macOS den Prozess hart (SIGABRT/SIGKILL) – meist im Dev-Modus.
      if (!done) send({ type: 'error', code: signal ? 'killed' : 'exit', text: signal ?? String(code) })
      if (this.proc === proc) {
        this.proc = null
        this.tabId = null
      }
    })
  }

  /** Aufnahme beenden; das Ergebnis kommt als `final`. */
  stop(): void {
    this.proc?.stdin.write('stop\n')
  }

  /** Abbrechen ohne Ergebnis. */
  cancel(): void {
    const p = this.proc
    if (!p) return
    this.proc = null
    if (this.tabId) this.emit({ tabId: this.tabId, type: 'cancelled', text: '' })
    this.tabId = null
    p.stdin.end()
    setTimeout(() => p.kill(), 500)
  }
}
