import type { SessionFile } from '../claude/sessionFiles'
import type { SyncKeys } from './crypto'
import type { SharedSession } from './doc'

// Claude-Sessions in Blöcken: Transcripts wachsen nur am Ende, deshalb ändert sich meist allein der letzte Block.

export const BLOCK_BYTES = 2 * 1024 * 1024

export function split(data: Buffer, size = BLOCK_BYTES): Buffer[] {
  const out: Buffer[] = []
  for (let at = 0; at < data.length; at += size) out.push(data.subarray(at, at + size))
  return out
}

/** Nebendateien hintereinander: Länge des Verzeichnisses (4 Bytes), Verzeichnis als JSON, Inhalte. */
export function packFiles(files: readonly SessionFile[]): Buffer {
  if (!files.length) return Buffer.alloc(0)
  const index = Buffer.from(JSON.stringify(files.map((f) => [f.rel, f.data.length])))
  const head = Buffer.alloc(4)
  head.writeUInt32BE(index.length)
  return Buffer.concat([head, index, ...files.map((f) => f.data)])
}

/** Wirft, wenn das Verzeichnis nicht zum Inhalt passt; die Pfade prüft erst `importSession`. */
export function unpackFiles(data: Buffer): SessionFile[] {
  if (!data.length) return []
  let at = 4 + data.readUInt32BE(0)
  const index = JSON.parse(data.subarray(4, at).toString('utf8')) as unknown
  if (!Array.isArray(index)) throw new Error('index')
  return index.map((x: unknown): SessionFile => {
    const [rel, size] = Array.isArray(x) ? (x as unknown[]) : []
    if (typeof rel !== 'string' || !Number.isInteger(size) || (size as number) < 0) throw new Error('index')
    const end = at + (size as number)
    if (end > data.length) throw new Error('index')
    const file = { rel, data: data.subarray(at, end) }
    at = end
    return file
  })
}

/** Zerlegt eine Session; `blocks` enthält jeden Block unter seiner Kennung. */
export function toBlocks(
  files: readonly SessionFile[],
  keys: SyncKeys,
): { session: SharedSession; blocks: Map<string, Buffer> } | null {
  const main = files.find((f) => f.rel === 'main')
  if (!main?.data.length) return null
  const blocks = new Map<string, Buffer>()
  const ids = (data: Buffer): string[] =>
    split(data).map((b) => {
      const id = keys.blobId(b)
      blocks.set(id, b)
      return id
    })
  return {
    session: {
      size: main.data.length,
      main: ids(main.data),
      side: ids(packFiles(files.filter((f) => f !== main))),
    },
    blocks,
  }
}

/** Setzt eine Session zusammen; `block` holt einen Block (von hier oder aus dem Briefkasten). */
export async function fromBlocks(
  session: SharedSession,
  block: (id: string) => Promise<Buffer>,
): Promise<SessionFile[]> {
  const read = async (ids: readonly string[]): Promise<Buffer> => {
    const parts: Buffer[] = []
    for (const id of ids) parts.push(await block(id))
    return Buffer.concat(parts)
  }
  const main = await read(session.main)
  if (main.length !== session.size) throw new Error('size')
  return [{ rel: 'main', data: main }, ...unpackFiles(await read(session.side))]
}
