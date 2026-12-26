import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { collectLicenses } from './scripts/licenses.mjs'
import { pdfAssets } from './scripts/pdf-assets.mjs'

const shared = { '@shared': resolve(__dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias: shared },
    // Merkt sich die gebündelten Pakete für `scripts/licenses.mjs`.
    plugins: [collectLicenses('main')],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // Eigener Einstieg: läuft je Plugin in einem utilityProcess.
          pluginHost: resolve(__dirname, 'src/main/plugins/host.ts'),
        },
      },
    },
  },
  preload: {
    resolve: { alias: shared },
    plugins: [collectLicenses('preload')],
  },
  renderer: {
    resolve: { alias: shared },
    plugins: [react(), collectLicenses('renderer'), pdfAssets()],
    worker: { plugins: () => [collectLicenses('worker')] },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          toast: resolve(__dirname, 'src/renderer/toast.html'),
        },
      },
    },
  },
})
