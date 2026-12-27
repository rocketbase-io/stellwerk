import { constants, existsSync, lstatSync, realpathSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { toPosix } from '@shared/paths'
import type { CodeBlock } from '@shared/remote'
import { isBroadRoot } from '../files/guard'
import { git, gitBytes } from './run'

// Code-Stand eines Projekts auf ein anderes Gerät mitnehmen (beim Übernehmen einer Session, `main/remote/handoff.ts`):
// fehlende Commits als Bundle, offene Änderungen als Patch, neue Dateien einzeln. Nur wenn es gefahrlos geht:
// das Ziel hat nichts offen und der Stand der Quelle baut auf seinem auf (reines Vorspulen). Nie `--force`,
// nie `reset --hard`; die Quelle wird nur gelesen.

/** Mehr nimmt eine Übertragung nicht mit. */
export const MAX_CODE_BYTES = 50 * 1024 * 1024
const MAX_UNTRACKED = 2000
const SHA_RE = /^[0-9a-f]{40,64}$/

export interface RepoState {
  branch: string | null
  head: string
  /** Dateien mit offenen Änderungen (ohne neue, unversionierte). */
  dirty: number
  /** Neue, unversionierte Dateien (ohne ignorierte). */
  untracked: number
  /** Merge, Rebase, Cherry-pick oder Revert ist angefangen. */
  busy: boolean
}

const OPS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']

/** Stand des Repos in `dir`; null = kein Repo (oder ein Ordner, in dem stellwerk kein git ausführt). */
export async function repoState(dir: string): Promise<RepoState | null> {
  if (isBroadRoot(dir)) return null
  const head = await git(dir, ['rev-parse', '--verify', 'HEAD'])
  if (!head.ok || !SHA_RE.test(head.stdout.trim())) return null
  const [branch, status, gitDir] = await Promise.all([
    git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']),
    git(dir, ['status', '--porcelain', '-z']),
    git(dir, ['rev-parse', '--absolute-git-dir']),
  ])
  if (!status.ok || !gitDir.ok) return null
  const entries = status.stdout.split('\0').filter(Boolean)
  const untracked = entries.filter((e) => e.startsWith('??')).length
  const root = gitDir.stdout.trim()
  return {
    branch: branch.ok ? branch.stdout.trim() || null : null,
    head: head.stdout.trim(),
    dirty: entries.length - untracked,
    untracked,
    busy: OPS.some((name) => existsSync(join(root, name))),
  }
}

/** `git diff --raw -z`: ein Eintrag ist (oder war) Link oder Submodul. */
const LINK_MODES = /(^|\0):\d{6} 1[26]0000 |(^|\0):1[26]0000 /
/** Im Patch: Link oder Submodul angelegt, geändert oder entfernt. */
const PATCH_LINK =
  /^(?:(?:new file|new|old|deleted file) mode 1[26]0000|index [0-9a-f]+\.\.[0-9a-f]+ 1[26]0000)$/m
/**
 * Beim Anwenden laufen keine Hooks: mit husky & Co. liegt deren Inhalt im Repo – das andere Gerät brächte ihn mit
 * und er liefe schon während des Vorspulens.
 */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

/**
 * Windows kennt `/dev/null` nicht: git suchte die Hooks dann in `\dev\null` auf dem aktuellen Laufwerk, und einen
 * Ordner in der Wurzel eines Laufwerks darf dort jeder Benutzer anlegen. Stattdessen ein leerer Ordner, den nur
 * dieser Aufruf kennt (`dir` liegt im Temp-Ordner des Benutzers).
 */
export function quietArgs(dir: string, platform: string = process.platform): string[] {
  return platform === 'win32' ? ['-c', `core.hooksPath=${toPosix(dir)}`] : NO_HOOKS
}

/** Gerätenamen von Windows: gelten in jedem Ordner und mit jeder Endung. */
const WIN_DEVICE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\.|$)/i

/**
 * Lässt sich der Pfad auf diesem System als das anlegen, was er nennt? Unter Windows nicht jeder: `a:b` schriebe einen
 * zweiten Datenstrom an die vorhandene Datei `a`, `x.` und `x ` meinen `x`, und `NUL` oder `COM1` sind Geräte.
 */
