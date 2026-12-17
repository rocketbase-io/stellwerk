import { useEffect, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import { isImagePath } from '@shared/images'
import { monaco } from './monaco'
import { useModelText } from './ImageView'
import { renderMarkdown, resolveRelative } from './markdown'
import { openFile } from './state'

/** Sprachname im Codeblock → Monaco-Sprache (Kurzformen wie `ts`, `sh` stehen als Endung oder Alias dort). */
function languageOf(name: string): string | null {
  const n = name.toLowerCase()
  if (!n) return null
  const hit = monaco.languages
    .getLanguages()
    .find(
      (l) => l.id === n || l.extensions?.includes(`.${n}`) || l.aliases?.some((a) => a.toLowerCase() === n),
    )
  return hit?.id ?? null
}

/**
 * Vorschau einer Markdown-Datei aus dem Text im Editor. HTML darin wird gesäubert (kein Skript, kein Stil); Bilder
 * kommen nur aus dem Projekt – die CSP lädt nichts aus dem Netz nach, dort steht stattdessen der Bildtext.
 */
export function MarkdownView({
  groupId,
  path,
  model,
}: {
  groupId: string
  path: string
  model: monaco.editor.ITextModel
}): React.JSX.Element {
  const text = useModelText(model)
  const ref = useRef<HTMLDivElement>(null)
  /** Schon geladene Bilder: beim Tippen sonst jedes Mal neu (flackert). */
  const images = useRef(new Map<string, string>())
  const html = useMemo(() => {
    const clean = DOMPurify.sanitize(renderMarkdown(text), {
      FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed', 'video', 'audio'],
      FORBID_ATTR: ['style', 'srcset'],
    })
    // `src` gleich beiseitelegen, sonst fragt der Browser die relativen Adressen bei der App an.
    const doc = new DOMParser().parseFromString(clean, 'text/html')
    for (const img of doc.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? ''
      if (src.startsWith('data:')) continue
      img.removeAttribute('src')
      const rel = resolveRelative(path, src)
      if (rel && isImagePath(rel)) img.dataset.file = rel
      else
        img.replaceWith(
          Object.assign(doc.createElement('span'), { className: 'md-noimg', textContent: img.alt || src }),
        )
    }
    return doc.body.innerHTML
  }, [text, path])

  useEffect(() => {
    const box = ref.current!
    let gone = false
    for (const img of box.querySelectorAll<HTMLImageElement>('img[data-file]')) {
      const file = img.dataset.file!
      const known = images.current.get(file)
      if (known) {
        img.src = known
        continue
      }
      void window.stellwerk
        .filesImage(groupId, file)
        .catch(() => null)
        .then((r) => {
          if (gone || !r) return
          images.current.set(file, r.src)
          img.src = r.src
        })
    }
    for (const pre of box.querySelectorAll<HTMLPreElement>('pre[data-lang]')) {
      const lang = languageOf(pre.dataset.lang ?? '')
      const code = pre.querySelector('code')
      if (!lang || !code) continue
      void monaco.editor.colorize(code.textContent ?? '', lang, { tabSize: 2 }).then((out) => {
        if (!gone) code.innerHTML = out
      })
    }
    return () => {
      gone = true
    }
  }, [html, groupId])

  const onClick = (e: React.MouseEvent): void => {
    const a = e.target instanceof Element ? e.target.closest('a') : null
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (href.startsWith('#')) {
      let id = href.slice(1)
      try {
        id = decodeURIComponent(id)
      } catch {
        // unverändert suchen
      }
      ref.current?.querySelector(`[id="${CSS.escape(`md-${id.toLowerCase()}`)}"]`)?.scrollIntoView()
    } else if (/^(https?|mailto):/i.test(href)) window.stellwerk.openExternal(href)
    else {
      const file = resolveRelative(path, href)
      if (file) openFile(groupId, file)
    }
  }

  return (
    <div className="md-view" onClick={onClick}>
      <div ref={ref} className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )
}
