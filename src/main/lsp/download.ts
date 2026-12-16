// Gemeinsame Download-Helfer der großen Server (Kotlin, Spring Boot, LemMinX): streamen, Prüfsumme nebenher,
// Fortschritt in Prozent, entpacken mit ditto (behält Rechte und Symlinks).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'

export async function get(url: string): Promise<Response> {
  const r = await fetch(url, { headers: { 'User-Agent': 'stellwerk' } })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r
}

/** Lädt `url` nach `file`; stimmt die SHA-256 nicht mit `expected` (falls gegeben), wird die Datei gelöscht. */
export async function download(
  url: string,
  file: string,
  expected: string | null,
  onProgress: (pct: number) => void,
): Promise<void> {
  const res = await get(url)
  const total = Number(res.headers.get('content-length')) || 0
  const hash = createHash('sha256')
  const out = createWriteStream(file)
  let got = 0
  let last = -1
  const reader = res.body!.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      got += value.length
      const pct = total ? Math.round((got / total) * 100) : 0
      if (pct !== last) onProgress((last = pct))
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()))
  }
  if (expected && hash.digest('hex') !== expected.toLowerCase()) {
    await rm(file, { force: true })
    throw new Error(`${url}: Prüfsumme stimmt nicht`)
  }
}

/** Zip entpacken (macOS: ditto; sonst unzip). */
export const unzip = (file: string, cwd: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const [cmd, args] =
      process.platform === 'darwin'
        ? ['/usr/bin/ditto', ['-x', '-k', file, cwd]]
        : ['unzip', ['-q', '-o', file, '-d', cwd]]
    execFile(cmd, args, { timeout: 10 * 60_000 }, (e) => (e ? reject(e) : resolve()))
  })
