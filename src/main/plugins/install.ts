import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import * as tar from 'tar'
import { t } from '@shared/i18n'
import { winNameProblem } from '../files/names'
import { MANIFEST_NAME } from './manifest'

// Plugins aus GitHub-Releases, Datei `stellwerk-plugin.tgz` (z. B. aus `npm pack`). `owner/repo` = neuestes Release,
// `owner/repo#name` = neuestes Release mit Tag `name-v…` (mehrere Plugins in einem Mono-Repo). Private Repos über den
// Token von `gh`; der geht nur an api.github.com, nie an die Weiterleitung zum Download.

export const ASSET = 'stellwerk-plugin.tgz'
const MAX_DOWNLOAD = 50 * 1024 * 1024
const MAX_UNPACKED = 150 * 1024 * 1024
const MAX_FILES = 5000

/** `owner/repo` bzw. `owner/repo#name` aus der Eingabe, auch als Adresse auf github.com. */
export function parseRepo(input: string): string | null {
  const m =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?(?:#([a-z0-9][a-z0-9-]*))?$/.exec(
      input.trim(),
    )
  if (!m || /^\.+$/.test(m[2])) return null
  return m[3] ? `${m[1]}/${m[2]}#${m[3]}` : `${m[1]}/${m[2]}`
}

/** Kennung aus `parseRepo` in Repo und Plugin-Namen im Mono-Repo zerlegen. */
export function splitRepo(ref: string): { repo: string; name: string | null } {
  const i = ref.indexOf('#')
  return i < 0 ? { repo: ref, name: null } : { repo: ref.slice(0, i), name: ref.slice(i + 1) }
}

interface Release {
  tag_name?: unknown
  draft?: unknown
  prerelease?: unknown
  published_at?: unknown
  assets?: { id?: unknown; name?: unknown; browser_download_url?: unknown }[]
}

/** Neuestes veröffentlichte Release mit Tag `name-v<Ziffer>…`, das das Plugin-Archiv trägt. */
export function pickRelease(releases: unknown, name: string): Release | null {
  if (!Array.isArray(releases)) return null
  const prefix = `${name}-v`
  const time = (r: Release): number =>
    typeof r.published_at === 'string' ? Date.parse(r.published_at) || 0 : 0
  return (
    (releases as Release[])
      .filter(
        (r) =>
          !r.draft &&
          !r.prerelease &&
          typeof r.tag_name === 'string' &&
          r.tag_name.startsWith(prefix) &&
          /^\d/.test(r.tag_name.slice(prefix.length)) &&
          r.assets?.some((a) => a.name === ASSET),
      )
      .sort((a, b) => time(b) - time(a))[0] ?? null
  )
}

/**
 * true, wenn ein Eintrag des Archivs nicht entpackt werden darf: kein gewöhnlicher Pfad nach innen. Unter Windows
 * außerdem Namen, die dort etwas anderes meinen als geschrieben – Gerätenamen (`NUL`, `COM1.js`), `datei:strom`
 * (zweiter Datenstrom) und Punkt/Leerzeichen am Ende (Windows schneidet sie ab).
 */
export function badEntryPath(path: string, platform: string = process.platform): boolean {
  if (path.startsWith('/') || /[\\\0]|^[a-z]:/i.test(path)) return true
  const parts = path.split('/')
  if (parts.includes('..')) return true
  return platform === 'win32' && parts.some((p) => p !== '' && p !== '.' && winNameProblem(p))
}

/**
 * Entpackt ein Archiv nach `dest`. Erst wird das ganze Verzeichnis geprüft: nur Dateien und Ordner, keine Links,
 * keine Pfade nach außen, begrenzte Größe. Ein Ordner um das Manifest herum (`package/` bei npm) fällt weg.
 */
