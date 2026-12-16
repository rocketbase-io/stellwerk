import { API_VERSION } from '@shared/plugin-api'
import {
  PLUGIN_ICONS,
  type ManifestLanguageServer,
  type ManifestSetting,
  type ManifestView,
  type PluginIcon,
  type PluginManifest,
} from '@shared/plugins'

export const MANIFEST_NAME = 'stellwerk.plugin.json'

const ID = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/
const PART = /^[a-z0-9][a-z0-9-]{0,40}$/
const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*$/
const PROGRAM = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,40}$/
const PERMISSION = /^(project:read|tabs:read|terminal:create|secrets|exec:[a-zA-Z0-9][a-zA-Z0-9._+-]{0,40})$/
const LANG = /^[a-z0-9][a-z0-9.+#-]{0,40}$/

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 50) : [])

/** Relativer Pfad im Plugin-Ordner ohne `..` (Symlinks prüft `resolveInside` beim Zugriff). */
const relPath = (v: unknown): string | null => {
  const p = str(v)
  return p && !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..') ? p : null
}

export interface ParsedManifest {
  manifest: PluginManifest | null
  /** Grund, falls unbrauchbar (englisch, für Plugin-Autoren). */
  error: string | null
  /** Ignorierte Teile. */
  warnings: string[]
}

/** Prüft ein Manifest. Fehler im Kopf machen es unbrauchbar, fehlerhafte Beiträge werden nur ausgelassen. */
export function parseManifest(raw: unknown): ParsedManifest {
  const fail = (error: string): ParsedManifest => ({ manifest: null, error, warnings: [] })
  if (!isObj(raw)) return fail(`${MANIFEST_NAME} is not a JSON object`)
  if (typeof raw.id !== 'string' || !ID.test(raw.id) || raw.id.length > 80)
    return fail('"id" must look like "publisher.name" (a-z, 0-9, -)')
  if (raw.apiVersion !== API_VERSION)
    return fail(
      `needs plugin API ${JSON.stringify(raw.apiVersion) ?? '?'}, this stellwerk has ${API_VERSION}`,
    )
  const version = str(raw.version, 40)
  if (!/^\d+\.\d+\.\d+/.test(version)) return fail('"version" must look like "1.0.0"')
  const main = raw.main === undefined ? null : relPath(raw.main)
  if (raw.main !== undefined && !main) return fail('"main" must be a file inside the plugin')

  const warnings: string[] = []
  const permissions: string[] = []
  for (const p of list(raw.permissions)) {
    // Ein unbekanntes Recht still zu ignorieren, hieße: der Nutzer erfährt nicht, was das Plugin will.
    if (typeof p !== 'string' || !PERMISSION.test(p))
      return fail(`unknown permission ${JSON.stringify(p) ?? '?'}`)
    if (!permissions.includes(p)) permissions.push(p)
  }

  const c = isObj(raw.contributes) ? raw.contributes : {}
  const each = <T extends { id: string } | { key: string }>(
    name: string,
    parse: (o: Obj) => T | string,
  ): T[] => {
    const out: T[] = []
    const keyOf = (x: T): string => ('id' in x ? x.id : x.key)
    list(c[name]).forEach((x, i) => {
      const r = isObj(x) ? parse(x) : 'not an object'
      if (typeof r === 'string') warnings.push(`${name}[${i}]: ${r}`)
      else if (out.some((o) => keyOf(o) === keyOf(r))) warnings.push(`${name}[${i}]: duplicate`)
      else out.push(r)
    })
    return out
  }

  const views = each('views', (o): ManifestView | string => {
    if (typeof o.id !== 'string' || !PART.test(o.id)) return 'invalid "id"'
    if (o.type !== 'list' && o.type !== 'webview' && o.type !== 'url')
      return '"type" must be list, webview or url'
    const entry = relPath(o.entry)
    const url = str(o.url, 500)
    const hosts = list(o.hosts).filter((h): h is string => typeof h === 'string' && HOST.test(h))
    if (o.type !== 'url' && !main) return 'needs "main"'
    if (o.type === 'webview' && !entry) return 'needs "entry", an HTML file inside the plugin'
    if (o.type === 'url') {
      if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/]|\{settings\.)/.test(url))
        return '"url" must start with https:// or a setting'
      if (url.includes('{project.') && !permissions.includes('project:read'))
        return 'project values in "url" need the permission project:read'
    }
    const when = isObj(o.when) ? o.when : {}
    const remoteHosts = list(when.remoteHosts).filter(
      (h): h is string => typeof h === 'string' && HOST.test(h),
    )
    const icon = (PLUGIN_ICONS as readonly unknown[]).includes(o.icon) ? (o.icon as PluginIcon) : 'plug'
    return {
      id: o.id,
      type: o.type,
      scope: o.scope === 'app' ? 'app' : 'project',
      title: str(o.title, 60) || o.id,
      icon,
      remoteHosts: remoteHosts.length ? remoteHosts : null,
      entry: o.type === 'webview' ? entry : null,
      url: o.type === 'url' ? url : null,
      hosts,
    }
  })

  const settings = each('settings', (o): ManifestSetting | string => {
    if (typeof o.key !== 'string' || !KEY.test(o.key)) return 'invalid "key"'
    const type = (['string', 'number', 'boolean', 'select', 'secret'] as const).find((x) => x === o.type)
    if (!type) return 'unknown "type"'
    if (type === 'secret' && !permissions.includes('secrets')) return 'needs the permission secrets'
    const options = list(o.options).flatMap((x) =>
      isObj(x) && typeof x.value === 'string'
        ? [{ value: x.value, label: str(x.label, 80) || x.value }]
        : typeof x === 'string'
          ? [{ value: x, label: x }]
          : [],
    )
    if (type === 'select' && !options.length) return 'needs "options"'
    const fallback = { string: '', number: 0, boolean: false, select: options[0]?.value ?? '', secret: '' }[
      type
    ]
    const ok =
      type !== 'secret' &&
      typeof o.default === typeof fallback &&
      (type !== 'select' || options.some((x) => x.value === o.default))
    return {
      key: o.key,
      type,
      title: str(o.title, 80) || o.key,
      description: str(o.description, 300),
      default: ok ? (o.default as string | number | boolean) : fallback,
      options,
    }
  })

  const commands = each('commands', (o) => {
    if (typeof o.id !== 'string' || !PART.test(o.id)) return 'invalid "id"'
    if (!main) return 'needs "main"'
    return { id: o.id, title: str(o.title, 80) || o.id }
  })
  const statusItems = each('statusItems', (o) => {
    if (typeof o.id !== 'string' || !PART.test(o.id)) return 'invalid "id"'
    if (!main) return 'needs "main"'
    return { id: o.id, view: views.some((v) => v.id === o.view) ? (o.view as string) : null }
  })

  // Sprachserver: nur Programme, denen der Nutzer über `exec:<programm>` zustimmt.
  const languageServers = each('languageServers', (o): ManifestLanguageServer | string => {
    if (typeof o.id !== 'string' || !PART.test(o.id)) return 'invalid "id"'
    const command = str(o.command, 60)
    if (!PROGRAM.test(command)) return '"command" must be a program name (found in PATH)'
    if (!permissions.includes(`exec:${command}`)) return `needs the permission exec:${command}`
    const languages = list(o.languages).filter((x): x is string => typeof x === 'string' && LANG.test(x))
    if (!languages.length) return 'needs "languages"'
    const strings = (v: unknown, re: RegExp): string[] =>
      list(v).filter((x): x is string => typeof x === 'string' && re.test(x))
    return {
      id: o.id,
      name: str(o.name, 40) || o.id,
      languages,
      extensions: strings(o.extensions, /^\.[\w.+-]{1,20}$/),
      filenames: strings(o.filenames, /^[\w.+-]{1,60}$/),
      command,
      args: list(o.args)
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.slice(0, 200))
        .slice(0, 40),
      rootPatterns: strings(o.rootPatterns, /^[\w.+-]{1,60}$/),
      settings: isObj(o.settings) ? o.settings : {},
      initializationOptions: isObj(o.initializationOptions) ? o.initializationOptions : undefined,
    }
  })

  const homepage = str(raw.homepage, 300)
  return {
    manifest: {
      id: raw.id,
      version,
      name: str(raw.name, 60) || raw.id,
      description: str(raw.description, 300),
      author: str(raw.author, 80),
      homepage: /^https:\/\//.test(homepage) ? homepage : null,
      main,
      activation: raw.activation === 'startup' ? 'startup' : 'lazy',
      permissions,
      views,
      commands,
      statusItems,
      settings,
      themes: list(c.themes),
      languageServers,
    },
    error: null,
    warnings,
  }
}

