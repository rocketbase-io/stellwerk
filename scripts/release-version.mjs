// Versionsnummer eines Releases (`.github/workflows/release.yml`): node scripts/release-version.mjs
//   develop → Patch nach dem letzten stabilen Release mit `-dev.<Lauf>`: 0.1.0 veröffentlicht → 0.1.1-dev.57.
//             So ist jede Vorabversion neuer als das letzte stabile Release und älter als das nächste – sonst fänden
//             Updates zwischen den Kanälen nicht statt.
//   release → eingegebene Version, sonst der Patch nach dem letzten Release; eine höhere in package.json gewinnt.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const parse = (v) => v.split('.').map(Number)
const compare = (a, b) => {
  const [x, y] = [parse(a), parse(b)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/** @param {{channel: 'develop' | 'release', base: string, tags: string[], run: string, input?: string}} o */
export function releaseVersion({ channel, base, tags, run, input = '' }) {
  const stable = tags
    .map((t) => t.replace(/^v/, ''))
    .filter((t) => /^\d+\.\d+\.\d+$/.test(t))
    .sort(compare)
  const last = stable.at(-1)
  let next = base
  if (last && compare(last, base) >= 0) {
    const [major, minor, patch] = parse(last)
    next = `${major}.${minor}.${patch + 1}`
  }
  if (channel === 'develop') return `${next}-dev.${run}`
  if (!input) return next
  const version = input.replace(/^v/, '')
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Ungültige Version '${input}' – erwartet z. B. 1.2.0`)
  if (stable.includes(version)) throw new Error(`Version ${version} gibt es schon`)
  if (last && compare(version, last) < 0)
    throw new Error(
      `Version ${version} ist älter als das letzte Release ${last} – niemand bekäme sie als Update`,
    )
  return version
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const version = releaseVersion({
      channel: process.env.INPUT_CHANNEL === 'develop-latest' ? 'develop' : 'release',
      base: JSON.parse(readFileSync('package.json', 'utf8')).version,
      tags: execFileSync('git', ['tag', '-l', 'v*'], { encoding: 'utf8' }).split('\n').filter(Boolean),
      run: process.env.GITHUB_RUN_NUMBER ?? '0',
      input: process.env.INPUT_VERSION,
    })
    console.log(version)
  } catch (e) {
    console.error(`::error::${e.message}`)
    process.exit(1)
  }
}
