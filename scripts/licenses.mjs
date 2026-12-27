// Lizenztexte aller Pakete, die in der App stecken → `out/licenses/LICENSES.txt` (Menü stellwerk › Lizenzen).
//
// Zwei Quellen: Was Vite bündelt, merken sich die Builds selbst (`collectLicenses` in electron.vite.config.ts und
// build-plugins.mjs schreibt je Build eine Liste). Was als `node_modules` mitgeht, sind die `dependencies` samt ihren
// eigenen. Danach: `node scripts/licenses.mjs`. Bricht ab, wenn ein Text fehlt oder eine Lizenz nicht in `ALLOWED`
// steht – dann erst klären, ob das Paket mit in die App darf.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'out/licenses')

/** Lizenzen, die sich mit MIT und einer geschlossenen Weitergabe vertragen, solange ihr Text beiliegt. */
const ALLOWED = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'MPL-2.0',
  'OFL-1.1',
  'Python-2.0',
  'Unlicense',
  'Zlib',
])

/** Mindestens eine Wahl bei `OR`, alle Teile bei `AND`. */
export function isAllowed(expression) {
  const text = String(expression ?? '').replace(/[()]/g, ' ')
  if (!text.trim()) return false
  return text
    .split(/\s+OR\s+/i)
    .some((or) => or.split(/\s+AND\s+/i).every((x) => ALLOWED.has(x.trim().replace(/\+$/, ''))))
}

