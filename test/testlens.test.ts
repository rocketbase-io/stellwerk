import { describe, expect, it } from 'vitest'
import { findTests } from '../src/renderer/src/editor/testLens'
import { testCommand } from '../src/main/files/tests'
import { shQuote } from '../src/shared/shell'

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
  const q = 'linux'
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
      // Pfade schreibt das System, auf dem der Test läuft: unter Windows enthalten sie `\\` und stehen dann in
      // Anführungszeichen. Geprüft wird hier der Aufbau des Befehls für eine POSIX-Shell.
      expect(c.command).toBe(
        `${shQuote(join(root, 'mvnw'))} test '-Dtest=FooTest#addsUp' -Dsurefire.failIfNoSpecifiedTests=false`,
      )
      expect(testCommand(root, file, { className: 'x; rm -rf /' }, q)).toBeNull()

      mkdirSync(join(root, 'web/src'), { recursive: true })
      writeFileSync(join(root, 'web/package.json'), '{"devDependencies":{"vitest":"4"}}')
      writeFileSync(join(root, 'pnpm-lock.yaml'), '')
      const v = testCommand(root, join(root, 'web/src/a.test.ts'), { test: 'addiert (x)' }, q)!
      expect(v.cwd).toBe(join(root, 'web'))
      expect(v.command).toBe(`pnpm exec vitest run ${shQuote(join('src', 'a.test.ts'))} -t 'addiert \\(x\\)'`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Builder im Projekt', () => {
  it('findet npm, Maven mit Wrapper, Gradle, Make und Cargo – auch in Unterordnern', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { readBuilders, makeTargets, justRecipes } = await import('../src/main/files/builders')
    const q = 'linux'
    expect(makeTargets('.PHONY: all\nall: build\nbuild:\n\tgo build\nVAR := 1\n%.o: %.c\n')).toEqual([
      'all',
      'build',
    ])
    expect(justRecipes('set shell := ["zsh"]\ntest arg="x":\n  echo\n@deploy:\n  echo\n')).toEqual([
      'test',
      'deploy',
    ])
    const root = mkdtempSync(join(tmpdir(), 'builders-'))
    try {
      writeFileSync(join(root, 'package.json'), '{"scripts":{"dev":"vite"}}')
      writeFileSync(join(root, 'pnpm-lock.yaml'), '')
      writeFileSync(join(root, 'mvnw'), '')
      mkdirSync(join(root, 'apps/backend'), { recursive: true })
      writeFileSync(join(root, 'apps/backend/pom.xml'), '<artifactId>spring-boot-starter-web</artifactId>')
      mkdirSync(join(root, 'tool'))
      writeFileSync(join(root, 'tool/Cargo.toml'), '')
      mkdirSync(join(root, 'node_modules/x'), { recursive: true })
      writeFileSync(join(root, 'node_modules/x/package.json'), '{}')
      const b = readBuilders(root, q)
      expect(b.map((x) => x.id)).toEqual(['npm:.', 'maven:apps/backend', 'cargo:tool'])
      expect(b[0].tasks[0]).toEqual({ name: 'dev', detail: 'vite', command: 'pnpm run dev' })
      const mvn = b[1].tasks.find((x) => x.name === 'spring-boot:run')
      expect(mvn?.command).toBe('../../mvnw spring-boot:run')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
