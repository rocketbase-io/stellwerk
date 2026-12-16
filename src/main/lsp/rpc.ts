// JSON-RPC über stdio mit `Content-Length`-Kopf (Language Server Protocol). Rein, ohne Electron – testbar.

/** Zerlegt den Byte-Strom eines Servers in Nachrichten. */
export class MessageReader {
  private buf: Buffer = Buffer.alloc(0)

  constructor(private readonly onMessage: (msg: unknown) => void) {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n')
      if (end < 0) return
      const head = this.buf.subarray(0, end).toString('ascii')
      const m = /content-length:\s*(\d+)/i.exec(head)
      if (!m) {
        // Kaputter Kopf: bis hinter die Leerzeile verwerfen und weiterlesen.
        this.buf = this.buf.subarray(end + 4)
        continue
      }
      const len = Number(m[1])
      if (this.buf.length < end + 4 + len) return
      const body = this.buf.subarray(end + 4, end + 4 + len).toString('utf8')
      this.buf = this.buf.subarray(end + 4 + len)
      try {
        this.onMessage(JSON.parse(body))
      } catch {
        // keine gültige Nachricht – überspringen
      }
    }
  }
}

export function encodeMessage(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}