/** Ordner des Pakets, zu dem eine Datei gehört; null = eigener Code oder virtuelles Modul. */
export function packageDir(id) {
  const path = id.replace(/^\0+/, '').replace(/[?#].*$/, '')
  const i = path.lastIndexOf('/node_modules/')
  if (i < 0) return null
  const rest = path.slice(i + '/node_modules/'.length).split('/')
  const name = rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0]
  return name && !name.startsWith('.') ? path.slice(0, i) + '/node_modules/' + name : null
}

/** Je Name gesammelt: Monaco hat mehrere Worker, jeder ist ein eigener Build. */
const bundledBy = new Map()

/** Vite-Plugin: merkt sich, welche Pakete dieser Build bündelt. */
export function collectLicenses(name) {
  return {
    name: 'stellwerk-licenses',
    generateBundle() {
      const dirs = bundledBy.get(name) ?? new Set()
      bundledBy.set(name, dirs)
      for (const id of this.getModuleIds()) {
        const dir = packageDir(id)
        if (dir) dirs.add(dir)
      }
      mkdirSync(OUT, { recursive: true })
      writeFileSync(join(OUT, `${name}.json`), JSON.stringify([...dirs].sort(), null, 2))
    },
  }
}

const readPackage = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

/** `dependencies` eines Pakets und rekursiv deren eigene (so packt electron-builder `node_modules`). */
export function productionTree(from) {
  const seen = new Map()
  const visit = (dir) => {
    const pkg = readPackage(dir)
    const require = createRequire(join(dir, 'package.json'))
    const optional = pkg.optionalDependencies ?? {}
    for (const name of Object.keys({ ...pkg.dependencies, ...optional })) {
      const found = (require.resolve.paths(name) ?? [])
        .map((p) => join(p, name))
        .find((p) => existsSync(join(p, 'package.json')))
      if (!found) {
        // Für eine andere Plattform und deshalb nicht installiert.
        if (name in optional) continue
        throw new Error(`${name} (von ${pkg.name}) ist nicht installiert`)
      }
      const real = realpathSync(found)
      if (seen.has(real)) continue
      seen.set(real, true)
      visit(real)
    }
  }
  visit(from)
  return [...seen.keys()]
}

const licenseOf = (pkg) => {
  const l = pkg.license ?? pkg.licenses
  if (Array.isArray(l)) return l.map((x) => x.type ?? x).join(' OR ')
  return typeof l === 'object' && l ? l.type : l
}

const TEXT = /^(licen[cs]e|copying|notice|third.?party.?notices?)([-_.].*)?$/i

/** Unterordner mit eigenen Lizenztexten für Beigaben, die mit in die App kommen (`scripts/pdf-assets.mjs`). */
const EXTRA_DIRS = { 'pdfjs-dist': ['cmaps', 'standard_fonts', 'wasm', 'iccs'] }

/** Name, Version, Lizenz und alle beiliegenden Texte. */
export function describe(dir) {
  const pkg = readPackage(dir)
  const texts = [dir, ...(EXTRA_DIRS[pkg.name] ?? []).map((d) => join(dir, d))]
    .flatMap((d) =>
      readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isFile() && TEXT.test(e.name) && !/\.(js|ts|json|wasm)$/.test(e.name))
        .map((e) => readFileSync(join(d, e.name), 'utf8').trim()),
    )
    .filter(Boolean)
  const author = typeof pkg.author === 'object' && pkg.author ? pkg.author.name : pkg.author
  const repository =
    typeof pkg.repository === 'object' && pkg.repository ? pkg.repository.url : pkg.repository
  return {
    name: pkg.name,
    version: pkg.version,
    license: licenseOf(pkg),
    author: author?.replace(/\s*[<(].*$/, ''),
    link: (pkg.homepage || repository || '').replace(/^git\+/, '').replace(/\.git$/, ''),
    texts,
  }
}

/** Der übliche MIT- bzw. ISC-Text für Pakete, die ihre Lizenz nur nennen, aber nicht beilegen. */
const STANDARD = {
  MIT: (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ISC: (who) => `ISC License

Copyright (c) ${who}

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.`,
}

/** Datei für die App; `problems` = Pakete, die so nicht mitdürfen. */
export function render(packages, own) {
  const problems = []
  const parts = []
  const list = [...packages].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  )
  for (const p of list) {
    const id = `${p.name} ${p.version}`
    if (!isAllowed(p.license))
      problems.push(`${id}: Lizenz „${p.license ?? 'unbekannt'}“ ist nicht freigegeben`)
    const texts = p.texts.length
      ? p.texts
      : STANDARD[p.license]
        ? [STANDARD[p.license](p.author || `the ${p.name} authors`)]
        : []
    if (!texts.length) problems.push(`${id}: kein Lizenztext im Paket (${p.license})`)
    parts.push([`${id} – ${p.license}`, p.link, '', ...texts].filter((x, i) => x || i > 1).join('\n'))
  }
  const line = '='.repeat(100)
  const text = [
    `stellwerk\n\n${own.trim()}`,
    `stellwerk contains the following open source packages. The licenses of Electron and Chromium are in\nLICENSE.electron.txt and LICENSES.chromium.html next to this file.\n\n${list.map((p) => `- ${p.name} ${p.version} (${p.license})`).join('\n')}`,
    ...parts,
  ].join(`\n\n${line}\n\n`)
  return { text: `${text}\n`, problems }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const lists = existsSync(OUT) ? readdirSync(OUT).filter((f) => f.endsWith('.json')) : []
  // Ohne die Listen fehlten Monaco, React … unbemerkt.
  for (const need of ['renderer.json'])
    if (!lists.includes(need)) {
      console.error(`${need} fehlt: erst „electron-vite build“ und „pnpm build:plugins“ ausführen`)
      process.exit(1)
    }
  const bundled = lists.flatMap((f) => JSON.parse(readFileSync(join(OUT, f), 'utf8')))
  const dirs = new Set([...bundled, ...productionTree(root)].map((d) => realpathSync(d)))
  const packages = new Map([...dirs].map(describe).map((p) => [`${p.name}@${p.version}`, p]))
  const { text, problems } = render(packages.values(), readFileSync(join(root, 'LICENSE'), 'utf8'))
  if (problems.length) {
    console.error(`Lizenzen prüfen:\n- ${problems.join('\n- ')}`)
    process.exit(1)
  }
  rmSync(join(OUT, 'LICENSES.txt'), { force: true })
  writeFileSync(join(OUT, 'LICENSES.txt'), text)
  console.log(`${packages.size} Pakete → out/licenses/LICENSES.txt`)
}
