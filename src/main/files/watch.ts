import { watch, type FSWatcher } from 'node:fs'
import type { FilesChanged } from '@shared/types'

const DEBOUNCE_MS = 200
const IGNORE = /(^|\/)(node_modules|\.DS_Store)(\/|$)|\.stellwerk-\d+-\d+\.tmp$/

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

  watch(groupId: string, root: string): void {
    if (this.watches.has(groupId)) return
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
    watcher.on('error', (e) => console.error('[stellwerk] Watcher', root, e))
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
