// Baut den Agent für Projekte auf anderen Rechnern (`src/agent/main.ts`) nach `out/agent/agent.cjs`: eine einzige
// Datei samt Abhängigkeiten, die stellwerk auf den Host überträgt und dort mit dessen Node startet. Teil von
// `pnpm dev` und `pnpm build`.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { collectLicenses } from './licenses.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// `--out <ordner>`: anderes Ziel (Tests bauen in einen eigenen Ordner).
const at = process.argv.indexOf('--out')
const outDir = at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : join(root, 'out/agent')

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  resolve: { alias: { '@shared': join(root, 'src/shared') } },
  // Lizenzen merkt sich nur der echte Build.
  plugins: at >= 0 ? [] : [collectLicenses('agent')],
  ssr: { noExternal: true },
  build: {
    ssr: true,
    // Läuft mit dem Node des Hosts, nicht mit dem von Electron.
    target: 'node20',
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    minify: false,
    rollupOptions: {
      input: { agent: join(root, 'src/agent/main.ts') },
      output: { format: 'cjs', entryFileNames: '[name].cjs', codeSplitting: false },
    },
  },
})
