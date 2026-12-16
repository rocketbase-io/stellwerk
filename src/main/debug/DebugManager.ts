// Debugger (Debug Adapter Protocol): Main verbindet sich nur mit dem Debug-Server, den der Sprachserver geöffnet hat
// (Java: java-debug in jdtls, nur 127.0.0.1), und reicht die Nachrichten durch – das Protokoll spricht der Renderer
// (`editor/debug/`). DAP hat denselben `Content-Length`-Rahmen wie LSP.
import { connect, type Socket } from 'node:net'
import { encodeMessage, MessageReader } from '../lsp/rpc'

interface Deps {
  message(id: string, msg: unknown): void
  closed(id: string): void
}

export class DebugManager {
  private sockets = new Map<string, Socket>()

  constructor(private readonly deps: Deps) {}

  /** Mit dem Debug-Server auf `port` verbinden; `id` = Sitzung im Renderer. */
  connect(id: string, port: number): Promise<boolean> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return Promise.resolve(false)
    this.close(id)
    return new Promise((resolve) => {
      const sock = connect({ host: '127.0.0.1', port })
      const reader = new MessageReader((msg) => this.deps.message(id, msg))
      sock.once('connect', () => {
        this.sockets.set(id, sock)
        resolve(true)
      })
      sock.on('data', (b: Buffer) => reader.push(b))
      sock.on('error', () => resolve(false))
      sock.on('close', () => {
        if (this.sockets.get(id) !== sock) return
        this.sockets.delete(id)
        this.deps.closed(id)
      })
    })
  }

  send(id: string, msg: unknown): void {
    const s = this.sockets.get(id)
    if (s && !s.destroyed) s.write(encodeMessage(msg))
  }

  close(id: string): void {
    const s = this.sockets.get(id)
    if (!s) return
    this.sockets.delete(id)
    s.destroy()
  }

  closeAll(): void {
    for (const id of [...this.sockets.keys()]) this.close(id)
  }
}
