import { t } from '@shared/i18n'
import type { GitBranch, GitOverview, GitRemoteBranch, GitStash, GitTag, GitWorkdir } from '@shared/types'
import { samePath } from '@shared/paths'
import type { MenuIcon, MenuItem } from '@shared/menu'
import type { Act } from './util'
import { showMenu } from '../menu/store'

/** Eine Aktion mit ausgeschriebenem Text – für das Aktionsfeld unter einem Branch und das Kontextmenü. */
export interface GitChoice {
  id: string
  label: string
  /** Was dabei passiert, in einem Satz. */
  hint?: string
  primary?: boolean
  danger?: boolean
  run(): void
}

export interface ChoiceDeps {
  overview: GitOverview
  /** Gewählter Arbeitsordner: Ziel von Auschecken und Merge. */
  wd: GitWorkdir | null
  act: Act
  onSelectWd(path: string): void
  onShowLog(ref: string): void
  onNewBranch(from: string | null): void
  onMerge(source: string): void
}

/** Lokaler Name eines Remote-Branches: `origin/feat/x` → `feat/x`. */
export const localName = (r: GitRemoteBranch): string => r.name.slice(r.remote.length + 1)

/** Der Arbeitsordner, in dem der (lokale) Branch schon ausgecheckt ist. */
function workdirOf(name: string, d: ChoiceDeps): GitWorkdir | undefined {
  const b = d.overview.branches.find((x) => x.name === name)
  const at = b?.worktree
  return at ? d.overview.workdirs.find((w) => samePath(w.path, at)) : undefined
}

/** Branch auschecken – oder in den Arbeitsordner wechseln, in dem er es schon ist. */
export function checkout(b: GitBranch | GitRemoteBranch, d: ChoiceDeps): void {
  const at = workdirOf('remote' in b ? localName(b) : b.name, d)
  if (at) {
    if (at.path !== d.wd?.path) d.onSelectWd(at.path)
  } else if (d.wd) void d.act({ type: 'switch', wd: d.wd.path, branch: b.name }, t('git:action.switch'))
}

