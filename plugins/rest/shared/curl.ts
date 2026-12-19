import type { Prepared } from './request'
import { emptyRequest, METHODS, paramsFromUrl, type Method, type RestRequest } from './request'

// cURL einfügen und kopieren („Copy as cURL“ aus den Entwicklerwerkzeugen des Browsers, Beispiele aus Dokumentationen).

/** Zerlegt eine Shell-Zeile: Anführungszeichen, `$'…'`, Zeilenfortsetzung. Führt nichts aus. */
export function words(line: string): string[] {
  const out: string[] = []
  let cur: string | null = null
  const s = line.replace(/\\\r?\n/g, ' ')
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]
    if (/\s/.test(c)) {
      if (cur !== null) out.push(cur)
      cur = null
    } else if (c === "'" || (c === '$' && s[i + 1] === "'")) {
      const ansi = c === '$'
      if (ansi) i += 1
      let part = ''
      for (i += 1; i < s.length && s[i] !== "'"; i += 1) {
        if (ansi && s[i] === '\\') {
          i += 1
          const u = /^u([0-9a-fA-F]{4})/.exec(s.slice(i, i + 5))
          if (u) {
            part += String.fromCharCode(parseInt(u[1], 16))
            i += 4
          } else part += ({ n: '\n', r: '\r', t: '\t' } as Record<string, string>)[s[i]] ?? s[i]
        } else part += s[i]
      }
      cur = (cur ?? '') + part
    } else if (c === '"') {
      let part = ''
      for (i += 1; i < s.length && s[i] !== '"'; i += 1)
        part += s[i] === '\\' && /["\\$`]/.test(s[i + 1] ?? '') ? s[(i += 1)] : s[i]
      cur = (cur ?? '') + part
    } else cur = (cur ?? '') + (c === '\\' ? (s[(i += 1)] ?? '') : c)
  }
  if (cur !== null) out.push(cur)
  return out
}

export const isCurl = (text: string): boolean => /^\s*\$?\s*curl\s/.test(text)

/** Optionen mit Wert, die hier nichts ändern: der Wert darf nicht als Adresse gelten. */
const IGNORED = new Set(
  '-o --output -w --write-out -m --max-time --connect-timeout -x --proxy --cacert -E --cert --key --retry -c --cookie-jar --resolve'.split(
    ' ',
  ),
)

export function parseCurl(text: string): RestRequest | null {
  const args = words(text.replace(/^\s*\$\s+/, ''))
  if (args.shift() !== 'curl') return null
  const r = emptyRequest('')
  r.auth = 'none'
  let method: string | null = null
  const data: string[] = []
  let asQuery = false
  for (let i = 0; i < args.length; i += 1) {
    let a = args[i]
    let inline: string | null = null
    const long = /^(--[\w-]+)=(.*)$/s.exec(a)
    const short = /^(-[XHdFubAe])(.+)$/s.exec(a)
    if (long) [, a, inline] = long
    else if (short) [, a, inline] = short
    const value = (): string => inline ?? args[(i += 1)] ?? ''
    if (a === '-X' || a === '--request') method = value().toLowerCase()
    else if (a === '-H' || a === '--header') {
      const h = value()
      const at = h.indexOf(':')
      if (at > 0)
        r.headers.push({ name: h.slice(0, at).trim(), value: h.slice(at + 1).trim(), enabled: true })
    } else if (/^(-d|--data|--data-raw|--data-binary|--data-ascii|--json)$/.test(a)) {
      data.push(value())
      if (a === '--json') r.headers.push({ name: 'Content-Type', value: 'application/json', enabled: true })
    } else if (a === '--data-urlencode') {
      const v = value()
      const at = v.indexOf('=')
      data.push(at < 0 ? encodeURIComponent(v) : `${v.slice(0, at)}=${encodeURIComponent(v.slice(at + 1))}`)
    } else if (a === '-F' || a === '--form') {
      const v = value()
      const at = v.indexOf('=')
      const content = v.slice(at + 1)
      r.multipart.push({
        name: v.slice(0, at),
        value: content.startsWith('@') ? `@file(${content.slice(1)})` : content,
        enabled: true,
      })
    } else if (a === '-u' || a === '--user') {
      const [username, ...rest] = value().split(':')
      r.auth = 'basic'
      r.authFields = { username, password: rest.join(':') }
    } else if (a === '-A' || a === '--user-agent')
      r.headers.push({ name: 'User-Agent', value: value(), enabled: true })
    else if (a === '-e' || a === '--referer')
      r.headers.push({ name: 'Referer', value: value(), enabled: true })
    else if (a === '-b' || a === '--cookie') r.headers.push({ name: 'Cookie', value: value(), enabled: true })
    else if (a === '-G' || a === '--get') asQuery = true
    else if (a === '-I' || a === '--head') method ??= 'head'
    else if (a === '--url') r.url = value()
    else if (IGNORED.has(a)) value()
    else if (!a.startsWith('-') && !r.url) r.url = a
  }
  if (!r.url) return null
  if (asQuery && data.length) r.url += (r.url.includes('?') ? '&' : '?') + data.splice(0).join('&')
  const bearer = r.headers.find((h) => /^authorization$/i.test(h.name) && /^Bearer\s+/i.test(h.value))
  if (bearer) {
    r.auth = 'bearer'
    r.authFields = { token: bearer.value.replace(/^Bearer\s+/i, '') }
    r.headers = r.headers.filter((h) => h !== bearer)
  }
  if (data.length) {
    const body = data.join('&')
    const type = r.headers.find((h) => /^content-type$/i.test(h.name))?.value ?? ''
    if (/json/i.test(type) || /^\s*[{[]/.test(body)) {
      r.body = 'json'
      r.texts.json = pretty(body)
    } else if (/xml/i.test(type)) {
      r.body = 'xml'
      r.texts.xml = body
    } else if (!type || /urlencoded/i.test(type)) {
      r.body = 'formUrlEncoded'
      r.form = [...new URLSearchParams(body)].map(([name, v]) => ({ name, value: v, enabled: true }))
    } else {
      r.body = 'text'
      r.texts.text = body
    }
  } else if (r.multipart.length) r.body = 'multipartForm'
  const guess = r.body === 'none' ? 'get' : 'post'
  r.method = (METHODS as readonly string[]).includes(method ?? '') ? (method as Method) : guess
  Object.assign(r, paramsFromUrl(r.url, [], []))
  return r
}

export function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export function toCurl(p: Prepared): string {
  const parts = [`curl -X ${p.method} ${quote(p.url)}`]
  for (const [k, v] of p.headers) parts.push(`-H ${quote(`${k}: ${v}`)}`)
  if (typeof p.body === 'string') parts.push(`--data-raw ${quote(p.body)}`)
  else if (p.body)
    for (const f of p.body)
      parts.push(`-F ${quote(`${f.name}=${f.file ? '@' : ''}${f.value}${f.type ? `;type=${f.type}` : ''}`)}`)
  return parts.join(' \\\n  ')
}
