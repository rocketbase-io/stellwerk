import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loginPath } from '../git/run'
import { isInside } from './guard'
import { t } from '@shared/i18n'

/** `node_modules/.bin/prettier` vom Ordner der Datei aufwärts bis zum Projektordner. */
export async function findPrettier(root: string, abs: string): Promise<string | null> {
  for (let dir = dirname(abs); isInside(root, dir); dir = dirname(dir)) {
    const bin = join(dir, 'node_modules', '.bin', 'prettier')
    try {
      await access(bin)
      return bin
    } catch {
      // weiter oben suchen
    }
    if (dir === root) break
  }
  return null
}

/**
 * Formatiert mit dem Prettier des Projekts (dessen Version und Konfiguration, `.prettierignore` gilt).
 * Läuft als eigener Prozess – Projektcode kommt nie in den Main-Prozess. null = kein Prettier im Projekt.
 */
export async function formatWithPrettier(root: string, abs: string, content: string): Promise<string | null> {
  const bin = await findPrettier(root, abs)
  if (!bin) return null
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: await loginPath() }
  for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(k)) delete env[k]
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['--stdin-filepath', abs], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) return resolve(Buffer.concat(out).toString('utf8'))
      const msg = Buffer.concat(err).toString('utf8').trim().split('\n')[0]
      reject(new Error(msg || t('editor:errors.prettierExit', { code })))
    })
    child.stdin.end(content)
  })
}

// ---------- Formatierer des Projekts erkennen (Spotless, Biome, Prettier) ----------

const exists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  )

/** Nächster Ordner vom Ordner der Datei aufwärts (bis zum Projekt), für den `test` zutrifft. */
async function upwards(
  root: string,
  abs: string,
  test: (dir: string) => Promise<boolean>,
): Promise<string | null> {
  for (let dir = dirname(abs); isInside(root, dir); dir = dirname(dir)) {
    if (await test(dir)) return dir
    if (dir === root) break
  }
  return null
}

const readText = (p: string): Promise<string> => readFile(p, 'utf8').catch(() => '')

/** Dateien, die Spotless typischerweise formatiert (JVM). Andere überlassen wir Prettier/Biome. */
const SPOTLESS_FILES = /\.(java|kt|kts|groovy|scala)$/

export interface ProjectFormatter {
  name: 'Spotless' | 'Biome' | 'Prettier'
  run(content: string): Promise<string>
}

/**
 * Formatierer, den das Projekt für diese Datei vorsieht – in dieser Reihenfolge: Spotless (Maven/Gradle, nur
 * JVM-Dateien), Biome (biome.json + node_modules), Prettier (node_modules). null = keiner; dann formatiert der
 * Editor nur auf ausdrücklichen Befehl selbst.
 */
export async function detectFormatter(root: string, abs: string): Promise<ProjectFormatter | null> {
  const env = async (): Promise<NodeJS.ProcessEnv> => {
    const e: NodeJS.ProcessEnv = { ...process.env, PATH: await loginPath() }
    for (const k of Object.keys(e)) if (/^(ELECTRON_|VITE_)/.test(k)) delete e[k]
    return e
  }
  if (SPOTLESS_FILES.test(abs)) {
    const dir = await upwards(root, abs, async (d) => {
      const pom = await readText(join(d, 'pom.xml'))
      if (pom.includes('spotless-maven-plugin')) return true
      const gradle = (await readText(join(d, 'build.gradle'))) + (await readText(join(d, 'build.gradle.kts')))
      return gradle.includes('com.diffplug.spotless')
    })
    if (dir) {
      const maven = await exists(join(dir, 'pom.xml'))
      return {
        name: 'Spotless',
        // IDE-Hook: Inhalt über stdin, Ergebnis über stdout – die Datei auf der Platte bleibt unberührt.
        run: async (content) => {
          const e = await env()
          const wrapper = join(dir, maven ? 'mvnw' : 'gradlew')
          const cmd = (await exists(wrapper)) ? wrapper : maven ? 'mvn' : 'gradle'
          const p = maven ? '-D' : '-P'
          const args = [
            ...(maven ? ['-q', 'spotless:apply'] : ['--quiet', 'spotlessApply']),
            `${p}spotlessIdeHook=${abs}`,
            `${p}spotlessIdeHookUseStdIn`,
            `${p}spotlessIdeHookUseStdOut`,
          ]
          const r = await runFormatter(cmd, args, dir, e, content, 120_000)
          // „IS DIRTY“: formatiert auf stdout; „IS CLEAN“ oder ausgeschlossen: unverändert.
          return /IS DIRTY/.test(r.stderr) && r.stdout ? r.stdout : content
        },
      }
    }
  }
  const biomeDir = await upwards(
    root,
    abs,
    async (d) => (await exists(join(d, 'biome.json'))) || (await exists(join(d, 'biome.jsonc'))),
  )
  if (biomeDir) {
    const bin = await upwards(root, abs, (d) => exists(join(d, 'node_modules', '.bin', 'biome')))
    if (bin)
      return {
        name: 'Biome',
        run: async (content) =>
          (
            await runFormatter(
              join(bin, 'node_modules', '.bin', 'biome'),
              ['format', `--stdin-file-path=${abs}`],
              root,
              await env(),
              content,
              15_000,
            )
          ).stdout,
      }
  }
  if (await findPrettier(root, abs))
    return {
      name: 'Prettier',
      run: async (content) => (await formatWithPrettier(root, abs, content)) ?? content,
    }
  return null
}

/** Formatiert mit dem Formatierer des Projekts; null = das Projekt hat für diese Datei keinen. */
export async function formatProject(root: string, abs: string, content: string): Promise<string | null> {
  const f = await detectFormatter(root, abs)
  if (!f) return null
  try {
    return await f.run(content)
  } catch (e) {
    throw new Error(`${f.name}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
  }
}

function runFormatter(
  cmd: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  input: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(out).toString('utf8')
      const stderr = Buffer.concat(err).toString('utf8')
      if (code === 0) return resolve({ stdout, stderr })
      const msg = stderr
        .split('\n')
        .filter((l) => l.trim() && !l.startsWith('WARNING'))
        .slice(-2)
        .join(' ')
      reject(new Error(msg || `exit ${code}`))
    })
    child.stdin.end(input)
  })
}
