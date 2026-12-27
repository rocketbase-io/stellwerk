import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readTextFile } from '../src/main/files/fs'
import { looksLikePdf, readPdf } from '../src/main/files/pdf'
import { isPdfPath } from '../src/shared/images'
import { findHits, hitParts } from '../src/shared/pdftext'
import { fitZoom, IMAGE_ZOOM_STEPS, zoomStep, ZOOM_STEPS } from '../src/shared/zoom'

describe('PDF im Editor', () => {
  it('erkennt PDF-Dateien an Endung und Kennung', () => {
    expect(['a/b.PDF', 'x.pdf'].every(isPdfPath)).toBe(true)
    expect(['pdf', '.pdf', 'a.pdf/b', 'a.pdf.txt'].some(isPdfPath)).toBe(false)
    expect(looksLikePdf(Buffer.from('%PDF-1.7\n'))).toBe(true)
    expect(looksLikePdf(Buffer.from('\n\n junk %PDF-1.4'))).toBe(true)
    expect(looksLikePdf(Buffer.from('<html>'))).toBe(false)
  })

  it('liest nur echte PDF und gibt sie dem Editor nie als Text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'stellwerk-pdf-'))
    try {
      await writeFile(join(dir, 'a.pdf'), '%PDF-1.4\nnur Text')
      await writeFile(join(dir, 'b.pdf'), 'kein PDF')
      await writeFile(join(dir, 'c.txt'), '%PDF-1.4\n')
      expect((await readPdf(join(dir, 'a.pdf')))?.length).toBe(17)
      expect(await readPdf(join(dir, 'a.pdf'), 10)).toBeNull()
      expect(await readPdf(join(dir, 'b.pdf'))).toBeNull()
      expect(await readPdf(join(dir, 'c.txt'))).toBeNull()
      expect(await readPdf(join(dir, 'fehlt.pdf'))).toBeNull()
      expect((await readTextFile(join(dir, 'a.pdf'))).kind).toBe('binary')
      expect((await readTextFile(join(dir, 'b.pdf'))).kind).toBe('text')
      expect((await readTextFile(join(dir, 'c.txt'))).kind).toBe('text')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('zoomt in Stufen und passt an die Breite an', () => {
    expect(zoomStep(100, 1)).toBe(110)
    expect(zoomStep(100, -1)).toBe(90)
    expect(zoomStep(88.3, 1)).toBe(90)
    expect(zoomStep(88.3, -1)).toBe(75)
    expect(zoomStep(400, 1)).toBe(400)
    expect(zoomStep(ZOOM_STEPS[0], -1)).toBe(ZOOM_STEPS[0])
    // A4 (595 pt) in 825 px Breite abzüglich Rand: genau 100 %.
    expect(fitZoom(595 * (96 / 72) + 32, 595)).toBeCloseTo(100)
    expect(fitZoom(5000, 595)).toBe(200)
    expect(fitZoom(0, 595)).toBe(100)
  })

  it('zoomt Bilder in eigenen Stufen', () => {
    expect(zoomStep(100, 1, IMAGE_ZOOM_STEPS)).toBe(150)
    expect(zoomStep(37.5, -1, IMAGE_ZOOM_STEPS)).toBe(25)
    expect(zoomStep(3200, 1, IMAGE_ZOOM_STEPS)).toBe(3200)
  })

  it('findet Text über Stücke und Zeilen hinweg und verteilt die Treffer auf die Stücke', () => {
    const text = { strs: ['Hallo We', 'lt, hallo', 'Welt'], eol: [false, true, false] }
    const hits = findHits(text, 'hallo  welt', 3)
    expect(hits).toEqual([
      { page: 3, start: 0, end: 10 },
      { page: 3, start: 12, end: 22 },
    ])
    expect(findHits(text, '  ', 0)).toEqual([])
    expect(findHits(text, 'fehlt', 0)).toEqual([])
    const parts = hitParts(text, hits, hits[1])
    expect(parts.get(0)).toEqual([{ from: 0, to: 8, current: false }])
    expect(parts.get(1)).toEqual([
      { from: 0, to: 2, current: false },
      { from: 4, to: 9, current: true },
    ])
    expect(parts.get(2)).toEqual([{ from: 0, to: 4, current: true }])
  })
})
