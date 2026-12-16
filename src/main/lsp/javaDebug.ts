// Microsoft java-debug (EPL) als Erweiterung für jdtls: öffnet auf Anfrage einen Debug-Server (DAP), startet die JVM,
// löst Hauptklassen und Classpath auf. Kommt aus der VS-Code-Erweiterung vscode-java-debug (Open VSX, feste Version,
// SHA-256); wir brauchen nur das Jar.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { download, unzip } from './download'

const VERSION = '0.60.0'
const SHA256 = 'f09ebe358a7b08b3c17b21b8d8207b0649acad120eb6f1604dc4f15379f59d66'
const URL = `https://open-vsx.org/api/vscjava/vscode-java-debug/${VERSION}/file/vscjava.vscode-java-debug-${VERSION}.vsix`

/** Jar der installierten Version, sonst null. */
export function installedJavaDebug(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    if (v !== VERSION) return null
    const dir = join(base, v)
    if (!existsSync(dir)) return null
    const found = readdirSync(dir).find((f) => /^com\.microsoft\.java\.debug\.plugin-.*\.jar$/.test(f))
    return found ? join(dir, found) : null
  } catch {
    return null
  }
}

export async function installJavaDebug(base: string, onProgress: (pct: number) => void): Promise<string> {
  await mkdir(base, { recursive: true })
  const vsix = join(base, `java-debug-${VERSION}.vsix`)
  await download(URL, vsix, SHA256, onProgress)
  const tmp = join(base, `${VERSION}.tmp`)
  const dir = join(base, VERSION)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  try {
    await unzip(vsix, tmp)
  } finally {
    await rm(vsix, { force: true })
  }
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  for (const f of await readdir(join(tmp, 'extension', 'server')))
    if (f.endsWith('.jar')) await rename(join(tmp, 'extension', 'server', f), join(dir, f))
  await rm(tmp, { recursive: true, force: true })
  for (const old of await readdir(base))
    if (old !== VERSION && old !== 'current') await rm(join(base, old), { recursive: true, force: true })
  await writeFile(join(base, 'current'), VERSION)
  const jar = installedJavaDebug(base)
  if (!jar) throw new Error('java-debug: Jar fehlt im Paket')
  return jar
}
