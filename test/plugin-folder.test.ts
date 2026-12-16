import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { builtFolder } from '../src/main/plugins/PluginService'

const NAME = 'stellwerk.plugin.json'

describe('Plugin-Ordner verlinken', () => {
  it('nimmt den Build, wenn im Quellordner das Skript fehlt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stw-folder-'))
    writeFileSync(join(dir, NAME), '{"main":"main.mjs"}')
    expect(builtFolder(dir)).toBe(dir)
    mkdirSync(join(dir, 'dist'))
    writeFileSync(join(dir, 'dist', NAME), '{"main":"main.mjs"}')
    expect(builtFolder(dir)).toBe(dir)
    writeFileSync(join(dir, 'dist', 'main.mjs'), '')
    expect(builtFolder(dir)).toBe(join(dir, 'dist'))
    writeFileSync(join(dir, 'main.mjs'), '')
    expect(builtFolder(dir)).toBe(dir)
  })

  it('lässt Plugins ohne Code und fremde Ordner unverändert', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stw-folder-'))
    expect(builtFolder(dir)).toBe(dir)
    writeFileSync(join(dir, NAME), '{"id":"a.theme"}')
    expect(builtFolder(dir)).toBe(dir)
  })
})
