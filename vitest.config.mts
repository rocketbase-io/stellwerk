import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  // 20 s statt 5: Tests mit git und Kindprozessen brauchen einzeln bis 4,6 s und reißen die Grenze, wenn alle Dateien parallel laufen.
  test: { include: ['test/**/*.test.ts'], environment: 'node', testTimeout: 20_000 },
})
