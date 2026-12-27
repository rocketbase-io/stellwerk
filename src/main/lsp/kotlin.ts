// Kotlin Language Server von JetBrains (kotlin-lsp, Apache-2.0): eigenständiges Archiv mit eigenem JDK (JBR).
// Einmalig ~365 MB laden, SHA-256 prüfen, entpacken nach `userData/lsp/kotlin/<version>`.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import * as tar from 'tar'
import { download, get, unzip } from './download'

const RELEASES = 'https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest'
const CDN = 'https://download.jetbrains.com/language-server/kotlin-server'

/** Version aus dem Release-Tag (`kotlin-lsp/v271.3588.0` → `271.3588.0`). */
export function versionFromTag(tag: string): string | null {
  const m = /v?(\d+(?:\.\d+)+)$/.exec(tag)
  return m ? m[1] : null
}

/** Name des Archivs je Plattform (macOS liefert JetBrains als Zip mit Endung .sit, Windows als `.win.zip`). */
export function kotlinArchive(version: string, platform: string, arch: string): string | null {
  const a = arch === 'arm64' ? '-aarch64' : ''
  if (platform === 'darwin') return `kotlin-server-${version}${a}.sit`
  if (platform === 'linux') return `kotlin-server-${version}${a}.tar.gz`
  if (platform === 'win32') return `kotlin-server-${version}${a}.win.zip`
  return null
}

/**
 * Starter im entpackten Archiv (`dir` = Ordner der Version). Das Windows-Archiv hat keinen Ordner
 * `kotlin-server-<version>` obenauf, sein Starter ist `bin\\intellij-server.exe` (`kotlin-lsp.cmd` daneben ruft nur
 * ihn auf und gilt als veraltet).
 */
export function kotlinStarter(dir: string, version: string, platform: string = process.platform): string {
  if (platform === 'win32') return win32.join(dir, 'bin', 'intellij-server.exe')
  return join(dir, `kotlin-server-${version}`, 'bin', 'intellij-server')
}

/** Startskript des installierten Servers, sonst null. */
export function installedKotlin(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    const bin = kotlinStarter(join(base, v), v)
    return v && existsSync(bin) ? bin : null
  } catch {
    return null
  }
}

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
  await download(url, archive, expected || null, onProgress)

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
  return kotlinStarter(dir, version)
}