/** Was sich mit einem lokalen Branch tun lässt – abhängig davon, wo er ausgecheckt ist und wie er zum Remote steht. */
export function branchChoices(b: GitBranch, d: ChoiceDeps): GitChoice[] {
  const { overview, wd, act } = d
  const out: GitChoice[] = []
  const repo = overview.repo
  const checkedOut = overview.workdirs.find((w) => !!b.worktree && samePath(w.path, b.worktree))
  const here = !!checkedOut && checkedOut.path === wd?.path
  const target = wd?.branch ?? null
  const hasRemote = overview.remotes.length > 0
  const up = b.upstream && !b.gone ? b.upstream : null

  if (here && wd) {
    if (up && b.behind > 0 && b.ahead === 0)
      out.push({
        id: 'pull',
        primary: true,
        label: t('git:choice.pull', { count: b.behind, upstream: up }),
        hint: t('git:choice.pullHint', { wd: wd.name }),
        run: () => void act({ type: 'pull', wd: wd.path }, t('git:action.pull')),
      })
    if (up && b.behind > 0 && b.ahead > 0) {
      out.push({
        id: 'sync-merge',
        primary: true,
        label: t('git:choice.merge', { source: up, target: b.name }),
        hint: t('git:choice.syncMergeHint'),
        run: () => d.onMerge(up),
      })
      out.push({
        id: 'sync-rebase',
        label: t('git:choice.rebase', { upstream: up }),
        hint: t('git:choice.rebaseHint', { count: b.ahead }),
        run: () => void act({ type: 'pull-rebase', wd: wd.path }, t('git:action.rebase')),
      })
    }
    if (hasRemote && b.behind === 0 && (b.ahead > 0 || !up))
      out.push({
        id: 'push',
        primary: true,
        label: up ? t('git:choice.push', { count: b.ahead, upstream: up }) : t('git:choice.publish'),
        hint: up ? undefined : t('git:choice.publishHint', { branch: b.name }),
        run: () => void act({ type: 'push', wd: wd.path }, t('git:action.push')),
      })
  } else {
    if (checkedOut)
      out.push({
        id: 'goto',
        primary: true,
        label: t('git:choice.gotoWorkdir', { name: checkedOut.name }),
        hint: t('git:choice.gotoWorkdirHint', { branch: b.name }),
        run: () => d.onSelectWd(checkedOut.path),
      })
    else if (wd)
      out.push({
        id: 'checkout',
        primary: true,
        label: t('git:choice.checkout', { wd: wd.name }),
        hint: target ? t('git:choice.checkoutHint', { wd: wd.name, from: target, to: b.name }) : undefined,
        run: () => checkout(b, d),
      })
    if (!checkedOut && up && b.behind > 0 && b.ahead === 0)
      out.push({
        id: 'update',
        label: t('git:choice.update', { count: b.behind, upstream: up }),
        hint: t('git:choice.updateHint'),
        run: () => void act({ type: 'update-branch', branch: b.name, repo }, t('git:action.pull')),
      })
    if (wd && target && target !== b.name)
      out.push({
        id: 'merge',
        label: t('git:choice.merge', { source: b.name, target }),
        hint: t('git:choice.mergeHint', { wd: wd.name }),
        run: () => d.onMerge(b.name),
      })
    if (hasRemote && (b.ahead > 0 || !up) && (!up || b.behind === 0))
      out.push({
        id: 'push',
        label: up ? t('git:choice.push', { count: b.ahead, upstream: up }) : t('git:choice.publish'),
        hint: up ? undefined : t('git:choice.publishHint', { branch: b.name }),
        run: () => void act({ type: 'push-branch', branch: b.name, repo }, t('git:action.push')),
      })
  }

  out.push({
    id: 'log',
    label: t('git:choice.showLog', { branch: b.name }),
    run: () => d.onShowLog(b.name),
  })
  out.push({
    id: 'branch',
    label: t('git:choice.newBranch', { branch: b.name }),
    run: () => d.onNewBranch(b.name),
  })
  if (!checkedOut && overview.main)
    out.push({
      id: 'worktree',
      label: t('git:choice.worktree'),
      hint: t('git:choice.worktreeHint'),
      run: () =>
        void act(
          { type: 'add-worktree', branch: b.name, from: b.name, newBranch: false },
          t('git:action.addWorktree'),
        ),
    })
  if (!checkedOut)
    out.push({
      id: 'delete',
      danger: true,
      label: t('git:choice.delete', { branch: b.name }),
      hint: t('git:choice.deleteHint'),
      run: () => void act({ type: 'delete-branch', branch: b.name, repo }, t('git:action.delete')),
    })
  return out
}

export function remoteChoices(r: GitRemoteBranch, d: ChoiceDeps): GitChoice[] {
  const { wd } = d
  const out: GitChoice[] = []
  const target = wd?.branch ?? null
  const local = localName(r)
  const at = workdirOf(local, d)
  if (at && at.path !== wd?.path)
    out.push({
      id: 'goto',
      primary: true,
      label: t('git:choice.gotoWorkdir', { name: at.name }),
      hint: t('git:choice.gotoWorkdirHint', { branch: local }),
      run: () => checkout(r, d),
    })
  else if (wd && local !== target)
    out.push({
      id: 'checkout',
      primary: true,
      label: t('git:choice.checkoutRemote', { wd: wd.name }),
      hint: t('git:choice.checkoutRemoteHint', { local, remote: r.name }),
      run: () => checkout(r, d),
    })
  if (wd && target)
    out.push({
      id: 'merge',
      label: t('git:choice.merge', { source: r.name, target }),
      hint: t('git:choice.mergeHint', { wd: wd.name }),
      run: () => d.onMerge(r.name),
    })
  out.push({ id: 'log', label: t('git:choice.showLog', { branch: r.name }), run: () => d.onShowLog(r.name) })
  out.push({
    id: 'branch',
    label: t('git:choice.newBranch', { branch: r.name }),
    run: () => d.onNewBranch(r.name),
  })
  return out
}