/** `%schlüssel%` in Titeln durch Texte des Plugins ersetzen. */
export function localize(m: PluginManifest, texts: Record<string, string>): PluginManifest {
  const tr = (v: string): string => v.replace(/^%([\w.-]+)%$/, (all, k: string) => texts[k] ?? all)
  return {
    ...m,
    name: tr(m.name),
    description: tr(m.description),
    views: m.views.map((v) => ({ ...v, title: tr(v.title) })),
    commands: m.commands.map((x) => ({ ...x, title: tr(x.title) })),
    settings: m.settings.map((x) => ({
      ...x,
      title: tr(x.title),
      description: tr(x.description),
      options: x.options.map((o) => ({ ...o, label: tr(o.label) })),
    })),
  }
}

/** Gespeicherter Wert einer Einstellung, sonst der Standard. */
export function settingValue(s: ManifestSetting, raw: unknown): string | number | boolean {
  if (typeof raw !== typeof s.default) return s.default
  if (s.type === 'select' && !s.options.some((o) => o.value === raw)) return s.default
  if (typeof raw === 'number' && !Number.isFinite(raw)) return s.default
  return typeof raw === 'string' ? raw.slice(0, 2000) : (raw as number | boolean)
}

export const hostMatches = (host: string, patterns: string[]): boolean =>
  patterns.some((p) => (p.startsWith('*.') ? host.endsWith(p.slice(1)) : host === p))

/**
 * Adresse einer `url`-Ansicht. Werte werden kodiert, nur eine Basisadresse am Anfang (`{settings.baseUrl}/…`) nicht;
 * deren Host ist dann erlaubt. null = keine brauchbare Adresse (z. B. Einstellung noch leer).
 */
export function resolveViewUrl(
  view: Pick<ManifestView, 'url' | 'hosts'>,
  settings: Record<string, unknown>,
  project: Record<string, string | null> | null,
): { url: string; hosts: string[] } | null {
  if (!view.url) return null
  let missing = false
  const text = view.url.replace(/\{(settings|project)\.(\w+)\}/g, (_all, kind: string, key: string, at) => {
    const v = kind === 'settings' ? settings[key] : project?.[key]
    if (v === undefined || v === null || v === '') {
      missing = true
      return ''
    }
    return at === 0 ? String(v).replace(/\/+$/, '') : encodeURIComponent(String(v))
  })
  if (missing) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  const local = url.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)
  if ((url.protocol !== 'https:' && !local) || url.username || url.password) return null
  return { url: url.href, hosts: [...view.hosts, url.hostname] }
}
