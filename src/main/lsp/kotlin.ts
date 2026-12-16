// Kotlin Language Server von JetBrains (kotlin-lsp, Apache-2.0): eigenständiges Archiv mit eigenem JDK (JBR).
// Einmalig ~365 MB laden, SHA-256 prüfen, entpacken nach `userData/lsp/kotlin/<version>`.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as tar from 'tar'

const RELEASES = 'https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest'
const CDN = 'https://download.jetbrains.com/language-server/kotlin-server'

/** Version aus dem Release-Tag (`kotlin-lsp/v271.3588.0` → `271.3588.0`). */
export function versionFromTag(tag: string): string | null {
  const m = /v?(\d+(?:\.\d+)+)$/.exec(tag)
  return m ? m[1] : null
}

/** Name des Archivs je Plattform (macOS liefert JetBrains als Zip mit Endung .sit). */
export function kotlinArchive(version: string, platform: string, arch: string): string | null {
  const a = arch === 'arm64' ? '-aarch64' : ''
  if (platform === 'darwin') return `kotlin-server-${version}${a}.sit`
  if (platform === 'linux') return `kotlin-server-${version}${a}.tar.gz`
  return null
}

/** Startskript des installierten Servers, sonst null. */
export function installedKotlin(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    const bin = join(base, v, `kotlin-server-${v}`, 'bin', 'intellij-server')
    return v && existsSync(bin) ? bin : null
  } catch {
    return null
  }
}

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { headers: { 'User-Agent': 'stellwerk' } })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r
}

const unzip = (file: string, cwd: string): Promise<void> =>
  new Promise((resolve, reject) =>
    // ditto behält Rechte und Symlinks (das JDK im Archiv braucht beides).
    execFile('/usr/bin/ditto', ['-x', '-k', file, cwd], { timeout: 10 * 60_000 }, (e) =>
      e ? reject(e) : resolve(),
    ),
  )

export async function installKotlin(base: string, onProgress: (pct: number) => void): Promise<string> {
  const release = (await (await get(RELEASES)).json()) as { tag_name?: string }
  const version = versionFromTag(release.tag_name ?? '')
  if (!version) throw new Error('kotlin-lsp: keine Version gefunden')
  const name = kotlinArchive(version, process.platform, process.arch)
  if (!name) throw new Error(`kotlin-lsp: ${process.platform} wird nicht unterstützt`)
  const url = `${CDN}/${version}/${name}`
  const expected = (await (await get(`${url}.sha256`)).text()).trim().split(/\s+/)[0].toLowerCase()

  await mkdir(base, { recursive: true })
  const archive = join(base, name)
  // Streamen statt puffern (~365 MB); Prüfsumme nebenher.
  const res = await get(url)
  const total = Number(res.headers.get('content-length')) || 0
  const hash = createHash('sha256')
  const out = createWriteStream(archive)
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
  if (expected && hash.digest('hex') !== expected) {
    await rm(archive, { force: true })
    throw new Error('kotlin-lsp: Prüfsumme stimmt nicht')
  }

  const tmp = join(base, `${version}.tmp`)
  const dir = join(base, version)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  try {
    if (name.endsWith('.tar.gz')) await tar.x({ file: archive, cwd: tmp })
    else await unzip(archive, tmp)
  } finally {
    await rm(archive, { force: true })
  }
  await rm(dir, { recursive: true, force: true })
  await rename(tmp, dir)
  // Ältere Versionen aufräumen (je ~1 GB).
  for (const old of await readdir(base))
    if (old !== version && old !== 'current' && /^\d/.test(old))
      await rm(join(base, old), { recursive: true, force: true })
  await writeFile(join(base, 'current'), version)
  return join(dir, `kotlin-server-${version}`, 'bin', 'intellij-server')
}