export function creatable(path: string, platform: string = process.platform): boolean {
  if (platform !== 'win32') return true
  return path.split('/').every((x) => !/[<>:"|?*]/.test(x) && !/[. ]$/.test(x) && !WIN_DEVICE.test(x))
}

/** Links, Submodule oder LFS-Dateien in dem, was mitkäme? Die überträgt ein Bundle nicht vollständig. */
async function hasSpecial(cwd: string, base: string): Promise<boolean> {
  // Im Wurzelordner: `check-attr` liest Pfade relativ zum Arbeitsordner, `diff` nennt sie relativ zum Repo.
  const top = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return true
  const dir = top.stdout.trim()
  const raw = await git(dir, ['diff', '--raw', '-z', base])
  if (!raw.ok) return true
  if (LINK_MODES.test(raw.stdout)) return true
  const names = await git(dir, ['diff', '--name-only', '-z', base])
  const files = names.stdout.split('\0').filter(Boolean)
  if (!files.length) return false
  const attr = await git(dir, ['check-attr', '-z', '--stdin', 'filter'], { input: files.join('\0') + '\0' })
  return !attr.ok || /\0filter\0lfs(\0|$)/.test(attr.stdout)
}

/** Kann der Stand in `dir` (Quelle) auf ein Gerät mit `base` als HEAD mitkommen? null = ja. */
export async function sourceBlock(
  dir: string,
  state: RepoState | null,
  base: string | null,
): Promise<CodeBlock | null> {
  if (!state || !base || !SHA_RE.test(base)) return state ? 'notAhead' : 'noRepo'
  if (state.busy) return 'busyThere'
  if (!state.branch) return 'detached'
  const known = await git(dir, ['cat-file', '-e', `${base}^{commit}`])
  if (!known.ok) return 'notAhead'
  const ahead = await git(dir, ['merge-base', '--is-ancestor', base, 'HEAD'])
  if (!ahead.ok) return 'notAhead'
  return (await hasSpecial(dir, base)) ? 'special' : null
}

export interface UntrackedFile {
  path: string
  executable: boolean
  data: Buffer
}

export interface CodeExport {
  branch: string
  head: string
  base: string
  /** Commits `base..head`; null = keine. */
  bundle: Buffer | null
  /** Offene Änderungen an versionierten Dateien; null = keine. */
  patch: Buffer | null
  untracked: UntrackedFile[]
}

/** Zeichen, die HFS+ beim Vergleichen von Namen übergeht (wie gits `is_hfs_dotgit`). */
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/** Name, den ein Dateisystem als `.git` (oder git als `.gitmodules`) lesen könnte – auf jeder Ebene. */
function isGitName(name: string): boolean {
  const n = name
    .replace(HFS_IGNORED, '')
    .toLowerCase()
    .split(':')[0]
    .replace(/[. ]+$/, '')
  return n === '.git' || n === '.gitmodules' || /^git~\d+$/.test(n)
}

/** Relativer Pfad im Repo: nie hinaus, auf keiner Ebene ein `.git`. */
export function safeRepoPath(p: unknown): string | null {
  if (typeof p !== 'string' || !p || p.length > 1000 || /[\p{Cc}\\]/u.test(p) || p.startsWith('/'))
    return null
  const parts = p.split('/')
  if (parts.some((x) => !x || x === '.' || x === '..' || isGitName(x))) return null
  return p
}

/** Branch-Name vom anderen Gerät: ein gewöhnlicher Name, nichts, was git als Option oder Verweis läse. */
export function safeBranch(name: unknown): name is string {
  if (typeof name !== 'string' || name.length > 200) return false
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._/+@-]*$/u.test(name)) return false
  return name !== 'HEAD' && !name.startsWith('refs/') && !name.includes('@{') && !name.includes('..')
}

/**
 * Ordner für eine neue Datei: jede Ebene ist ein echter Ordner (kein Link) oder fehlt noch; die Datei selbst gibt es
 * nicht. Erst unmittelbar vor dem Schreiben aufrufen – Commits und Patch des anderen Geräts haben den Baum bis dahin
 * verändert.
 */
function freeSlot(root: string, rel: string): boolean {
  const parts = rel.split('/')
  let at = root
  for (const [i, part] of parts.entries()) {
    at = join(at, part)
    let st
    try {
      st = lstatSync(at)
    } catch {
      return true // ab hier gibt es nichts mehr
    }
    if (i === parts.length - 1 || !st.isDirectory()) return false // schon da, oder Datei/Link im Weg
  }
  return false
}

