// Plugins aus Sicht von Main und Renderer: Manifest und was die Oberfläche über Plugins weiß.
// Die Schnittstelle für Plugin-Autoren steht in `plugin-api.ts`.

import type { ItemStatus } from './plugin-api'

export type PluginViewType = 'list' | 'webview' | 'url'
/** `project` = Umschalter der Gruppe, `app` = Eintrag in der Seitenleiste. */
export type PluginViewScope = 'project' | 'app'

export const PLUGIN_ICONS = ['plug', 'ci', 'server', 'chart', 'ticket', 'list', 'globe'] as const
export type PluginIcon = (typeof PLUGIN_ICONS)[number]

export interface ManifestView {
  id: string
  type: PluginViewType
  scope: PluginViewScope
  title: string
  icon: PluginIcon
  /** Nur in Projekten mit einem Remote auf einem dieser Hosts. */
  remoteHosts: string[] | null
  /** `webview`: HTML-Datei im Plugin. */
  entry: string | null
  /** `url`: Adresse mit Platzhaltern wie `{settings.baseUrl}` oder `{project.name}`. */
  url: string | null
  /** `url`: erlaubte Hosts (`*.example.com` möglich), alles andere öffnet der Browser. */
  hosts: string[]
}

export interface ManifestSetting {
  key: string
  /** `secret` liegt verschlüsselt und nur in `ctx.secrets`. */
  type: 'string' | 'number' | 'boolean' | 'select' | 'secret'
  title: string
  description: string
  default: string | number | boolean
  options: { value: string; label: string }[]
}

export interface PluginManifest {
  id: string
  version: string
  name: string
  description: string
  author: string
  homepage: string | null
  /** Code des Plugins; null = nur Themes oder eingebettete Websites. */
  main: string | null
  activation: 'lazy' | 'startup'
  permissions: string[]
  views: ManifestView[]
  commands: { id: string; title: string }[]
  statusItems: { id: string; view: string | null }[]
  settings: ManifestSetting[]
  /** Ungeprüft – `parseTheme` in `theme.ts` prüft. */
  themes: unknown[]
}

export type PluginSource = 'builtin' | 'folder' | 'github'

/** Gespeicherter Stand eines Plugins (Store). */
export interface PluginRecord {
  source: PluginSource
  enabled: boolean
  /** Rechte, denen der Nutzer zugestimmt hat. */
  permissions: string[]
  /** `folder`: verlinkter Ordner. */
  path: string | null
  /** `github`: `owner/repo`. */
  repo: string | null
}

export type PluginSettings = Record<string, string | number | boolean>

/** `consent` = verlangt neue Rechte, `invalid` = Manifest unbrauchbar, `failed` = abgestürzt und angehalten. */
export type PluginState = 'off' | 'ready' | 'running' | 'failed' | 'consent' | 'invalid'

export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  author: string
  homepage: string | null
  source: PluginSource
  /** Ordner bzw. `owner/repo`. */
  origin: string | null
  state: PluginState
  error: string | null
  warnings: string[]
  permissions: string[]
  themes: string[]
  settings: (ManifestSetting & { value: string | number | boolean })[]
}

export interface PluginViewInfo {
  /** `plugin:<id>/<view>`. */
  key: PluginViewKey
  pluginId: string
  pluginName: string
  type: PluginViewType
  scope: PluginViewScope
  title: string
  icon: PluginIcon
  /** Gruppen, in denen die Ansicht erscheint; null = alle. */
  groups: string[] | null
  /** `webview`: Adresse im iframe. */
  src: string | null
  /** Ändert sich, wenn das Plugin neu eingelesen wurde → Oberfläche neu laden. */
  revision: number
}

export type PluginViewKey = `plugin:${string}/${string}`
export const isPluginView = (v: unknown): v is PluginViewKey =>
  typeof v === 'string' && /^plugin:[a-z0-9.-]+\/[a-z0-9-]+$/.test(v)

export interface PluginStatusItem {
  /** `<plugin>/<eintrag>`. */
  id: string
  text: string
  level: ItemStatus | null
  tooltip: string
  view: PluginViewKey | null
}

export interface PluginsState {
  plugins: PluginInfo[]
  views: PluginViewInfo[]
  commands: { pluginId: string; pluginName: string; id: string; title: string }[]
  status: PluginStatusItem[]
}

/** Fläche einer `url`-Ansicht im Fenster (CSS-Pixel). */
export interface ViewBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface UrlViewState {
  key: PluginViewKey
  groupId: string | null
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  error: string | null
}

export const PLUGIN_SCHEME = 'stellwerk-plugin'
