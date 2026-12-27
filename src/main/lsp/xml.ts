// XML über Eclipse LemMinX (EPL) mit der Maven-Erweiterung lemminx-maven: in pom.xml Vervollständigung für
// Abhängigkeiten, Versionen, Plugins und Properties, Sprung zum Parent-POM, Prüfung gegen das Schema. Beide als Jars
// aus dem Eclipse-Repository (feste Versionen, SHA-256), Start mit dem JDK, das auch jdtls nutzt.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { download, unzip } from './download'

const REPO = 'https://repo.eclipse.org/content/repositories/lemminx-releases/org/eclipse/lemminx'
export const LEMMINX_VERSION = '0.40.1'
export const LEMMINX_MAVEN_VERSION = '0.13.0'
const VERSION = `${LEMMINX_VERSION}+maven-${LEMMINX_MAVEN_VERSION}`

const FILES = {
  server: {
    url: `${REPO}/org.eclipse.lemminx/${LEMMINX_VERSION}/org.eclipse.lemminx-${LEMMINX_VERSION}-uber.jar`,
    sha256: 'be6a796299089553043c3c17d496da399b82f4a3abda5503c711156ff6597efe',
  },
  maven: {
    url: `${REPO}/lemminx-maven/${LEMMINX_MAVEN_VERSION}/lemminx-maven-${LEMMINX_MAVEN_VERSION}-zip-with-dependencies.zip`,
    sha256: '035dca54a20e11fd47d7a73e9d52d478a7eb4e195e43c887ec5bf3d2a9837eaf',
  },
}

/** Ordner der installierten Version, sonst null. */
export function installedXml(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    const dir = join(base, v)
    return v === VERSION && existsSync(join(dir, 'lemminx.jar')) ? dir : null
  } catch {
    return null
  }
}

/** Java-Argumente: LemMinX plus Erweiterungen auf dem Classpath (die findet er über den ServiceLoader). */
export const xmlArgs = (dir: string, platform: string = process.platform): string[] => {
  // Trenner des Classpath und der Pfade wie das System, auf dem Java läuft (`;` und `\\` unter Windows).
  const p = platform === 'win32' ? win32 : posix
  return [
    '-Xmx768m',
    '-XX:+UseG1GC',
    '-XX:+UseStringDeduplication',
    '-cp',
    [p.join(dir, 'lemminx.jar'), p.join(dir, 'maven', '*')].join(p.delimiter),
    'org.eclipse.lemminx.XMLServerLauncher',
  ]
}

export async function installXml(base: string, onProgress: (pct: number) => void): Promise<string> {
  await mkdir(base, { recursive: true })
  const tmp = join(base, `${VERSION}.tmp`)
  const dir = join(base, VERSION)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(join(tmp, 'maven'), { recursive: true })
  // Server ~9 MB, Maven-Erweiterung ~11 MB: Fortschritt je zur Hälfte.
  await download(FILES.server.url, join(tmp, 'lemminx.jar'), FILES.server.sha256, (p) => onProgress(p / 2))
  const zip = join(tmp, 'maven.zip')
  await download(FILES.maven.url, zip, FILES.maven.sha256, (p) => onProgress(50 + p / 2))
  await unzip(zip, join(tmp, 'maven'))
  await rm(zip, { force: true })
  // Das Zip bringt LemMinX selbst noch einmal mit (ältere Version) – der Server kommt aus dem Uber-Jar.
  for (const f of await readdir(join(tmp, 'maven')))
    if (/^org\.eclipse\.lemminx-[\d.]+\.jar$/.test(f)) await rm(join(tmp, 'maven', f))
  await rm(dir, { recursive: true, force: true })
  await rename(tmp, dir)
  for (const old of await readdir(base))
    if (old !== VERSION && old !== 'current') await rm(join(base, old), { recursive: true, force: true })
  await writeFile(join(base, 'current'), VERSION)
  return dir
}
