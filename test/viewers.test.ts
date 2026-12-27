import { describe, expect, it } from 'vitest'
import { cellNumber, detectDelimiter, parseCsv, sortRows } from '../src/shared/csv'
import { guardLinks, parsePreviewUrl, PREVIEW_CSP, previewType, previewUrl } from '../src/shared/preview'

describe('CSV als Tabelle', () => {
  it('erkennt das Trennzeichen', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toBe(',')
    expect(detectDelimiter('Name;Preis\n"Müller, Hans";1,50\nB;2,00\n')).toBe(';')
    expect(detectDelimiter('a\tb\n1\t2\n')).toBe('\t')
    expect(detectDelimiter('a|b\n1|2')).toBe('|')
    expect(detectDelimiter('a,b', 'x.TSV')).toBe('\t')
    expect(detectDelimiter('')).toBe(',')
  })

  it('liest Anführungszeichen, Umbrüche im Feld, CRLF und BOM', () => {
    const t = parseCsv('\ufeffa,b\r\n"x, y","sagt ""hi""\nund geht"\r\n\r\n1,\n')
    expect(t.header).toEqual(['a', 'b'])
    expect(t.rows).toEqual([
      ['x, y', 'sagt "hi"\nund geht'],
      ['1', ''],
    ])
    expect(t.columns).toBe(2)
    expect(parseCsv('').columns).toBe(0)
    expect(parseCsv('nur,kopf').rows).toEqual([])
    expect(parseCsv('a,b\n1,2,3').columns).toBe(3)
  })

  it('sortiert Zahlen als Zahlen, Leeres ans Ende', () => {
    expect(cellNumber('1.234,5')).toBe(1234.5)
    expect(cellNumber('1,234.5')).toBe(1234.5)
    expect(cellNumber('-3')).toBe(-3)
    expect(cellNumber('12 %')).toBe(12)
    expect(cellNumber('2026-12-25')).toBeNaN()
    expect(cellNumber('abc')).toBeNaN()
    const rows = [['10'], ['9'], [''], ['b'], ['a'], ['2,5']]
    expect(sortRows(rows, 0, 1).map((r) => r[0])).toEqual(['2,5', '9', '10', 'a', 'b', ''])
    expect(sortRows(rows, 0, -1).map((r) => r[0])).toEqual(['10', '9', '2,5', 'b', 'a', ''])
    expect(sortRows([['x'], ['y', '1']], 1, 1)).toEqual([['y', '1'], ['x']])
  })
})

describe('HTML-Vorschau', () => {
  it('baut und liest Adressen des Projekts', () => {
    const url = previewUrl('G1', 'docs/Über uns/index.html', 3)
    expect(url).toBe('stellwerk-preview://g1/docs/%C3%9Cber%20uns/index.html?v=3')
    expect(parsePreviewUrl(url)).toEqual({ group: 'g1', rel: 'docs/Über uns/index.html' })
    expect(parsePreviewUrl('stellwerk-preview://g1/')).toEqual({ group: 'g1', rel: 'index.html' })
    expect(parsePreviewUrl('stellwerk-preview://g1/site/')).toEqual({ group: 'g1', rel: 'site/index.html' })
    expect(parsePreviewUrl('https://example.com/a.html')).toBeNull()
    expect(parsePreviewUrl('kein url')).toBeNull()
  })

  it('kennt die Dateitypen und lässt nichts ins Netz', () => {
    expect(previewType('a/b.HTML')).toBe('text/html; charset=utf-8')
    expect(previewType('x.wasm')).toBe('application/wasm')
    expect(previewType('ohne')).toBe('application/octet-stream')
    expect(PREVIEW_CSP).not.toMatch(/https?:|\*/)
    expect(PREVIEW_CSP).toContain("form-action 'none'")
    expect(guardLinks('<!doctype html><html lang="de"><head><title>x</title>')).toMatch(
      /^<!doctype html><html lang="de"><head><script>.*<\/script><title>x/,
    )
    expect(guardLinks('<html><body>')).toMatch(/^<html><script>/)
    expect(guardLinks('<p>Bruchstück</p>')).toMatch(/^<script>.*<\/script><p>/)
    expect(guardLinks('<!DOCTYPE html>\n<p>ohne Kopf</p>')).toBe('<!DOCTYPE html>\n<p>ohne Kopf</p>')
  })
})
