// Alles, was stellwerk auf dem Rechner eines Projekts tut: Dateien, git, Prozesse. Dieselben Funktionen laufen im
// Hauptprozess (Projekt auf diesem Rechner) und im Agent (`src/agent/`, Projekt auf einem Host). Deshalb hier kein
// Electron, und jeder Aufruf nimmt und liefert nur, was sich als JSON übertragen lässt (dazu Bytes, Map und Set).
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { homedir, hostname, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  FileImportMode,
  FileWriteOptions,
  FilesChanged,
  GitAction,
  GitDiffSpec,
  GitLogOptions,
  LspLang,
  LspStatus,
  SearchOptions,
  TestRun,
} from '@shared/types'
import { isPdfPath } from '@shared/images'
import { t } from '@shared/i18n'
import { listFiles } from '../files/list'
import { freePath } from '../files/import'
import { createEntry, readTextFile, renameEntry, writeTextFile } from '../files/fs'
import { MAX_IMAGE_BYTES, readImage, toImage } from '../files/image'
import { looksLikePdf, MAX_PDF_DIFF_BYTES, readPdf } from '../files/pdf'
import { isBroadRoot, isInside, resolveInside } from '../files/guard'
import { suggestRuns } from '../run/suggest'
import { projectLogo } from '../projectLogo'
import { cleanLogoPath } from '@shared/project'
import { cleanRuns } from '@shared/run'
import { LocalHistory } from '../files/history'
import { checkProject, stopCheck } from '../files/check'
import { formatProject } from '../files/format'
import { editorConfigFor } from '../files/editorconfig'
import { searchFiles } from '../files/search'
import { readBuilders } from '../files/builders'
import { testCommand } from '../files/tests'
import { ProjectWatcher } from '../files/watch'
import { browseCreate, browseDir, browseStart } from '../files/browse'
import {
  blameFile,
  fileLog,
  listBranches,
  readFileAt,
  readHeadFile,
  readRepoFileAt,
  readGit,
  readStatusMarks,
} from '../inspect/git'
import { Inspector, type TabProbe } from '../inspect/Inspector'
import { readProcTable } from '../inspect/ProcessTree'
import { listeningPorts, probe } from '../run/detect'
import { killTree } from '../proc/program'
import { GitService } from '../git/repo'
import { LspManager } from '../lsp/LspManager'
import { ActivityReader } from '../claude/activity'
import { readCommits } from '../time/commits'
import { KeeperClient, keeperSocket, startKeeper } from './terminals'
import { KEEPER_SOCKET } from '../../agent/keeper'
import { gitBuffer } from '../git/run'
import { CONTEXT_DIR_NAME, installGroupHook } from '../claude/hooks'

/** Was die Dienste von ihrer Umgebung brauchen. */
export interface ServiceCtx {
  /** Daten dieser Seite (lokaler Verlauf, Zwischenstände). */
  dataDir: string
  /** In den Papierkorb legen. */
  trash(abs: string): Promise<void>
  /** Ereignis an stellwerk. */
  emit(event: HostEvent): void
  confirm(o: { message: string; detail: string; ok: string }): Promise<boolean>
  /** Nur im Agent: Node und Datei, mit denen sich der Halter der Terminals starten lässt (`agent/keeper.ts`). */
  keeper?: { node: string; script: string }
  /** Startbefehl eines Sprachservers aus einem Plugin (nur auf diesem Rechner). */
  pluginServer?(key: string): { command: string; args: string[]; extensions: string[] } | null
}

export type HostEvent =
  | { type: 'files'; change: FilesChanged }
  | { type: 'open-terminal'; groupId: string; cwd: string }
  /** Ausgabe bzw. Ende eines Terminals, das der Halter auf dem Host führt (`pty`). */
  | { type: 'pty-data'; id: string; data: string }
  | { type: 'pty-exit'; id: string; code: number }
  | { type: 'lsp-message'; groupId: string; lang: LspLang; msg: unknown }
  | { type: 'lsp-status'; status: LspStatus }
  /** Daten bzw. Ende einer weitergeleiteten Verbindung (`net`). */
  | { type: 'net-data'; id: number; data: Uint8Array }
  | { type: 'net-end'; id: number }

