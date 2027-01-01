import type { Terminal } from '@xterm/xterm'
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search'
import { t } from '@shared/i18n'
import { isDark } from '../appearance'

// Suche in der Ausgabe eines Terminals (⌘F). Die Leiste hängt am Host des Terminals und zieht mit ihm um
// (Tab, Panel der Editor-Sicht, Startprofil, entferntes Terminal) – deshalb DOM statt React, wie der Link-Hinweis.

interface Search {
  addon: SearchAddon
  bar: HTMLDivElement
  input: HTMLInputElement
  count: HTMLSpanElement
  matchCase: boolean
}

const searches = new Map<string, Search>()

/** Farben der Treffer; xterm nimmt hier nur `#rrggbb`. */
const decorations = (): NonNullable<ISearchOptions['decorations']> =>
  isDark()
    ? {
        matchBackground: '#4d4419',
        matchOverviewRuler: '#4d4419',
        activeMatchBackground: '#8a6d00',
        activeMatchBorder: '#ffc531',
        activeMatchColorOverviewRuler: '#ffc531',
      }
    : {
        matchBackground: '#fbe9a7',
        matchOverviewRuler: '#fbe9a7',
        activeMatchBackground: '#ffc531',
        activeMatchBorder: '#946000',
        activeMatchColorOverviewRuler: '#946000',
      }

function button(label: string, text: string, click: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'term-search-btn'
  b.title = label
  b.setAttribute('aria-label', label)
  b.textContent = text
  b.addEventListener('click', click)
  return b
}

function build(id: string, term: Terminal): Search {
  const addon = new SearchAddon()
  term.loadAddon(addon)
  const bar = document.createElement('div')
  bar.className = 'term-search'
  bar.hidden = true
  const input = document.createElement('input')
  input.type = 'text'
  input.spellcheck = false
  input.placeholder = t('shell:termSearch.placeholder')
  const count = document.createElement('span')
  count.className = 'term-search-count'
  const s: Search = { addon, bar, input, count, matchCase: false }

  const find = (dir: 'prev' | 'next', incremental = false): void => {
    const text = input.value
    if (!text) {
      addon.clearDecorations()
      count.textContent = ''
      return
    }
    const opts: ISearchOptions = { caseSensitive: s.matchCase, incremental, decorations: decorations() }
    if (dir === 'next') addon.findNext(text, opts)
    else addon.findPrevious(text, opts)
  }
  addon.onDidChangeResults(({ resultIndex, resultCount }) => {
    bar.classList.toggle('none', !!input.value && resultCount === 0)
    if (!input.value) count.textContent = ''
    else if (resultCount === 0) count.textContent = t('shell:termSearch.none')
    else count.textContent = resultIndex < 0 ? String(resultCount) : `${resultIndex + 1}/${resultCount}`
  })

  const caseBtn = button(t('shell:termSearch.matchCase'), 'Aa', () => {
    s.matchCase = !s.matchCase
    caseBtn.classList.toggle('on', s.matchCase)
    find('prev', true)
    input.focus()
  })
  const close = (): void => closeSearch(id, term)
  bar.append(
    input,
    count,
    caseBtn,
    // Das Neueste steht unten: Enter sucht nach oben, wie im Terminal von VS Code.
    button(t('shell:termSearch.previous'), '↑', () => find('prev')),
    button(t('shell:termSearch.next'), '↓', () => find('next')),
    button(t('shell:termSearch.close'), '×', close),
  )
  input.addEventListener('input', () => find('prev', true))
  bar.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      find(e.shiftKey ? 'next' : 'prev')
    } else if (e.key.toLowerCase() === 'f' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      input.select()
    }
  })
  // Sonst holte der Klick den Fokus zurück ins Terminal (`TerminalView`).
  bar.addEventListener('mousedown', (e) => e.stopPropagation())
  searches.set(id, s)
  return s
}

/** Suchleiste zeigen; markierter Text einer Zeile wird zum Suchwort. */
export function openSearch(id: string, term: Terminal, host: HTMLElement): void {
  const s = searches.get(id) ?? build(id, term)
  if (s.bar.parentElement !== host) host.appendChild(s.bar)
  s.bar.hidden = false
  const picked = term.getSelection()
  if (picked && !picked.includes('\n')) {
    s.input.value = picked
    s.input.dispatchEvent(new Event('input'))
  }
  s.input.focus()
  s.input.select()
}

export function closeSearch(id: string, term: Terminal): void {
  const s = searches.get(id)
  if (!s || s.bar.hidden) return
  s.bar.hidden = true
  s.addon.clearDecorations()
  term.focus()
}

export function disposeSearch(id: string): void {
  searches.get(id)?.bar.remove()
  searches.delete(id)
}
