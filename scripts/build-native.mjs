// Baut die nativen Helfer (nur macOS) nach out/native/. Läuft vor `dev` und `build`; ohne swiftc fehlt nur das
// Diktat, der Rest der App läuft weiter.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'out/native')

const HELPERS = [{ src: 'native/speech/main.swift', bin: 'stellwerk-speech' }]

if (process.platform !== 'darwin') process.exit(0)
mkdirSync(out, { recursive: true })
for (const h of HELPERS) {
  const src = join(root, h.src)
  const bin = join(out, h.bin)
  if (existsSync(bin) && statSync(bin).mtimeMs >= statSync(src).mtimeMs) continue
  try {
    // arm64 fest: die CI baut auf einem Intel-Runner (oder Node läuft unter Rosetta), die App ist arm64.
    execFileSync('xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macos12.0', src, '-o', bin], {
      stdio: 'inherit',
    })
    console.log(`native: ${h.bin} gebaut`)
  } catch (e) {
    console.warn(`native: ${h.bin} nicht gebaut (${e.message}) – Diktat fehlt in diesem Build`)
  }
}
