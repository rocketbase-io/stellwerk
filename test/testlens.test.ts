import { describe, expect, it } from 'vitest'
import { findTests } from '../src/renderer/src/editor/testLens'
import { testCommand } from '../src/main/files/tests'

const java = `package io.x.y;

import org.junit.jupiter.api.Test;

class FooTest {
    @Test
    void addsUp() {
        String s = "{";
    }

    @ParameterizedTest
    @ValueSource(ints = {1, 2})
    void many(int i) {}

    @Nested
    class Inner {
        @Test void deep() {}
    }

    private void helper() {}
}
`

describe('Tests im Editor finden', () => {
  it('findet JUnit-Klassen, Methoden und @Nested', () => {
    const t = findTests('/p/src/test/java/io/x/y/FooTest.java', java)
    expect(t.map((x) => [x.line, x.run.className, x.run.method ?? null])).toEqual([
      [5, 'io.x.y.FooTest', null],
      [7, 'io.x.y.FooTest', 'addsUp'],
      [13, 'io.x.y.FooTest', 'many'],
      [16, 'io.x.y.FooTest$Inner', null],
      [17, 'io.x.y.FooTest$Inner', 'deep'],
    ])
  })

  it('findet describe/it in Vitest- und Jest-Dateien, nicht in normalen Dateien', () => {
    const ts =
      'describe(\'Rechner\', () => {\n  it.only("addiert", () => {})\n  test(`mit ${x}`, () => {})\n})'
    expect(findTests('/p/src/a.test.ts', ts).map((x) => [x.line, x.group, x.run.test])).toEqual([
      [1, true, 'Rechner'],
      [2, false, 'addiert'],
    ])
    expect(findTests('/p/src/a.ts', ts)).toEqual([])
  })

  it('findet pytest-Funktionen samt Klasse', () => {
    const py =
      'def test_a():\n    pass\n\nclass TestB:\n    def test_c(self):\n        pass\n\ndef test_d(): pass'
    expect(
      findTests('/p/tests/test_x.py', py).map((x) => [x.line, x.run.className ?? null, x.run.method ?? null]),
    ).toEqual([
      [1, null, 'test_a'],
      [4, 'TestB', null],
      [5, 'TestB', 'test_c'],
      [8, null, 'test_d'],
    ])
  })
})

describe('Testbefehl je Projekt', () => {
  const q = (s: string): string => `'${s}'`
  it('nimmt Maven mit Wrapper im Modulordner bzw. darüber', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'tests-'))
    try {
      mkdirSync(join(root, 'apps/backend/src/test/java'), { recursive: true })
      writeFileSync(join(root, 'mvnw'), '')
      writeFileSync(join(root, 'pom.xml'), '')
      writeFileSync(join(root, 'apps/backend/pom.xml'), '')
      const file = join(root, 'apps/backend/src/test/java/FooTest.java')
      const c = testCommand(root, file, { className: 'io.x.FooTest', method: 'addsUp' }, q)!
      expect(c.cwd).toBe(join(root, 'apps/backend'))
      expect(c.command).toBe(
        `'${join(root, 'mvnw')}' test -Dtest='FooTest#addsUp' -Dsurefire.failIfNoSpecifiedTests=false`,
      )
      expect(testCommand(root, file, { className: 'x; rm -rf /' }, q)).toBeNull()

      mkdirSync(join(root, 'web/src'), { recursive: true })
      writeFileSync(join(root, 'web/package.json'), '{"devDependencies":{"vitest":"4"}}')
      writeFileSync(join(root, 'pnpm-lock.yaml'), '')
      const v = testCommand(root, join(root, 'web/src/a.test.ts'), { test: 'addiert (x)' }, q)!
      expect(v.cwd).toBe(join(root, 'web'))
      expect(v.command).toBe("pnpm exec vitest run 'src/a.test.ts' -t 'addiert \\(x\\)'")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
