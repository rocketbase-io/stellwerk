// Spring Boot Tools (spring-projects/spring-tools, EPL): Language Server für application.yml/.properties und
// Spring-Wissen in Java (Beans, Mappings, @Value …). Kommt aus der VS-Code-Erweiterung (Open VSX, feste Version
// mit Prüfsumme): wir brauchen nur den Server (`language-server/`) und die Erweiterungen für jdtls (`jars/`).
// Der Server fragt Typen und Classpath über den Client bei jdtls an – das reicht der Renderer weiter.
import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isBroadRoot, isProtectedDir } from '../files/guard'
import { download, unzip } from './download'

export const SPRING_VERSION = '2.5.0'
const SHA256 = 'afb237375fe2ed73734c49af2378c3b47c718f7694b6e381c5e523c70f38fa5d'
const URL = `https://open-vsx.org/api/VMware/vscode-spring-boot/${SPRING_VERSION}/file/VMware.vscode-spring-boot-${SPRING_VERSION}.vsix`

/** Erweiterungen, die jdtls laden muss (`contributes.javaExtensions` der Erweiterung). */
const JDTLS_BUNDLES = [
  'io.projectreactor.reactor-core.jar',
  'org.reactivestreams.reactive-streams.jar',
  'jdt-ls-commons.jar',
  'jdt-ls-extension.jar',
  'sts-gradle-tooling.jar',
]

/** Ordner der installierten Version, sonst null. */
export function installedSpring(base: string): string | null {
  try {
    const v = readFileSync(join(base, 'current'), 'utf8').trim()
    const dir = join(base, v)
    return v === SPRING_VERSION && existsSync(join(dir, 'language-server')) ? dir : null
  } catch {
    return null
  }
}

/** Ausführbares Jar des Servers (Name enthält die Version, z. B. `…-2.5.0-SNAPSHOT-exec.jar`). */
export function springJar(dir: string): string | null {
  const ls = join(dir, 'language-server')
  const jar = readdirSync(ls).find((f) => /^spring-boot-language-server-.*\.jar$/.test(f))
  return jar ? join(ls, jar) : null
}

/** Jars für `initializationOptions.bundles` von jdtls. */
export const springBundles = (dir: string): string[] => JDTLS_BUNDLES.map((j) => join(dir, 'jars', j))

/** JVM-Argumente wie in der Erweiterung (ohne MCP-Server: keine Web-Anwendung, kein offener Port). */
export function springArgs(jar: string): string[] {
  return [
    '-Xmx1024m',
    '-XX:TieredStopAtLevel=1',
    '-Dsts.lsp.client=vscode',
    '-Dspring.config.location=classpath:/application.properties',
    '-Djdk.util.zip.disableZip64ExtraFieldValidation=true',
    '-Dspring.main.web-application-type=NONE',
    '-jar',
    jar,
  ]
}

/** Nutzt das Projekt Spring Boot? Maven/Gradle-Dateien bis drei Ebenen tief (Monorepos: `apps/backend/pom.xml`). */
export function isSpringProject(root: string, depth = 3): boolean {
  if (isBroadRoot(root) || isProtectedDir(root)) return false
  const build = /^(pom\.xml|build\.gradle(\.kts)?|libs\.versions\.toml)$/
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return false
  }
  for (const e of entries)
    if (e.isFile() && build.test(e.name)) {
      try {
        if (/spring-boot|org\.springframework\.boot/.test(readFileSync(join(root, e.name), 'utf8')))
          return true
      } catch {
        // nicht lesbar
      }
    }
  if (depth <= 0) return false
  return entries.some(
    (e) =>
      e.isDirectory() &&
      !e.name.startsWith('.') &&
      !['node_modules', 'target', 'build', 'dist', 'out', 'src'].includes(e.name) &&
      isSpringProject(join(root, e.name), depth - 1),
  )
}

/** Lädt die Erweiterung (~85 MB), prüft sie und entpackt Server und jdtls-Erweiterungen. */
export async function installSpring(base: string, onProgress: (pct: number) => void): Promise<string> {
  await mkdir(base, { recursive: true })
  const vsix = join(base, `spring-${SPRING_VERSION}.vsix`)
  await download(URL, vsix, SHA256, onProgress)
  const tmp = join(base, `${SPRING_VERSION}.tmp`)
  const dir = join(base, SPRING_VERSION)
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  try {
    await unzip(vsix, tmp)
  } finally {
    await rm(vsix, { force: true })
  }
  // Nur Server und jdtls-Erweiterungen behalten (der Rest ist VS-Code-Oberfläche).
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  await rename(join(tmp, 'extension', 'language-server'), join(dir, 'language-server'))
  await rename(join(tmp, 'extension', 'jars'), join(dir, 'jars'))
  await rm(tmp, { recursive: true, force: true })
  for (const old of await readdir(base))
    if (old !== SPRING_VERSION && old !== 'current')
      await rm(join(base, old), { recursive: true, force: true })
  await writeFile(join(base, 'current'), SPRING_VERSION)
  return dir
}
