import { describe, expect, it } from 'vitest'
import { MAX_PINS, normalizePins } from '../src/main/store'
import { isLoginPage, pinTarget, toAddress } from '../src/shared/types'

describe('normalizePins', () => {
  it('behält nur http(s)-Links, ohne Doppelte, mit Titel', () => {
    expect(
      normalizePins([
        { url: 'https://claude.ai/artifact/abc', title: ' Kanalfluss ' },
        { url: 'https://claude.ai/artifact/abc', title: 'doppelt' },
        { url: 'http://localhost:3000/x' },
        { url: 'javascript:alert(1)', title: 'nein' },
        { url: 'file:///etc/passwd' },
        'kaputt',
        null,
      ]),
    ).toEqual([
      { url: 'https://claude.ai/artifact/abc', title: 'Kanalfluss' },
      { url: 'http://localhost:3000/x', title: 'http://localhost:3000/x' },
    ])
  })

  it('ist begrenzt und verträgt fehlende Werte', () => {
    expect(normalizePins(undefined)).toEqual([])
    const many = Array.from({ length: MAX_PINS + 5 }, (_, i) => ({
      url: `https://x.dev/${i}`,
      title: `${i}`,
    }))
    expect(normalizePins(many)).toHaveLength(MAX_PINS)
  })
})

describe('pinTarget', () => {
  it('nimmt Adresse und Titel der Seite', () => {
    expect(
      pinTarget({
        url: 'https://claude.ai/artifact/x',
        requested: 'https://claude.ai/artifact/x',
        title: 'Board',
      }),
    ).toEqual({ url: 'https://claude.ai/artifact/x', title: 'Board' })
  })

  it('übernimmt keinen Titel einer Anmeldeseite unter derselben Adresse', () => {
    expect(
      pinTarget({
        url: 'https://claude.ai/artifact/x',
        requested: 'https://claude.ai/artifact/x',
        title: 'Anmeldung – Claude',
      }),
    ).toEqual({ url: 'https://claude.ai/artifact/x', title: 'https://claude.ai/artifact/x' })
  })

  it('heftet nach einer Umleitung zur Anmeldung die ursprüngliche Adresse an', () => {
    expect(
      pinTarget({
        url: 'https://claude.ai/login?returnTo=%2Fartifact%2Fx',
        requested: 'https://claude.ai/artifact/x',
        title: 'Claude',
      }),
    ).toEqual({ url: 'https://claude.ai/artifact/x', title: 'https://claude.ai/artifact/x' })
  })

  it('erkennt normale Seiten nicht als Anmeldung', () => {
    expect(isLoginPage('https://example.com/blog/logging-in-rust', 'Logging in Rust')).toBe(false)
    expect(isLoginPage('https://example.com/auth/callback', '')).toBe(true)
    expect(isLoginPage('https://github.com/login', 'Sign in to GitHub')).toBe(true)
  })
})

describe('toAddress', () => {
  it('macht aus Eingaben Adressen oder eine Suche', () => {
    expect(toAddress('  ')).toBeNull()
    expect(toAddress('https://claude.ai/artifact/x')).toBe('https://claude.ai/artifact/x')
    expect(toAddress('claude.ai/artifact/x')).toBe('https://claude.ai/artifact/x')
    expect(toAddress('localhost:3000/sales')).toBe('http://localhost:3000/sales')
    expect(toAddress('192.168.1.5:8080')).toBe('http://192.168.1.5:8080')
    expect(toAddress('file:///etc/passwd')).toBeNull()
    expect(toAddress('javascript:alert(1)')).toBe('https://www.google.com/search?q=javascript%3Aalert(1)')
    expect(toAddress('wie spät ist es')).toBe('https://www.google.com/search?q=wie%20sp%C3%A4t%20ist%20es')
  })
})