export async function unpack(
  archive: string,
  dest: string,
  platform: string = process.platform,
): Promise<void> {
  const entries: { path: string; type: string; size: number }[] = []
  try {
    await tar.t({
      file: archive,
      strict: true,
      onReadEntry: (e) => void entries.push({ path: e.path, type: e.type, size: e.size ?? 0 }),
    })
  } catch {
    throw new Error(t('plugins:errors.badArchive'))
  }
  const bad = entries.some(
    ({ path, type }) => !['File', 'OldFile', 'Directory'].includes(type) || badEntryPath(path, platform),
  )
  if (bad || !entries.length) throw new Error(t('plugins:errors.badArchive'))
  if (entries.length > MAX_FILES || entries.reduce((n, e) => n + e.size, 0) > MAX_UNPACKED)
    throw new Error(t('plugins:errors.tooLarge'))
  const manifest = entries
    .map((e) => posix.normalize(e.path))
    .filter((p) => posix.basename(p) === MANIFEST_NAME)
    .sort((a, b) => a.length - b.length)[0]
  if (!manifest) throw new Error(t('plugins:errors.noManifest', { dir: ASSET }))
  const root = posix.dirname(manifest)
  mkdirSync(dest, { recursive: true })
  await tar.x({
    file: archive,
    cwd: dest,
    strict: true,
    strip: root === '.' ? 0 : root.split('/').length,
    filter: (path) => root === '.' || posix.normalize(path).startsWith(`${root}/`),
  })
}

async function readLimited(res: Response): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0)
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > MAX_DOWNLOAD) throw new Error(t('plugins:errors.tooLarge'))
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

export type FetchUrl = (url: string, init?: RequestInit) => Promise<Response>

const API = 'https://api.github.com'
const UA = { 'user-agent': 'stellwerk' }

/**
 * Lädt das passende Release und entpackt es in einen neuen Ordner unter `workDir`. Der Aufrufer prüft das Manifest,
 * fragt den Nutzer und räumt den Ordner (`cleanup`) auf. Erst ohne Token; nur wenn GitHub das Repo nicht zeigt
 * (privat), noch einmal mit dem Token aus `token()`.
 */
export async function download(
  ref: string,
  workDir: string,
  fetchUrl: FetchUrl,
  token: () => Promise<string | null> = async () => null,
): Promise<{ dir: string; cleanup(): void }> {
  const { repo, name } = splitRepo(ref)
  const metaUrl = name ? `${API}/repos/${repo}/releases?per_page=100` : `${API}/repos/${repo}/releases/latest`
  const apiHeaders = (auth: string | null): Record<string, string> => ({
    accept: 'application/vnd.github+json',
    ...UA,
    ...(auth ? { authorization: `Bearer ${auth}` } : {}),
  })
  const noRelease = (): Error =>
    new Error(t('plugins:errors.noRelease', { repo: name ? `${repo} (${name}-v…)` : repo, asset: ASSET }))

  let auth: string | null = null
  let meta = await fetchUrl(metaUrl, { headers: apiHeaders(null) })
  if ([401, 403, 404].includes(meta.status)) {
    auth = await token()
    if (auth) meta = await fetchUrl(metaUrl, { headers: apiHeaders(auth) })
  }
  if (meta.status === 404 && auth && !name) throw noRelease()
  if ([401, 403, 404].includes(meta.status)) throw new Error(t('plugins:errors.noAccess', { repo }))
  if (!meta.ok) throw new Error(t('plugins:errors.download', { status: meta.status }))
  const body: unknown = await meta.json()
  const release = name ? pickRelease(body, name) : (body as Release)
  const asset = release?.assets?.find((a) => a.name === ASSET)
  if (!asset) throw noRelease()

  let res: Response
  if (auth) {
    // Über die API mit Token; die Antwort leitet auf einen Speicher-Host weiter, dorthin ohne Token.
    if (typeof asset.id !== 'number') throw noRelease()
    const first = await fetchUrl(`${API}/repos/${repo}/releases/assets/${asset.id}`, {
      headers: { ...apiHeaders(auth), accept: 'application/octet-stream' },
      redirect: 'manual',
    })
    const location = first.headers.get('location')
    if (first.status >= 300 && first.status < 400 && location) {
      if (!location.startsWith('https://'))
        throw new Error(t('plugins:errors.download', { status: first.status }))
      res = await fetchUrl(location, { headers: UA })
    } else {
      res = first
    }
  } else {
    const url = asset.browser_download_url
    if (typeof url !== 'string' || !url.startsWith('https://github.com/')) throw noRelease()
    res = await fetchUrl(url, { headers: UA })
  }
  if (!res.ok) throw new Error(t('plugins:errors.download', { status: res.status }))
  const data = await readLimited(res)

  mkdirSync(workDir, { recursive: true })
  const tmp = mkdtempSync(join(workDir, '.neu-'))
  const cleanup = (): void => rmSync(tmp, { recursive: true, force: true })
  try {
    const archive = join(tmp, ASSET)
    writeFileSync(archive, data)
    const dir = join(tmp, 'plugin')
    await unpack(archive, dir)
    return { dir, cleanup }
  } catch (e) {
    cleanup()
    throw e
  }
}
