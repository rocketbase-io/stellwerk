// Beigaben von pdf.js für die PDF-Anzeige im Editor: Zeichentabellen (CJK), die 14 Grundschriften, Bilddecoder
// (JBIG2, JPEG 2000) und Farbprofile. pdf.js lädt sie bei Bedarf nach; sie liegen deshalb als Dateien unter `pdfjs/`
// neben der Seite statt im Bundle. Im Dev-Modus liefert der Vite-Server sie von dort aus.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, normalize, sep } from 'node:path'

const DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
// Lizenztexte stehen in LICENSES.txt, QuickJS führt Skripte in Formularen aus (nicht benutzt).
const SKIP = /^(LICENSE|quickjs)/

export const pdfjsDir = () => dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

export function pdfAssets() {
  const base = pdfjsDir()
  return {
    name: 'stellwerk-pdf-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^[/\\]+/, '')
        const [dir, name, more] = rel.split(sep)
        const file = join(base, dir ?? '', name ?? '')
        if (more !== undefined || !DIRS.includes(dir) || !name || SKIP.test(name) || !existsSync(file))
          return next()
        if (name.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        else if (name.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript')
        res.setHeader('Content-Length', statSync(file).size)
        createReadStream(file).pipe(res)
      })
    },
    generateBundle() {
      for (const dir of DIRS)
        for (const name of readdirSync(join(base, dir)))
          if (!SKIP.test(name))
            this.emitFile({
              type: 'asset',
              fileName: `pdfjs/${dir}/${name}`,
              source: readFileSync(join(base, dir, name)),
            })
    },
  }
}
