// Markdown → HTML für die Vorschau (GitHub-Dialekt). Das Ergebnis ist ungefiltert; `MarkdownView.tsx` säubert es.
import { Marked } from 'marked'

/** Sprungmarke wie auf GitHub: klein, Leerzeichen zu Strichen, ohne Satzzeichen. */
export const slug = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')

const escape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Kopf mit YAML (`---`) als eigener Block statt als Linie und Überschrift. */
export function splitFrontMatter(text: string): { front: string | null; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)
  return m ? { front: m[1], body: text.slice(m[0].length) } : { front: null, body: text }
}

export function renderMarkdown(text: string): string {
  const { front, body } = splitFrontMatter(text)
  const seen = new Map<string, number>()
  const marked = new Marked({
    gfm: true,
    async: false,
    renderer: {
      heading({ tokens, depth, text: raw }) {
        const base = slug(raw.replace(/[*_`]/g, ''))
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        const id = n ? `${base}-${n}` : base
        return `<h${depth} id="md-${escape(id)}">${this.parser.parseInline(tokens)}</h${depth}>\n`
      },
      code({ text: code, lang }) {
        const name = /^[\w+#.-]+/.exec(lang ?? '')?.[0] ?? ''
        return `<pre data-lang="${escape(name)}"><code>${escape(code)}</code></pre>\n`
      },
    },
  })
  const html = marked.parse(body) as string
  return front === null ? html : `<pre data-lang="yaml"><code>${escape(front)}</code></pre>\n${html}`
}

/** Ziel eines Verweises relativ zur Datei: Pfad im Projekt; null = keine Datei des Projekts. */
export function resolveRelative(from: string, href: string): string | null {
  const raw = href.replace(/[?#].*$/, '')
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null
  let path: string
  try {
    path = decodeURIComponent(raw)
  } catch {
    path = raw
  }
  const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const p of path.split('/')) {
    if (p === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (p && p !== '.') parts.push(p)
  }
  return parts.join('/') || null
}