/** Liest in der Quelle, was das Ziel braucht. */
export async function exportCode(dir: string, base: string): Promise<CodeExport | CodeBlock> {
  const state = await repoState(dir)
  const block = await sourceBlock(dir, state, base)
  if (block || !state?.branch) return block ?? 'failed'
  // Alles im Wurzelordner des Repos: der Tab kann in einem Unterordner stehen, mitkommen soll der ganze Stand.
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return 'failed'
  const root = top.stdout.trim()
  const limits = { maxBytes: MAX_CODE_BYTES, timeoutMs: 120_000 }
  let size = 0
  let bundle: Buffer | null = null
  if (state.head !== base) {
    const r = await gitBytes(root, ['bundle', 'create', '-', `${base}..HEAD`], limits)
    if (!r.ok) return r.overflow ? 'tooLarge' : 'failed'
    bundle = r.data
    size += bundle.length
  }
  let patch: Buffer | null = null
  if (state.dirty) {
    // Feste Form, unabhängig von der git-Konfiguration des Nutzers (`diff.noprefix`, textconv, externe Diffs).
    const r = await gitBytes(
      root,
      [
        'diff',
        '--binary',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        'HEAD',
      ],
      limits,
    )
    if (!r.ok) return r.overflow ? 'tooLarge' : 'failed'
    size += r.data.length
    if (r.data.length) patch = r.data
  }
  const untracked: UntrackedFile[] = []
  if (state.untracked) {
    const list = await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
    if (!list.ok) return 'failed'
    for (const rel of list.stdout.split('\0').filter(Boolean)) {
      if (rel.endsWith('/')) return 'special' // eigenes Repo in einem Unterordner
      const path = safeRepoPath(rel)
      if (!path) return 'failed'
      const st = await lstat(join(root, path))
      if (st.isSymbolicLink()) return 'special' // Links überträgt das hier nicht
      if (!st.isFile()) continue
      size += st.size
      if (size > MAX_CODE_BYTES || untracked.length >= MAX_UNTRACKED) return 'tooLarge'
      // Windows kennt kein Ausführrecht (dort nie gesetzt). Im Index stünde es auch nicht: die Datei ist neu, und git
      // selbst nähme sie dort als 100644 auf. Wer sie versioniert, setzt das Recht mit `git update-index --chmod=+x`.
      untracked.push({ path, executable: (st.mode & 0o111) !== 0, data: await readFile(join(root, path)) })
    }
  }
  if (size > MAX_CODE_BYTES) return 'tooLarge'
  return { branch: state.branch, head: state.head, base, bundle, patch, untracked }
}

/** Darf das Ziel etwas annehmen? null = ja. */
export function targetBlock(state: RepoState | null): CodeBlock | null {
  if (!state) return 'noRepo'
  if (state.busy) return 'busyHere'
  return state.dirty ? 'dirtyHere' : null
}

const inside = (root: string, abs: string): boolean => abs === root || abs.startsWith(root + sep)

/**
 * Wendet einen übertragenen Stand im Ziel an. Prüft alles Prüfbare vorher. Scheitert das Vorspulen, steht der Ordner
 * wieder auf seinem Branch; scheitert danach noch etwas, ist nichts überschrieben und das Ergebnis `partial`
 * (Commits da, offene Änderungen nicht vollständig). null = erledigt.
 */