/** Stand einer Gruppe, den die Git-Sicht braucht; reist mit jedem Aufruf mit. */
export interface GitSnapshot {
  groupId: string
  root: string
  tabDirs: string[]
  /** Tabs, in denen Claude gerade arbeitet. */
  busy: { cwd: string; name: string }[]
}

const GIT_VIEW = [
  'overview',
  'changes',
  'listExtras',
  'hunks',
  'log',
  'commitDetail',
  'diff',
  'mergePreview',
  'action',
] as const
export type GitViewMethod = (typeof GIT_VIEW)[number]

/** Zwischenordner eines Uploads; der Name passt auf das Muster, das der Watcher übergeht. */
const uploadDir = (token: string): string => {
  if (!/^[0-9a-f-]{36}$/.test(token)) throw new Error('invalid upload')
  return `.stellwerk-upload-${token}.tmp`
}

/** Ein Name ohne Ordneranteil. */
const plainName = (name: string): string => {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\0]/.test(name))
    throw new Error(t('editor:errors.invalidPath'))
  return name
}

export function createServices(ctx: ServiceCtx) {
  const history = new LocalHistory(join(ctx.dataDir, 'history'))
  void history.prune().catch(() => {})
  const lsp = new LspManager({
    dataDir: join(ctx.dataDir, 'lsp'),
    message: (groupId, lang, msg) => ctx.emit({ type: 'lsp-message', groupId, lang, msg }),
    status: (status) => ctx.emit({ type: 'lsp-status', status }),
    pluginServer: (key) => ctx.pluginServer?.(key) ?? null,
  })
  const watcher = new ProjectWatcher((change) => {
    ctx.emit({ type: 'files', change })
    // Sprachserver erfahren von Änderungen auf der Platte dort, wo sie laufen.
    if (change.paths.length) lsp.filesChanged(change.groupId, change.paths)
  })
  const inspector = new Inspector()
  const snapshots = new Map<string, GitSnapshot>()
  const snap = (g: string): GitSnapshot => {
    const s = snapshots.get(g)
    if (!s) throw new Error(t('app:errors.groupGone'))
    return s
  }
  const gitService = new GitService({
    groupRoot: (g) => snap(g).root,
    tabDirs: (g) => snap(g).tabDirs,
    busyIn: (dir) =>
      [...snapshots.values()].flatMap((s) => s.busy.filter((b) => isInside(dir, b.cwd)).map((b) => b.name)),
    confirm: (o) => ctx.confirm(o),
    openTerminal: (groupId, cwd) => ctx.emit({ type: 'open-terminal', groupId, cwd }),
  })
  let contexts = new Map<string, string>()
  const sockets = new Map<number, Socket>()
  const socketPath = ctx.keeper ? keeperSocket(ctx.dataDir, KEEPER_SOCKET) : null
  const keeper =
    ctx.keeper && socketPath
      ? new KeeperClient({
          socket: socketPath,
          start: () => startKeeper(ctx.keeper!.node, ctx.keeper!.script, socketPath),
          onData: (id, data) => ctx.emit({ type: 'pty-data', id, data }),
          onExit: (id, code) => ctx.emit({ type: 'pty-exit', id, code }),
        })
      : null
  const activities = new Map<string, ActivityReader>()
  /** Prüft `rel` und liefert den Projektordner zurück. */
  const checked = (root: string, rel: string): string => {
    resolveInside(root, rel)
    return root
  }

  return {
    sys: {
      info: () => ({
        home: homedir(),
        platform: process.platform,
        node: process.version,
        user: userInfo().username,
        hostname: hostname(),
      }),
    },

    files: {
      list: (root: string) => listFiles(root),
      read: (root: string, rel: string) => readTextFile(resolveInside(root, rel)),
      async image(root: string, rel: string, head: boolean) {
        const abs = resolveInside(root, rel)
        if (!head) return readImage(abs)
        const data = await gitBuffer(root, ['cat-file', 'blob', `HEAD:./${rel}`], MAX_IMAGE_BYTES)
        return data && toImage(rel, data)
      },
      async pdf(root: string, rel: string, head: boolean): Promise<Uint8Array | null> {
        const abs = resolveInside(root, rel)
        if (!head) return readPdf(abs)
        const data = await gitBuffer(root, ['cat-file', 'blob', `HEAD:./${rel}`], MAX_PDF_DIFF_BYTES)
        return data && isPdfPath(rel) && looksLikePdf(data) ? data : null
      },
      /** Rohe Bytes einer Datei (Vorschau, Logo); null, wenn sie fehlt oder größer als `max` ist. */
      bytes(root: string, rel: string, max: number): Promise<Uint8Array | null> {
        return readBytes(resolveInside(root, rel), max)
      },
      async write(root: string, rel: string, content: string, o: FileWriteOptions) {
        const abs = resolveInside(root, rel)
        // Lokaler Verlauf: beim ersten Speichern auch den Stand davor, dann jeden gespeicherten.
        if (!(await history.list(root, rel)).length) {
          const before = await readTextFile(abs).catch(() => null)
          if (before?.kind === 'text') await history.record(root, rel, before.content, 'save', Date.now() - 1)
        }
        const r = await writeTextFile(abs, String(content), {
          expectedHash: typeof o?.expectedHash === 'string' ? o.expectedHash : null,
          bom: o?.bom === true,
        })
        if (r.ok) void history.record(root, rel, String(content), 'save').catch(() => {})
        return r
      },
      create: (root: string, rel: string, kind: 'file' | 'dir') =>
        createEntry(resolveInside(root, rel), kind === 'dir' ? 'dir' : 'file'),
      rename(root: string, from: string, to: string) {
        const src = resolveInside(root, from)
        if (src === root) throw new Error(t('editor:errors.renameRoot'))
        return renameEntry(src, resolveInside(root, to))
      },
      trash(root: string, rel: string) {
        const abs = resolveInside(root, rel)
        if (abs === root) throw new Error(t('editor:errors.deleteRoot'))
        return ctx.trash(abs)
      },
      format: (root: string, rel: string, content: string) =>
        formatProject(root, resolveInside(root, rel), String(content)),
      editorConfig: (root: string, rel: string) => editorConfigFor(checked(root, rel), rel),
      search: (root: string, o: SearchOptions) => searchFiles(root, o),
      check: (root: string) => checkProject(root, join(ctx.dataDir, 'check')),
      stopCheck: (root?: string) => stopCheck(root),
      watch: (groupId: string, root: string) => watcher.watch(groupId, root),
      unwatch: (groupId: string) => watcher.unwatch(groupId),
      closeWatchers: () => watcher.closeAll(),
      // Dateien von stellwerks Rechner hierher (`host/upload.ts`): erst alles in einen Zwischenordner neben dem Ziel.
      async uploadExisting(root: string, dir: string, names: string[]) {
        const target = resolveInside(root, dir)
        const out: string[] = []
        for (const name of names.map(plainName))
          if (await lstat(join(target, name)).catch(() => null)) out.push(name)
        return out
      },
      async uploadBegin(root: string, dir: string) {
        const token = randomUUID()
        await mkdir(join(resolveInside(root, dir), uploadDir(token)), { recursive: true })
        return token
      },
      async uploadPut(
        root: string,
        dir: string,
        token: string,
        rel: string,
        data: Uint8Array | null,
        append = false,
      ) {
        const base = join(resolveInside(root, dir), uploadDir(token))
        // Im Zwischenordner bleiben: keine Verknüpfungen (es gibt dort nur, was diese Aufrufe anlegten), kein `..`.
        const abs = resolve(base, rel)
        if (abs === base || !isInside(base, abs)) throw new Error(t('editor:errors.invalidPath'))
        if (data === null) return void (await mkdir(abs, { recursive: true }))
        await mkdir(dirname(abs), { recursive: true })
        await writeFile(abs, data, { flag: append ? 'a' : 'wx' })
      },
      async uploadEnd(
        root: string,
        dir: string,
        token: string,
        items: { name: string; isDir: boolean }[],
        mode: FileImportMode | null,
      ) {
        const target = resolveInside(root, dir)
        const tmp = join(target, uploadDir(token))
        const added: { name: string; isDir: boolean }[] = []
        try {
          for (const item of items) {
            const name = plainName(item.name)
            let dest = join(target, name)
            if (await lstat(dest).catch(() => null)) {
              if (mode === 'replace') await ctx.trash(dest)
              else dest = await freePath(dest)
            }
            await rename(join(tmp, name), dest)
            added.push({ name: basename(dest), isDir: item.isDir })
          }
        } finally {
          await rm(tmp, { recursive: true, force: true })
        }
        return added
      },
      async uploadAbort(root: string, dir: string, token: string) {
        await rm(join(resolveInside(root, dir), uploadDir(token)), { recursive: true, force: true })
      },
      historyList: (root: string, rel: string) => history.list(checked(root, rel), rel),
      historyRead: (root: string, rel: string, id: string) =>
        history.read(checked(root, rel), rel, String(id)),
      historyRecord: (root: string, rel: string, content: string, reason: 'save' | 'external' | 'revert') =>
        history.record(checked(root, rel), rel, String(content), reason),
    },

    project: {
      builders: (root: string) => readBuilders(root),
      logo: (root: string, path: string, fresh: boolean) =>
        projectLogo(root, cleanLogoPath(path), fresh === true),
      /** Vorschläge für Startprofile aus dem, was im Projekt liegt. */
      suggestRuns: (root: string, have: unknown) =>
        isBroadRoot(root) ? [] : suggestRuns(root, readBuilders(root), cleanRuns(have)),
      /** Befehl für einen Build-Schritt; null, wenn es ihn nicht gibt. */
      task(root: string, toolId: string, task: string) {
        const tool = readBuilders(root).find((b) => b.id === toolId)
        const found = tool?.tasks.find((x) => x.name === task)
        if (!tool || !found) return null
        return {
          cwd: resolveInside(root, tool.dir || '.'),
          command: found.command,
          name: `${tool.label} ${found.name}${tool.dir ? ` (${tool.dir})` : ''}`,
        }
      },
      test: (root: string, rel: string, run: TestRun) =>
        testCommand(root, resolveInside(root, rel), run ?? {}),
    },

    git: {
      status: (root: string) => readStatusMarks(root),
      head: (root: string, rel: string) => readHeadFile(checked(root, rel), rel),
      blame: (root: string, rel: string) => blameFile(checked(root, rel), rel),
      fileLog: (root: string, rel: string) => fileLog(checked(root, rel), rel),
      fileAt: (root: string, rel: string, rev: string, repoPath: string | null) =>
        repoPath
          ? readRepoFileAt(checked(root, rel), repoPath, String(rev))
          : readFileAt(checked(root, rel), rel, String(rev)),
      branches: (root: string) => listBranches(root),
      /** Aufruf der Git-Sicht; `snapshot` beschreibt die Gruppe zum Zeitpunkt des Aufrufs. */
      view(snapshot: GitSnapshot, method: GitViewMethod, args: unknown[]): Promise<unknown> {
        if (!GIT_VIEW.includes(method)) throw new Error(`unknown method ${String(method)}`)
        snapshots.set(snapshot.groupId, snapshot)
        const fn = gitService[method] as (...a: unknown[]) => Promise<unknown>
        return fn.call(gitService, snapshot.groupId, ...args)
      },
    },

    inspect: {
      tabs: (probes: TabProbe[]) => inspector.tabs(probes),
      refreshGit: () => inspector.refreshGit(),
      dirtyIn: (cwd: string) => inspector.dirtyIn(cwd),
      lastCommitAt: (root: string, file: string) => inspector.lastCommitAt(root, file),
    },

    /**
     * Terminals, die auf dem Host weiterlaufen, wenn die Leitung abreißt (`agent/keeper.ts`). Ohne `python3` gibt es
     * sie nicht; stellwerk nimmt dann ein Terminal über ssh.
     */
    pty: {
      available: async () => (keeper ? keeper.available() : false),
      open(id: string, cwd: string, cols: number, rows: number) {
        if (!keeper) throw new Error('no keeper')
        if (!/^[\w:-]{1,128}$/.test(String(id))) throw new Error('invalid id')
        return keeper.open(String(id), String(cwd), Number(cols), Number(rows), {
          STELLWERK_TAB_ID: String(id),
          STELLWERK_DATA_DIR: ctx.dataDir,
          TERM_PROGRAM: 'stellwerk',
        })
      },
      write: (id: string, data: string) => keeper?.write(String(id), String(data)),
      resize: (id: string, cols: number, rows: number) =>
        keeper?.resize(String(id), Number(cols), Number(rows)),
      /** Tab geschlossen: sein Terminal beenden, ob der Halter es führt oder es über ssh/docker lief. */
      async kill(id: string) {
        keeper?.kill(String(id))
        await inspector.endTab(String(id))
      },
    },

    /** Sprachserver laufen dort, wo das Projekt liegt (`lsp/LspManager.ts`); JSON-RPC wird nur durchgereicht. */
    lsp: {
      start: (groupId: string, root: string, lang: LspLang, client: string) =>
        isBroadRoot(root)
          ? ({ ok: false, code: 'home' } as const)
          : lsp.start(String(groupId), root, lang, String(client)),
      send: (groupId: string, lang: LspLang, msg: unknown) => lsp.send(groupId, lang, msg),
      stop: (groupId: string, lang?: LspLang) => lsp.stop(groupId, lang),
      stopAll: () => lsp.stopAll(),
      installed: (lang: LspLang) => lsp.isInstalled(lang),
    },

    /** Zeiterfassung: Transcripts und Commits liegen dort, wo die Sessions liefen (`time/TimeTracker.ts`). */
    time: {
      async activity(sessionId: string) {
        if (!/^[\w-]{1,64}$/.test(String(sessionId))) throw new Error('invalid session')
        let r = activities.get(sessionId)
        if (!r) {
          r = new ActivityReader(sessionId, join(ctx.dataDir, 'time', 'turns'))
          activities.set(sessionId, r)
          if (activities.size > 500) activities.delete(activities.keys().next().value!)
        }
        if (await r.update()) await r.save()
        return { activity: r.activity, found: r.found }
      },
      commits: (cwd: string, from: number, to: number) => readCommits(String(cwd), Number(from), Number(to)),
    },

    /** Was Startprofile über ihre Prozesse wissen müssen (`run/RunManager.ts`). */
    run: {
      shell: (id: string) => inspector.shellOf(String(id)),
      procs: () => readProcTable(),
      ports: (pids: number[]) => listeningPorts(pids.map(Number)),
      probe: (url: string) => probe(String(url)),
      kill: (pid: number, signal: 'SIGTERM' | 'SIGKILL') =>
        killTree(Number(pid), signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM'),
      branch: async (cwd: string) => (await readGit(cwd))?.branch ?? null,
      folder(root: string, dir: string) {
        const abs = resolveInside(root, dir || '.')
        if (!existsSync(abs)) throw new Error(t('shell:run.noFolder', { dir }))
        return abs
      },
    },

    /**
     * Verbindungen zu Ports dieser Seite, für weitergeleitete Ports: stellwerk nimmt lokal an und reicht die Bytes
     * hierher. Nur 127.0.0.1 – der Agent ist kein Weg ins Netz des Hosts.
     */
    net: {
      open(id: number, port: number): Promise<void> {
        return new Promise((resolve, reject) => {
          const socket = connect({ host: '127.0.0.1', port: Number(port) })
          // Antwortet der Port nicht (gefiltert), soll die Gegenseite nicht ewig warten.
          const timer = setTimeout(() => socket.destroy(new Error('connect timeout')), 10_000)
          socket.once('connect', () => {
            clearTimeout(timer)
            sockets.set(id, socket)
            resolve()
          })
          socket.once('error', (e) => {
            clearTimeout(timer)
            reject(e)
          })
          socket.on('data', (data) => ctx.emit({ type: 'net-data', id, data }))
          socket.on('close', () => {
            if (sockets.delete(id)) ctx.emit({ type: 'net-end', id })
          })
          socket.on('error', () => {})
        })
      },
      write(id: number, data: Uint8Array) {
        sockets.get(id)?.write(data)
      },
      close(id: number) {
        const s = sockets.get(id)
        sockets.delete(id)
        s?.destroy()
      },
    },

    claude: {
      /** Gruppen-Hook in Claudes Einstellungen auf dieser Seite eintragen. */
      installHook: () => installGroupHook(ctx.dataDir),
      /** Kontexttexte je Tab schreiben; was diese Verbindung früher schrieb und nun fehlt, verschwindet. */
      async context(entries: Record<string, string>) {
        const dir = join(ctx.dataDir, CONTEXT_DIR_NAME)
        await mkdir(dir, { recursive: true })
        const next = new Map(Object.entries(entries).filter(([id]) => /^[\w-]{1,64}$/.test(id)))
        for (const [id, text] of next)
          if (contexts.get(id) !== text) await writeFile(join(dir, `${id}.txt`), String(text))
        for (const id of contexts.keys())
          if (!next.has(id))
            for (const ext of ['txt', 'sent']) await rm(join(dir, `${id}.${ext}`), { force: true })
        contexts = next
      },
    },

    browse: {
      start: (open: string[], recent: string[]) => browseStart(open, recent),
      dir: (path: string, hidden: boolean) => browseDir(String(path), hidden === true),
      create: (parent: string, name: string) => browseCreate(String(parent), String(name)),
    },
  }
}

export type HostApi = ReturnType<typeof createServices>

// Typen der Git-Sicht für den Aufrufer (die Methoden selbst laufen über `git.view`).
export type GitViewArgs = {
  overview: [wd?: string | null]
  changes: [wd: string]
  listExtras: [wd: string, want: { modules: boolean; ignored: boolean }]
  hunks: [wd: string, path: string, staged: boolean]
  log: [wd: string, opts: GitLogOptions]
  commitDetail: [wd: string, hash: string]
  diff: [spec: GitDiffSpec]
  mergePreview: [wd: string, source: string]
  action: [a: GitAction]
}

async function readBytes(abs: string, max: number): Promise<Uint8Array | null> {
  try {
    const s = await stat(abs)
    if (!s.isFile() || s.size > max) return null
    return await readFile(abs)
  } catch {
    return null
  }
}

/** Papierkorb des Agents: Gelöschtes wandert in einen Ordner seiner Daten statt zu verschwinden. */
export function folderTrash(dir: string): (abs: string) => Promise<void> {
  return async (abs) => {
    const to = join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    await mkdir(to, { recursive: true })
    try {
      await rename(abs, join(to, basename(abs)))
    } catch (e) {
      // Anderes Dateisystem: verschieben geht nicht, also wirklich löschen.
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
      await rm(abs, { recursive: true, force: true })
    }
  }
}
