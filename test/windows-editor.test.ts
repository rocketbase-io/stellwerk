import { describe, expect, it } from 'vitest'
import {
  absIn,
  absKey,
  absOfUri,
  absOfUriPath,
  canonical,
  fileUri,
  nativePath,
  relIn,
  relOfUri,
  relOfUriPath,
  sameUriPath,
} from '../src/renderer/src/editor/lsp/paths'
import { eslintWorkingDirectory } from '../src/renderer/src/editor/lsp/eslint'
import { relativeTo } from '../src/shared/paths'
import { inside, tabsIn } from '../src/renderer/src/git/util'
import type { TabState } from '../src/shared/types'

describe('Adressen und Pfade im Editor', () => {
  it('lässt Pfade unter macOS und Linux, wie sie sind', () => {
    expect(absKey('/proj/src/a.ts')).toBe('/proj/src/a.ts')
    expect(absOfUriPath('/proj/src/a.ts')).toBe('/proj/src/a.ts')
    expect(absOfUri('file:///proj/src/a%20b.ts')).toBe('/proj/src/a b.ts')
    expect(absIn('/proj', 'src/a.ts')).toBe('/proj/src/a.ts')
    expect(nativePath('/proj', 'src/a.ts')).toBe('/proj/src/a.ts')
    expect(relIn('/proj', '/proj/src/a.ts')).toBe('src/a.ts')
    expect(relOfUriPath('/proj', '/proj/src/a.ts')).toBe('src/a.ts')
    expect(relOfUri('/proj', 'file:///proj/src/a.ts')).toBe('src/a.ts')
    expect(fileUri('/proj')).toBe('file:///proj')
  })

  it('kennt nur das Projekt', () => {
    expect(relIn('/proj', '/proj')).toBeNull()
    expect(relIn('/proj', '/project/a.ts')).toBeNull()
    expect(relOfUri('/proj', 'jdt://contents/rt.jar/java.lang/String.class')).toBeNull()
    expect(relOfUri('C:\\proj', 'file:///c%3A/other/a.ts')).toBeNull()
    // Unter macOS zählt die Großschreibung.
    expect(relIn('/proj', '/Proj/a.ts')).toBeNull()
  })

  it('rechnet Adressen unter Windows um', () => {
    expect(absOfUriPath('/C:/proj/src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(absOfUriPath('/c:/proj/src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(absOfUri('file:///c%3A/proj/src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(absOfUri('file:///C:/proj/src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(absOfUri('file://server/share/a.ts')).toBe('//server/share/a.ts')
    expect(absIn('C:\\proj', 'src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(absIn('c:\\proj', 'src/a.ts')).toBe('C:/proj/src/a.ts')
    expect(nativePath('C:\\proj', 'src/a.ts')).toBe('C:\\proj\\src\\a.ts')
    expect(relOfUriPath('C:\\proj', '/c:/proj/src/a.ts')).toBe('src/a.ts')
    expect(relOfUri('C:\\proj', 'file:///c%3A/proj/src/a.ts')).toBe('src/a.ts')
    expect(relOfUri('C:\\proj', 'file:///C:/Proj/src/A.ts')).toBe('src/A.ts')
    expect(relIn('C:\\proj', 'c:\\proj\\src\\Main.java')).toBe('src/Main.java')
  })

  it('führt Server- und Modelladresse auf denselben Schlüssel', () => {
    const model = absOfUriPath('/C:/proj/src/a.ts')
    expect(canonical('C:\\proj', absOfUri('file:///c%3A/proj/src/a.ts')!)).toBe(model)
    expect(canonical('C:\\proj', 'c:/PROJ/src/a.ts')).toBe(model)
    expect(canonical('C:\\proj', 'c:/lib/x.d.ts')).toBe('C:/lib/x.d.ts')
    expect(canonical('/proj', '/proj/src/a.ts')).toBe('/proj/src/a.ts')
    expect(sameUriPath('/c:/proj/a.ts', '/C:/proj/a.ts')).toBe(true)
    expect(sameUriPath('/proj/a.ts', '/proj/A.ts')).toBe(false)
  })

  it('schreibt Adressen wie Monaco', () => {
    expect(fileUri('C:\\proj')).toBe('file:///c%3A/proj')
    expect(fileUri('C:\\my proj\\x')).toBe('file:///c%3A/my%20proj/x')
    expect(fileUri('\\\\server\\share')).toBe('file://server/share')
    // Hin und zurück.
    expect(absOfUri(fileUri('C:\\my proj\\x'))).toBe('C:/my proj/x')
    expect(absOfUri(fileUri('/Users/a b/x'))).toBe('/Users/a b/x')
  })
})

describe('ESLint-Arbeitsordner', () => {
  const files = ['eslint.config.js', 'apps/web/eslint.config.mjs', 'apps/web/src/a.ts', 'src/b.ts']
  it('macOS', () => {
    expect(eslintWorkingDirectory('/proj', files, '/proj/apps/web/src/a.ts')).toBe('/proj/apps/web')
    expect(eslintWorkingDirectory('/proj', files, '/proj/src/b.ts')).toBe('/proj')
    expect(eslintWorkingDirectory('/proj', files, '/proj')).toBe('/proj')
  })
  it('Windows', () => {
    expect(eslintWorkingDirectory('C:\\proj', files, 'C:/proj/apps/web/src/a.ts')).toBe('C:\\proj\\apps\\web')
    expect(eslintWorkingDirectory('C:\\proj', files, 'c:/proj/src/b.ts')).toBe('C:\\proj')
  })
})

describe('Pfade aus Transcripts', () => {
  // `sessionEdits` und die Konflikte in `EditorView` rechnen so (die Dateien selbst sind .tsx und hier nicht ladbar).
  it('findet Dateien des Projekts', () => {
    expect(relativeTo('/proj', '/proj/src/a.ts')).toBe('src/a.ts')
    expect(relativeTo('C:\\proj', 'c:\\proj\\src\\a.ts')).toBe('src/a.ts')
    expect(relativeTo('C:\\proj', 'C:\\project\\a.ts')).toBeNull()
  })
})

describe('Tabs je Arbeitsordner', () => {
  it('vergleicht Pfade des Systems', () => {
    expect(inside('/proj', '/proj')).toBe(true)
    expect(inside('/proj', '/proj/sub')).toBe(true)
    expect(inside('/proj', '/project')).toBe(false)
    expect(inside('C:/proj', 'C:\\proj\\sub')).toBe(true)
    expect(inside('C:\\proj', 'c:\\PROJ')).toBe(true)
    expect(inside('C:\\proj', 'C:\\project')).toBe(false)
    const tabs = [{ cwd: 'C:\\proj\\wt' }, { cwd: 'D:\\x' }] as TabState[]
    expect(tabsIn('C:/proj/wt', tabs)).toHaveLength(1)
  })
})