export function workdirChoices(w: GitWorkdir, d: ChoiceDeps): GitChoice[] {
  const out: GitChoice[] = [
    {
      id: 'terminal',
      label: t('git:choice.terminal', { name: w.name }),
      run: () => void d.act({ type: 'open-terminal', wd: w.path }, t('git:action.terminal')),
    },
  ]
  if (w.kind === 'worktree')
    out.push({
      id: 'remove',
      danger: true,
      label: t('git:choice.removeWorktree'),
      hint: t('git:choice.removeWorktreeHint'),
      run: () => void d.act({ type: 'remove-worktree', wd: w.path }, t('git:action.removeWorktree')),
    })
  return out
}

export function tagChoices(tag: GitTag, d: ChoiceDeps): GitChoice[] {
  const repo = d.overview.repo
  const out: GitChoice[] = [
    { id: 'log', label: t('git:choice.showLog', { branch: tag.name }), run: () => d.onShowLog(tag.name) },
    {
      id: 'branch',
      label: t('git:choice.newBranch', { branch: tag.name }),
      run: () => d.onNewBranch(tag.name),
    },
  ]
  if (d.overview.remotes.length > 0)
    out.push({
      id: 'push',
      label: t('git:choice.pushTag'),
      hint: t('git:choice.pushTagHint'),
      run: () => void d.act({ type: 'push-tag', name: tag.name, repo }, t('git:action.push')),
    })
  out.push({
    id: 'delete',
    danger: true,
    label: t('git:choice.deleteTag', { name: tag.name }),
    hint: t('git:choice.deleteTagHint'),
    run: () => void d.act({ type: 'delete-tag', name: tag.name, repo }, t('git:action.delete')),
  })
  return out
}

export function stashChoices(s: GitStash, wd: string, act: Act): GitChoice[] {
  return [
    {
      id: 'pop',
      primary: true,
      label: t('git:choice.stashPop'),
      hint: t('git:choice.stashPopHint'),
      run: () => void act({ type: 'stash-apply', wd, hash: s.hash, drop: true }, t('git:action.stashApply')),
    },
    {
      id: 'apply',
      label: t('git:choice.stashApply'),
      hint: t('git:choice.stashApplyHint'),
      run: () => void act({ type: 'stash-apply', wd, hash: s.hash, drop: false }, t('git:action.stashApply')),
    },
    {
      id: 'drop',
      danger: true,
      label: t('git:choice.stashDrop'),
      hint: t('git:choice.deleteHint'),
      run: () => void act({ type: 'stash-drop', wd, hash: s.hash }, t('git:action.delete')),
    },
  ]
}

const ICONS: Record<string, MenuIcon> = {
  pull: 'download',
  update: 'download',
  push: 'upload',
  goto: 'folder',
  log: 'clock',
  branch: 'branch',
  terminal: 'terminal',
  pop: 'undo',
  delete: 'trash',
  drop: 'trash',
  remove: 'trash',
}

/** Dieselben Aktionen als Kontextmenü (Rechtsklick); was dabei passiert, steht im Tooltip. */
export async function popupChoices(choices: GitChoice[]): Promise<void> {
  const items = choices.flatMap((c, i): MenuItem[] => [
    // Was den Branch selbst ändert, von Ansehen und Ableiten trennen; Löschen steht für sich.
    ...(c.danger || (c.id === 'log' && i > 0) ? [{ separator: true } as const] : []),
    { id: c.id, label: c.label, hint: c.hint, danger: c.danger, icon: ICONS[c.id] },
  ])
  const id = await showMenu(items)
  choices.find((c) => c.id === id)?.run()
}
