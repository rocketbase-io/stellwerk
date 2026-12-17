import { readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ProjectLogo } from '@shared/types'
import { isBroadRoot, isInside } from './files/guard'
import { readImage } from './files/image'

// Logo eines Projekts für sein Erkennungszeichen (Seitenleiste, Terminal-Leiste, Schild beim Wechsel). Gesucht wird
// nur an üblichen Stellen, nie rekursiv – oder der Nutzer nennt die Datei selbst (`TabGroup.logo`). Das Bild geht als
// data-URL an den Renderer (CSP `img-src data:`, SVG läuft als <img> ohne Skripte).

/** Übliche Orte, wichtigste zuerst: ausdrückliche Logos vor Favicons und App-Icons. */
export const LOGO_CANDIDATES = [
  'logo.svg',
  'logo.png',
  '.github/logo.svg',
  '.github/logo.png',
  'assets/logo.svg',
  'assets/logo.png',
  'docs/logo.svg',
  'docs/logo.png',
  'brand/logo.svg',
  'public/logo.svg',
  'public/logo.png',
  'src/assets/logo.svg',
  'src/assets/logo.png',
  'static/logo.svg',
  'icon.svg',
  'icon.png',
  'assets/icon.svg',
  'assets/icon.png',
  'resources/icon.svg',
  'resources/icon.png',
  'build/icon.png',
  'app/icon.svg',
  'app/icon.png',
  'src/app/icon.svg',
  'src/app/icon.png',
  'public/favicon.svg',
  'public/icon.svg',
  'public/icon.png',
  'public/apple-touch-icon.png',
  'public/favicon.png',
  'static/favicon.svg',
  'static/favicon.png',
  'src/main/resources/static/favicon.svg',
  'src/main/resources/static/favicon.png',
  'favicon.svg',
  'favicon.png',
  'public/favicon.ico',
  'favicon.ico',
]
/** In Mono-Repos zusätzlich je Paket (erste Ebene unter diesen Ordnern). */
const MONO_DIRS = ['apps', 'packages']
const MONO_CANDIDATES = [
  'public/logo.svg',
  'public/favicon.svg',
  'src/assets/logo.svg',
  'public/favicon.png',
  'public/apple-touch-icon.png',
]
const MAX_BYTES = 512 * 1024
/** Selbst gewählte Dateien dürfen größer sein (App-Icons mit 1024 px). */
const MAX_CHOSEN_BYTES = 4 * 1024 * 1024
const CACHE_MS = 30_000

const cache = new Map<string, { at: number; logo: Promise<ProjectLogo | null> }>()

/**
 * Logo einer Gruppe: die selbst gewählte Datei `path` (muss im Projektordner liegen), sonst das automatisch gefundene.
 * Die gewählte Datei wird auch gelesen, wenn der Ordner das Home ist: es ist genau eine, vom Nutzer genannte.
 */
export async function projectLogo(cwd: string, path: string, fresh = false): Promise<ProjectLogo | null> {
  const root = path ? await realpath(cwd).catch(() => null) : null
  const chosen = root ? await load(root, path, MAX_CHOSEN_BYTES) : null
  return chosen ?? findProjectLogo(cwd, fresh)
}

/** Logo im Projektordner (gecacht, 30 s); null = keins gefunden oder Ordner zu weit gefasst. */
export function findProjectLogo(cwd: string, fresh = false): Promise<ProjectLogo | null> {
  const hit = cache.get(cwd)
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.logo
  const logo = search(cwd).catch(() => null)
  cache.set(cwd, { at: Date.now(), logo })
  return logo
}

async function search(cwd: string): Promise<ProjectLogo | null> {
  if (isBroadRoot(cwd)) return null
  const root = await realpath(cwd)
  for (const rel of LOGO_CANDIDATES) {
    const logo = await load(root, rel)
    if (logo) return logo
  }
  for (const dir of MONO_DIRS) {
    const names = await readdir(join(root, dir)).catch(() => [] as string[])
    for (const name of names
      .filter((n) => !n.startsWith('.'))
      .sort()
      .slice(0, 30))
      for (const rel of MONO_CANDIDATES) {
        const logo = await load(root, `${dir}/${name}/${rel}`)
        if (logo) return logo
      }
  }
  return null
}

async function load(root: string, path: string, max = MAX_BYTES): Promise<ProjectLogo | null> {
  try {
    const real = await realpath(resolve(root, path))
    const image = isInside(root, real) ? await readImage(real, max) : null
    return image && { path, src: image.src }
  } catch {
    return null
  }
}
