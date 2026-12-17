import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe as suite, expect, it } from 'vitest'
import {
  describe as describePackage,
  isAllowed,
  packageDir,
  productionTree,
  render,
} from '../scripts/licenses.mjs'

function pkg(dir: string, json: object, files: Record<string, string> = {}): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(json))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}
const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'sw-lic-')))

suite('Lizenztexte', () => {
  it('OR: eine freigegebene genügt, AND: alle', () => {
    expect(isAllowed('MIT')).toBe(true)
    expect(isAllowed('(MPL-2.0 OR GPL-3.0)')).toBe(true)
    expect(isAllowed('MIT AND GPL-3.0')).toBe(false)
    expect(isAllowed('AGPL-3.0-only')).toBe(false)
    expect(isAllowed('SEE LICENSE IN LICENSE.md')).toBe(false)
    expect(isAllowed(undefined)).toBe(false)
  })

  it('Paket zu einer Datei, auch bei pnpm und virtuellen Modulen', () => {
    expect(packageDir('/p/node_modules/.pnpm/a@1/node_modules/@x/a/dist/i.js?worker')).toBe(
      '/p/node_modules/.pnpm/a@1/node_modules/@x/a',
    )
    expect(packageDir('\0/p/node_modules/react/index.js?commonjs-module')).toBe('/p/node_modules/react')
    expect(packageDir('/p/src/main.ts')).toBeNull()
    expect(packageDir('\0vite/preload-helper.js')).toBeNull()
  })

  it('nimmt dependencies rekursiv, aber keine devDependencies; Optionales darf fehlen', () => {
    const root = pkg(temp(), {
      name: 'app',
      dependencies: { a: '1' },
      devDependencies: { d: '1' },
      optionalDependencies: { win: '1' },
    })
    pkg(join(root, 'node_modules/a'), { name: 'a', dependencies: { b: '1' } })
    pkg(join(root, 'node_modules/b'), { name: 'b', dependencies: { a: '1' } })
    pkg(join(root, 'node_modules/d'), { name: 'd' })
    expect(productionTree(root).map((d) => d.slice(root.length))).toEqual([
      '/node_modules/a',
      '/node_modules/b',
    ])
    pkg(root, { name: 'app', dependencies: { fehlt: '1' } })
    expect(() => productionTree(root)).toThrow(/fehlt/)
  })

  it('liest alle Texte eines Pakets; fehlt der Text, gilt der übliche mit dem Autor', () => {
    const a = describePackage(
      pkg(
        temp(),
        { name: 'a', version: '1.0.0', license: 'MIT' },
        { LICENSE: 'Text A', 'ThirdPartyNotices.txt': 'Fremdes', 'license.js': 'code' },
      ),
    )
    expect(a.texts).toEqual(['Text A', 'Fremdes'])
    const b = describePackage(
      pkg(temp(), { name: 'b', version: '2.0.0', license: 'ISC', author: 'Bo <b@x.y>' }),
    )
    const { text, problems } = render([b, a], 'Eigene')
    expect(problems).toEqual([])
    expect(text.indexOf('Eigene')).toBeLessThan(text.indexOf('Text A'))
    expect(text).toContain('- a 1.0.0 (MIT)\n- b 2.0.0 (ISC)')
    expect(text).toContain('Copyright (c) Bo\n')
  })

  it('meldet fremde Lizenzen und fehlende Texte', () => {
    const base = { version: '1', link: '', texts: [] }
    const { problems } = render(
      [
        { ...base, name: 'copyleft', license: 'GPL-3.0', texts: ['x'] },
        { ...base, name: 'ohne', license: 'Apache-2.0' },
        { ...base, name: 'unklar' },
      ],
      '',
    )
    expect(problems.map((p) => p.split(' ')[0])).toEqual(['copyleft', 'ohne', 'unklar', 'unklar'])
  })
})
