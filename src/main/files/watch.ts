import { watch, type FSWatcher } from 'node:fs'
import type { FilesChanged } from '@shared/types'
import { isBroadRoot } from './guard'

const DEBOUNCE_MS = 200
/** node_modules und Caches von Build-Werkzeugen (sonst löst jeder Build ständig git-Abfragen aus). */
const IGNORE =
  /(^|\/)(node_modules|\.DS_Store|\.next|\.nuxt|\.svelte-kit|\.turbo|\.parcel-cache|\.cache|__pycache__|\.pytest_cache|\.mypy_cache|\.gradle)(\/|$)|\.stellwerk-\d+-\d+\.tmp$|(^|\/)\.stellwerk-upload-[0-9a-f-]+\.tmp(\/|$)/

/** Einordnung eines Watcher-Pfads (relativ zum Projektordner). */
export function classify(rel: string): 'ignore' | 'git' | 'file' {
  if (rel === '.git' || rel.startsWith('.git/')) {
    return /^\.git\/(index|HEAD|refs\/|MERGE_HEAD)/.test(rel) ? 'git' : 'ignore'
  }
  return IGNORE.test(rel) ? 'ignore' : 'file'
}

interface Watch {
  watcher: FSWatcher
  timer: NodeJS.Timeout | null
  paths: Set<string>
  listChanged: boolean
  gitChanged: boolean
}

/** Beobachtet Projektordner (rekursiv) und meldet Änderungen gebündelt. */
export class ProjectWatcher {
  private watches = new Map<string, Watch>()

  constructor(private emit: (e: FilesChanged) => void) {}

  /** Gruppen, die beobachtet werden sollen (bleibt bei einem Watcher-Fehler bestehen). */
  private wanted = new Set<string>()

  watch(groupId: string, root: string): void {
    this.wanted.add(groupId)
    if (this.watches.has(groupId)) return
    // Home und darüber nie rekursiv beobachten (alle geschützten Ordner, Daten anderer Apps).
    if (isBroadRoot(root)) return
    let watcher: FSWatcher
    try {
      watcher = watch(root, { recursive: true })
    } catch (e) {
      console.error('[stellwerk] Ordner beobachten fehlgeschlagen', root, e)
      return
    }
    const w: Watch = { watcher, timer: null, paths: new Set(), listChanged: false, gitChanged: false }
    watcher.on('change', (type, name) => {
      if (typeof name !== 'string') return
      const rel = name.split('\\').join('/')
      const kind = classify(rel)
      if (kind === 'ignore') return
      w.gitChanged = true
      if (kind === 'file') {
        w.paths.add(rel)
        if (type === 'rename') w.listChanged = true
      }
      if (!w.timer) w.timer = setTimeout(() => this.flush(groupId, w), DEBOUNCE_MS)
    })
    watcher.on('error', (e) => {
      console.error('[stellwerk] Watcher', root, e)
      // Z. B. Ordner kurz weg (git checkout, umbenannt): neu aufsetzen, solange die Gruppe beobachtet wird.
      if (this.watches.get(groupId) !== w) return
      this.forget(groupId)
      setTimeout(() => {
        if (!this.watches.has(groupId) && this.wanted.has(groupId)) this.watch(groupId, root)
      }, 2000)
    })
    this.watches.set(groupId, w)
  }

  private flush(groupId: string, w: Watch): void {
    w.timer = null
    const e: FilesChanged = {
      groupId,
      paths: [...w.paths],
      listChanged: w.listChanged,
      gitChanged: w.gitChanged,
    }
    w.paths.clear()
    w.listChanged = false
    w.gitChanged = false
    this.emit(e)
  }

  unwatch(groupId: string): void {
    this.wanted.delete(groupId)
    this.forget(groupId)
  }

  private forget(groupId: string): void {
    const w = this.watches.get(groupId)
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    w.watcher.close()
    this.watches.delete(groupId)
  }

  closeAll(): void {
    for (const id of [...this.watches.keys()]) this.unwatch(id)
  }
}
