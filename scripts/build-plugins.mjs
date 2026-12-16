// Baut die mitgelieferten Plugins aus `plugins/` nach `out/plugins/` (Teil von `pnpm dev` und `pnpm build`).
// Je Plugin: `src/main.ts` → `main.mjs`, dazu Manifest, Texte und Oberfläche unverändert.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'plugins')
const to = join(root, 'out/plugins')

rmSync(to, { recursive: true, force: true })
for (const name of readdirSync(from)) {
  const src = join(from, name)
  const out = join(to, name)
  if (!existsSync(join(src, 'stellwerk.plugin.json'))) continue
  mkdirSync(out, { recursive: true })
  for (const part of ['stellwerk.plugin.json', 'locales', 'ui'])
    if (existsSync(join(src, part))) cpSync(join(src, part), join(out, part), { recursive: true })
  if (!existsSync(join(src, 'src/main.ts'))) continue
  await build({
    configFile: false,
    root: src,
    logLevel: 'warn',
    build: {
      ssr: 'src/main.ts',
      outDir: out,
      emptyOutDir: false,
      copyPublicDir: false,
      minify: false,
      rollupOptions: { output: { format: 'es', entryFileNames: 'main.mjs' } },
    },
  })
}
