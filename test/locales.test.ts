import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { availableLanguages, isLanguageChoice, resolveLang, setLanguage, t } from '../src/shared/i18n'

const dir = join(__dirname, '../src/shared/locales')
type Node = { [key: string]: string | Node }
const load = (lang: string): Map<string, string> => {
  const out = new Map<string, string>()
  const walk = (node: Node, path: string): void => {
    for (const [k, v] of Object.entries(node))
      if (typeof v === 'string') out.set(path + k, v)
      else walk(v, `${path}${k}.`)
  }
  walk(JSON.parse(readFileSync(join(dir, `${lang}.json`), 'utf8')) as Node, '')
  return out
}

const langs = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -'.json'.length))
const en = load('en')

/** Schlüssel mit Mehrzahl: im Englischen stehen dafür `_one` und `_other`. */
const plural = new Set(
  [...en.keys()].filter((k) => k.endsWith('_other')).map((k) => k.slice(0, -'_other'.length)),
)
const base = (key: string): string => {
  const b = key.replace(/_(zero|one|two|few|many|other)$/, '')
  return plural.has(b) ? b : key
}
// `{{verb}}` ist `{{ok}}` in Kleinbuchstaben (Ordnerauswahl), je nach Satzbau passt das eine oder das andere.
const fields = (s: string): string[] =>
  [...new Set(s.match(/\{\{[^}]+\}\}|<\/?\w+\/?>|\$t\([^)]*\)/g))]
    .map((f) => (f === '{{verb}}' ? '{{ok}}' : f))
    .sort()

describe.each(langs.filter((l) => l !== 'en'))('Texte: %s', (lang) => {
  const texts = load(lang)

  it('hat dieselben Schlüssel wie Englisch', () => {
    const keys = (m: Map<string, string>): string[] => [...new Set([...m.keys()].map(base))].sort()
    expect(keys(texts)).toEqual(keys(en))
  })

  it('hat jede Form der Mehrzahl', () => {
    const forms = new Intl.PluralRules(lang).resolvedOptions().pluralCategories
    // `many` ergänzt `locales/index.ts` für romanische Sprachen; mit `few` (Polnisch, Russisch) ist es eine echte Form.
    const needed = forms.filter((f) => f !== 'many' || forms.includes('few'))
    const missing = [...plural].flatMap((k) => needed.map((f) => `${k}_${f}`)).filter((k) => !texts.has(k))
    expect(missing).toEqual([])
  })

  it('hat dieselben Platzhalter und keine leeren Texte', () => {
    const wrong: string[] = []
    for (const [k, v] of texts) {
      const ref = en.get(k) ?? en.get(`${base(k)}_other`) ?? ''
      const have = fields(v)
      const want = fields(ref)
      // Die Einzahl darf die Zahl ausschreiben („eine Datei“), im Englischen wie in der Übersetzung.
      const drop = base(k) !== k ? ['{{count}}'] : []
      const same =
        have.filter((f) => !drop.includes(f)).join() === want.filter((f) => !drop.includes(f)).join()
      if (!same || (!v.trim() && ref.trim())) wrong.push(`${k}: ${v}`)
    }
    expect(wrong).toEqual([])
  })
})

it('nennt im Text für Claude ein Schlüsselwort, das `claude/transcript.ts` erkennt', () => {
  for (const l of langs) expect(load(l).get('claude.context.rules'), l).toMatch(/(Absprache|Agreement):/)
})

describe('Sprache wählen', () => {
  afterAll(() => setLanguage('en'))

  it('findet jede Datei von selbst und lässt sie als Wahl zu', () => {
    expect(availableLanguages().sort()).toEqual([...langs].sort())
    for (const l of langs) expect(isLanguageChoice(l), l).toBe(true)
  })

  it('folgt der Systemsprache samt Region und Schrift', () => {
    const pick = (...l: string[]): string => resolveLang('system', l)
    expect(pick('de-AT')).toBe('de')
    expect(pick('es-MX', 'en-US')).toBe('es')
    expect(pick('pt-PT')).toBe('pt-BR')
    expect(pick('zh-Hans-CN')).toBe('zh-Hans')
    expect(pick('zh-CN')).toBe('zh-Hans')
    // Traditionelles Chinesisch gibt es nicht: lieber die nächste Sprache als die falsche Schrift.
    expect(pick('zh-Hant-TW', 'ja-JP')).toBe('ja')
    expect(pick('nl-NL')).toBe('en')
    expect(resolveLang('fr', ['de-DE'])).toBe('fr')
  })

  it('zeigt bei ganzen Millionen keinen englischen Text', () => {
    const key = [...plural][0]
    const [ns, ...rest] = key.split('.')
    const text = (count: number): string =>
      (t as unknown as (id: string, o: object) => string)(`${ns}:${rest.join('.')}`, { count })
    setLanguage('es')
    expect(text(1_000_000).replace('1000000', '5')).toBe(text(5))
  })
})