export async function applyCode(dir: string, code: CodeExport): Promise<CodeBlock | null> {
  const state = await repoState(dir)
  const block = targetBlock(state)
  if (block || !state) return block ?? 'noRepo'
  if (state.head !== code.base) return 'notAhead'
  if (!SHA_RE.test(code.head) || (code.head !== code.base) !== Boolean(code.bundle)) return 'failed'
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return 'noRepo'
  const root = resolve(top.stdout.trim())
  // Neue Dateien: Pfade prüfen, nichts Vorhandenes überschreiben, keinem Link nach draußen folgen.
  const targets: { abs: string; path: string; file: UntrackedFile }[] = []
  for (const file of code.untracked) {
    const path = safeRepoPath(file.path)
    if (!path || !creatable(path)) return 'failed'
    const abs = resolve(root, path)
    if (!inside(root, abs)) return 'failed'
    if (!freeSlot(root, path)) return 'conflict'
    targets.push({ abs, path, file })
  }
  if (new Set(targets.map((x) => x.abs.toLowerCase())).size !== targets.length) return 'failed'
  if (!safeBranch(code.branch)) return 'failed'
  if (!(await git(dir, ['check-ref-format', `refs/heads/${code.branch}`])).ok) return 'failed'
  // Links und Submodule kommen nie mit: über einen Link aus dem Patch ließe sich sonst aus dem Repo hinaus schreiben.
  if (code.patch && PATCH_LINK.test(code.patch.toString('latin1'))) return 'special'

  const tmp = await mkdtemp(join(tmpdir(), 'stellwerk-handoff-'))
  const hooks = join(tmp, 'hooks')
  await mkdir(hooks)
  const QUIET = quietArgs(hooks)
  const ref = `refs/stellwerk/handoff/${randomBytes(8).toString('hex')}`
  try {
    if (code.bundle) {
      const file = join(tmp, 'commits.bundle')
      await writeFile(file, code.bundle, { mode: 0o600 })
      const fetched = await git(
        dir,
        [
          ...QUIET,
          '-c',
          'fetch.fsckObjects=true',
          'fetch',
          '--no-tags',
          '--no-write-fetch-head',
          file,
          `HEAD:${ref}`,
        ],
        { timeoutMs: 120_000 },
      )
      if (!fetched.ok) return 'failed'
      const got = await git(dir, ['rev-parse', '--verify', ref])
      if (got.stdout.trim() !== code.head) return 'failed'
      // Erst ansehen, dann auschecken: bringt ein Commit einen Link oder ein Submodul, bleibt der Ordner, wie er ist.
      const raw = await git(dir, ['diff', '--raw', '-z', '--no-renames', code.base, ref])
      if (!raw.ok || LINK_MODES.test(raw.stdout)) return 'special'
      // Dateien, die die Commits neu bringen, dürfen hier nicht schon (unversioniert) liegen – das Vorspulen bräche ab.
      const added = await git(dir, [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--diff-filter=A',
        code.base,
        ref,
      ])
      if (!added.ok) return 'failed'
      for (const p of added.stdout.split('\0').filter(Boolean))
        if (existsSync(join(root, p))) return 'conflict'
    }
    let created = false
    /** Zurück auf den Stand vor dem Wechsel (nur Wechsel, nie verwerfen). */
    const back = async (): Promise<void> => {
      if (state.branch === code.branch) return
      const home = state.branch ? [state.branch] : ['--detach', state.head]
      if (!(await git(dir, [...QUIET, 'switch', '--no-guess', ...home])).ok) return
      // `-d` löscht nur, was nirgends fehlt: der eben angelegte Branch zeigt noch auf den alten Stand.
      if (created) await git(dir, [...QUIET, 'branch', '-d', code.branch])
    }
    if (state.branch !== code.branch) {
      const exists = await git(dir, ['rev-parse', '--verify', '-q', `refs/heads/${code.branch}`])
      if (exists.ok) {
        // Ein Branch dieses Namens ist schon da: nur weiter, wenn der neue Stand auch auf ihm aufbaut.
        const onTop = await git(dir, ['merge-base', '--is-ancestor', `refs/heads/${code.branch}`, code.head])
        if (!onTop.ok) return 'notAhead'
        if (!(await git(dir, [...QUIET, 'switch', '--no-guess', code.branch])).ok) return 'conflict'
      } else {
        if (!(await git(dir, [...QUIET, 'switch', '--no-track', '-c', code.branch])).ok) return 'failed'
        created = true
      }
    }
    // Immer vorspulen: ein vorhandener Branch gleichen Namens kann hinter dem Stand liegen, auch ohne neue Commits.
    const at = await git(dir, ['rev-parse', '--verify', 'HEAD'])
    if (at.stdout.trim() !== code.head) {
      const merged = await git(dir, [...QUIET, 'merge', '--ff-only', code.head], { timeoutMs: 120_000 })
      const now = await git(dir, ['rev-parse', '--verify', 'HEAD'])
      if (!merged.ok || now.stdout.trim() !== code.head) {
        await back()
        return merged.ok ? 'failed' : 'conflict'
      }
    }
    /** Ab hier ist der Ordner verändert, wenn sich Branch oder Commit bewegt haben. */
    let changed = state.branch !== code.branch || state.head !== code.head
    if (code.patch) {
      const file = join(tmp, 'changes.patch')
      await writeFile(file, code.patch, { mode: 0o600 })
      // Im Wurzelordner: die Pfade im Patch sind relativ zum Repo. git lehnt Pfade nach draußen und in `.git` ab.
      if (!(await git(root, [...QUIET, 'apply', '--check', '--whitespace=nowarn', file])).ok)
        return changed ? 'partial' : 'conflict'
      if (!(await git(root, [...QUIET, 'apply', '--whitespace=nowarn', file])).ok) return 'partial'
      changed = true
    }
    const realRoot = realpathSync(root)
    for (const { abs, path, file } of targets) {
      // Noch einmal, jetzt gegen den Baum nach Commits und Patch.
      if (!freeSlot(root, path)) return changed ? 'partial' : 'conflict'
      await mkdir(dirname(abs), { recursive: true })
      const parent = realpathSync(dirname(abs))
      if (!inside(realRoot, parent)) return changed ? 'partial' : 'failed'
      // Nie überschreiben, nie einem Link folgen. Windows hat kein O_NOFOLLOW (zählt dann als 0); O_EXCL lehnt dort
      // auch einen vorhandenen Link ab.
      const fh = await open(
        join(parent, path.split('/').pop()!),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        file.executable ? 0o755 : 0o644,
      )
      try {
        await fh.writeFile(file.data)
      } finally {
        await fh.close()
      }
      changed = true
    }
    return null
  } catch {
    return 'failed'
  } finally {
    await git(dir, [...QUIET, 'update-ref', '-d', ref])
    await rm(tmp, { recursive: true, force: true })
  }
}
