// Baut die mitgelieferten Plugins aus `plugins/` nach `out/plugins/` (Teil von `pnpm dev` und `pnpm build`).
// Je Plugin: `src/main.ts` → `main.mjs` samt Abhängigkeiten (im Plugin wird nichts installiert), dazu Manifest,
// Texte und Oberfläche. `src/**/*.worker.ts` → `<name>.worker.mjs` daneben (für `worker_threads`). Hat ein Plugin
// `ui-src/main.ts`, wird daraus `ui/app.js` + `ui/app.css` gebündelt.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { collectLicenses } from './licenses.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'plugins')
const to = join(root, 'out/plugins')

/** Optionale native Teile von Treibern: werden nie geladen, dürfen aber das Bündeln nicht stören. */
const OPTIONAL_NATIVE = ['pg-native', 'cpu-features']
/** Kommt aus der Laufzeit: Plugins laufen in einem Prozess von Electron (`net` für Anfragen über Chromium). */
const EXTERNAL = [...OPTIONAL_NATIVE, 'electron']

rmSync(to, { recursive: true, force: true })
for (const name of readdirSync(from)) {
  const src = join(from, name)
  const out = join(to, name)
  if (!existsSync(join(src, 'stellwerk.plugin.json'))) continue
  mkdirSync(out, { recursive: true })
  for (const part of ['stellwerk.plugin.json', 'locales', 'ui'])
    if (existsSync(join(src, part))) cpSync(join(src, part), join(out, part), { recursive: true })
  const workers = existsSync(join(src, 'src'))
    ? readdirSync(join(src, 'src'), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.worker.ts'))
    : []
  if (existsSync(join(src, 'src/main.ts')))
    await build({
      configFile: false,
      root: src,
      logLevel: 'warn',
      plugins: [collectLicenses(`plugin-${name}`)],
      ssr: { noExternal: true, external: EXTERNAL },
      build: {
        ssr: true,
        outDir: out,
        emptyOutDir: false,
        copyPublicDir: false,
        minify: false,
        rollupOptions: {
          input: {
            main: join(src, 'src/main.ts'),
            ...Object.fromEntries(workers.map((f) => [basename(f, '.ts'), join(src, 'src', f)])),
          },
          external: EXTERNAL,
          output: { format: 'es', entryFileNames: '[name].mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' },
        },
      },
    })
  if (existsSync(join(src, 'ui-src/main.ts')))
    await build({
      configFile: false,
      root: src,
      logLevel: 'warn',
      plugins: [collectLicenses(`plugin-${name}-ui`)],
      build: {
        outDir: join(out, 'ui'),
        emptyOutDir: false,
        copyPublicDir: false,
        minify: true,
        lib: {
          entry: join(src, 'ui-src/main.ts'),
          formats: ['iife'],
          name: 'pluginUi',
          fileName: () => 'app.js',
          cssFileName: 'app',
        },
      },
    })
}
