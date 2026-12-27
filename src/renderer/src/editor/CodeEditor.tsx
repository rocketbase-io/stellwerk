import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { t as tr } from '@shared/i18n'
import { lineChanges, revertLines } from '@shared/textdiff'
import { EDITOR_OPTIONS, monaco } from './monaco'
import {
  diskContentOf,
  getGroup,
  getModel,
  notify,
  recordNav,
  saveViewState,
  showDiff,
  toggleDiff,
  type DiffKind,
  type DiffSource,
  type GroupEditor,
} from './state'
import { getFontSize, onFontSize } from '../terminal/registry'
import { attachEditorMenu, attachReadOnlyMenu } from './editorMenu'
import { openHierarchy } from './Hierarchy'
import {
  breakpointsOf,
  debugAction,
  isDebugging,
  setBreakpoints,
  stoppedAt,
  subscribeDebug,
  toggleBreakpoint,
} from './debug/debug'
import { openHistory } from './History'
import { requestBranchCompare } from './toolPanes'
import type { BlameLine } from '@shared/types'
import { getSettings, onSettings, updateSettings, type EditorSettings } from './settings'
import { IS_MAC } from '../format'
import { editorCommand } from './commands'

interface Props {
  g: GroupEditor
  path: string
  diff: DiffKind
  diffSource?: DiffSource
  visible: boolean
  /** Hälfte mit dem Fokus – nur sie holt ihn sich und führt Sprünge aus. */
  focused: boolean
  readOnly: boolean
  /** Registriert Zugriff auf den aktiven Editor (für Befehle, Statuszeile und Fokus). */
  onEditor(ed: monaco.editor.ICodeEditor | null): void
  /** Auswahl bzw. Datei an eine Claude-Session der Gruppe schicken. */
  onSendToClaude(): void
}

/** Optionen aus den Editor-Einstellungen. */
function settingsOptions(s: EditorSettings): monaco.editor.IEditorOptions {
  return {
    fontSize: s.fontSize ?? getFontSize(),
    wordWrap: s.wordWrap ? 'on' : 'off',
    minimap: { ...EDITOR_OPTIONS.minimap, enabled: s.minimap },
    renderWhitespace: s.whitespace ? 'all' : 'selection',
    inlayHints: { enabled: s.inlayHints ? 'on' : 'off', fontSize: 0, padding: true },
    codeLens: s.codeLens,
  }
}

/** Monaco-Editor einer Gruppe: ein Editor, Modelle werden je Datei getauscht; Diff-Editor bei Bedarf. */
export function CodeEditor({
  g,
  path,
  diff,
  diffSource,
  visible,
  focused,
  readOnly,
  onEditor,
  onSendToClaude,
}: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const hostRef = useRef<HTMLDivElement>(null)
  const diffHostRef = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const currentPath = useRef<string | null>(null)
  const entry = getModel(g.groupId, path)
  const model = entry?.model ?? null
  const [headMissing, setHeadMissing] = useState(false)
  const sendRef = useRef(onSendToClaude)
  const groupRef = useRef(g.groupId)
  const focusedRef = useRef(focused)
  useEffect(() => {
    focusedRef.current = focused
    sendRef.current = onSendToClaude
    groupRef.current = g.groupId
  })
  /** Gerade läuft ein Sprung aus Zurück/Vorwärts – nicht erneut merken. */
  const navigating = useRef(false)
  const gitKeys = useRef<{
    changed: monaco.editor.IContextKey<boolean>
    tracked: monaco.editor.IContextKey<boolean>
  } | null>(null)
  // Git-Aktionen im Kontextmenü nur, wenn die Datei Änderungen hat (zurücksetzen nur bei versionierten Dateien).
  const gitMark = g.marks[path]
  const gitMarkRef = useRef(gitMark)
  useEffect(() => {
    // Vor dem Effekt, der den Editor anlegt (Reihenfolge der Effekte) – dort gilt der Startwert.
    gitMarkRef.current = gitMark
    gitKeys.current?.changed.set(!!gitMark)
    gitKeys.current?.tracked.set(!!gitMark && gitMark !== 'U' && gitMark !== 'A')
  }, [gitMark])

  // Editor einmal anlegen.
  useEffect(() => {
    const ed = monaco.editor.create(hostRef.current!, {
      ...EDITOR_OPTIONS,
      ...settingsOptions(getSettings()),
      model: null,
    })
    edRef.current = ed
    const menu = attachEditorMenu(ed, () => groupRef.current)
    const apply = (): void => {
      const o = settingsOptions(getSettings())
      ed.updateOptions(o)
      diffRef.current?.updateOptions({ fontSize: o.fontSize, wordWrap: o.wordWrap })
    }
    const offFont = onFontSize(apply)
    const offSettings = onSettings(apply)
    const send = ed.addAction({
      id: 'stellwerk.sendToClaude',
      label: tr('editor:code.sendToClaude'),
      contextMenuGroupId: '0_stellwerk',
      contextMenuOrder: 1,
      run: () => sendRef.current(),
    })
    // Hierarchien wie in IntelliJ: ⌃⌥H Aufrufe, ⌃H Typen. `WinCtrl` ist nur auf dem Mac die Control-Taste, sonst
    // die Windows-Taste – dort gilt Strg+Alt+H für Aufrufe. Strg+H bleibt dort „Ersetzen“ (Monaco, wie in VS Code),
    // die Typen liegen deshalb auf Alt+Umschalt+H.
    const CTRL = IS_MAC ? monaco.KeyMod.WinCtrl : monaco.KeyMod.CtrlCmd
    const TYPE_KEY = IS_MAC
      ? monaco.KeyMod.WinCtrl | monaco.KeyCode.KeyH
      : monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyH
    const hierarchy = (kind: 'call' | 'type') => async (e: monaco.editor.ICodeEditor) => {
      const model = e.getModel()
      const at = e.getPosition()
      if (model && at && !(await openHierarchy(model, at, kind)))
        notify(groupRef.current, tr('editor:hierarchy.none'))
    }
    // Das Menü belegt außerhalb von macOS Strg+Umschalt+S (Strg+S gehört im Terminal der Shell). Im Editor soll
    // Strg+S trotzdem speichern – als Monaco-Befehl gilt es nur, wenn der Editor den Fokus hat.
    const saveKey = IS_MAC
      ? null
      : ed.addAction({
          id: 'stellwerk.save',
          label: tr('editor:cmd.save'),
          keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
          run: () => editorCommand(groupRef.current, 'save'),
        })
    const hierActions = [
      ed.addAction({
        id: 'stellwerk.callHierarchy',
        label: tr('editor:hierarchy.showCall'),
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 90,
        keybindings: [CTRL | monaco.KeyMod.Alt | monaco.KeyCode.KeyH],
        run: hierarchy('call'),
      }),
      ed.addAction({
        id: 'stellwerk.typeHierarchy',
        label: tr('editor:hierarchy.showType'),
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 91,
        keybindings: [TYPE_KEY],
        run: hierarchy('type'),
      }),
    ]
    // Debugger wie in IntelliJ: ⌘F8 Breakpoint, F9 weiter, F8 drüber, F7 hinein, ⇧F8 heraus, ⌘F2 beenden.
    const debugging = ed.createContextKey<boolean>('stellwerkDebugging', false)
    const offDebug = subscribeDebug(() => debugging.set(isDebugging(groupRef.current)))
    const dbg = (id: string, key: number, a: Parameters<typeof debugAction>[1]): monaco.IDisposable =>
      ed.addAction({
        id: `stellwerk.debug.${id}`,
        label: tr(`editor:debug.${id}` as 'editor:debug.continue'),
        precondition: 'stellwerkDebugging',
        keybindings: [key],
        run: () => debugAction(groupRef.current, a),
      })
    const debugActions = [
      dbg('continue', monaco.KeyCode.F9, 'continue'),
      dbg('stepOver', monaco.KeyCode.F8, 'next'),
      dbg('stepInto', monaco.KeyCode.F7, 'stepIn'),
      dbg('stepOut', monaco.KeyMod.Shift | monaco.KeyCode.F8, 'stepOut'),
      dbg('stop', monaco.KeyMod.CtrlCmd | monaco.KeyCode.F2, 'stop'),
      ed.addAction({
        id: 'stellwerk.debug.toggleBreakpoint',
        label: tr('editor:debug.toggleBreakpoint'),
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F8],
        run: (e) => {
          const p = currentPath.current
          const at = e.getPosition()
          if (p && at) toggleBreakpoint(groupRef.current, p, at.lineNumber)
        },
      }),
    ]
    // Git zur offenen Datei (wie das Git-Untermenü in IntelliJ). Zurücksetzen ändert nur den Editor (⌘Z geht),
    // gespeichert wird wie sonst auch.
    const gitChanged = ed.createContextKey<boolean>('stellwerkGitChanged', false)
    const gitTracked = ed.createContextKey<boolean>('stellwerkGitTracked', false)
    gitKeys.current = { changed: gitChanged, tracked: gitTracked }
    const m0 = gitMarkRef.current
    gitChanged.set(!!m0)
    gitTracked.set(!!m0 && m0 !== 'U' && m0 !== 'A')
    const head = async (): Promise<string | null> => {
      const p = currentPath.current
      return p ? window.stellwerk.gitHead(groupRef.current, p).catch(() => null) : null
    }
    // Annotieren (git blame) wie in IntelliJ: Datum und Autor je Zeile in der Spalte der Zeilennummern, Commit beim
    // Überfahren. Bearbeiten oder Dateiwechsel blendet es aus (die Zeilen passen dann nicht mehr).
    const blame = {
      on: false,
      decos: ed.createDecorationsCollection(),
      off(): void {
        if (!this.on) return
        this.on = false
        this.decos.clear()
        ed.updateOptions({ lineNumbers: 'on', lineNumbersMinChars: EDITOR_OPTIONS.lineNumbersMinChars ?? 5 })
      },
      async show(): Promise<void> {
        const p = currentPath.current
        const model = ed.getModel()
        if (!p || !model) return
        const lines = await window.stellwerk.gitBlame(groupRef.current, p).catch(() => null)
        if (!lines?.length || ed.getModel() !== model)
          return notify(groupRef.current, tr('editor:git.blameNone'))
        const byLine = new Map(lines.map((l) => [l.line, l]))
        const label = (l: BlameLine | undefined): string => {
          if (!l) return ''
          if (/^0+$/.test(l.hash)) return tr('editor:git.uncommitted')
          const d = new Date(l.time)
          const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
          return `${date} ${l.author.length > 14 ? `${l.author.slice(0, 13)}…` : l.author}`
        }
        this.on = true
        ed.updateOptions({ lineNumbers: (n) => label(byLine.get(n)), lineNumbersMinChars: 22 })
        this.decos.set(
          lines
            .filter((l) => !/^0+$/.test(l.hash))
            .map((l) => ({
              range: new monaco.Range(l.line, 1, l.line, 1),
              options: {
                lineNumberHoverMessage: {
                  value: `**${l.summary.replace(/[*_`[\]]/g, '\\$&')}**\n\n${l.hash.slice(0, 10)} · ${l.author} · ${new Date(l.time).toLocaleString()}`,
                },
                lineNumberClassName: 'blame-on',
              },
            })),
        )
      },
    }
    const blameOff = [ed.onDidChangeModel(() => blame.off()), ed.onDidChangeModelContent(() => blame.off())]
    const gitActions = [
      ed.addAction({
        id: 'stellwerk.git.diff',
        label: tr('editor:git.showDiff'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 1,
        precondition: 'stellwerkGitChanged',
        run: () => {
          if (currentPath.current) showDiff(groupRef.current, currentPath.current)
        },
      }),
      ed.addAction({
        id: 'stellwerk.git.rollbackLines',
        label: tr('editor:git.rollbackLines'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 2,
        precondition: 'stellwerkGitChanged && stellwerkGitTracked',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
        run: async (e) => {
          const model = e.getModel()
          const sel = e.getSelection()
          const base = await head()
          if (!model || !sel || base == null) return
          const next = revertLines(base, model.getValue(), sel.startLineNumber, sel.endLineNumber)
          if (next === null) return notify(groupRef.current, tr('editor:git.nothingToRollback'))
          e.pushUndoStop()
          e.executeEdits('git-rollback', [{ range: model.getFullModelRange(), text: next }])
          e.pushUndoStop()
        },
      }),
      ed.addAction({
        id: 'stellwerk.git.rollbackFile',
        label: tr('editor:git.rollbackFile'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 3,
        precondition: 'stellwerkGitChanged && stellwerkGitTracked',
        run: async (e) => {
          const model = e.getModel()
          const base = await head()
          if (!model || base == null) return
          if (currentPath.current)
            void window.stellwerk
              .historyRecord(groupRef.current, currentPath.current, model.getValue(), 'revert')
              .catch(() => {})
          e.pushUndoStop()
          e.executeEdits('git-rollback', [{ range: model.getFullModelRange(), text: base }])
          e.pushUndoStop()
          notify(groupRef.current, tr('editor:git.rolledBackKey', { key: IS_MAC ? '⌘Z' : 'Ctrl+Z' }))
        },
      }),
      ed.addAction({
        id: 'stellwerk.git.stage',
        label: tr('editor:git.stage'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 4,
        precondition: 'stellwerkGitChanged',
        run: async () => {
          const p = currentPath.current
          const g = getGroup(groupRef.current)
          if (!p || !g) return
          const r = await window.stellwerk
            .gitAction(g.groupId, { type: 'stage', wd: g.root, paths: [p] })
            .catch((err: unknown) => ({ ok: false, message: String(err) }))
          notify(g.groupId, r.ok ? tr('editor:git.staged') : r.message, !r.ok)
        },
      }),
      ed.addAction({
        id: 'stellwerk.git.annotate',
        label: tr('editor:git.annotate'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 5,
        run: () => (blame.on ? blame.off() : blame.show()),
      }),
      ed.addAction({
        id: 'stellwerk.git.history',
        label: tr('editor:git.history'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 6,
        run: () => {
          if (currentPath.current) openHistory(groupRef.current, currentPath.current)
        },
      }),
      ed.addAction({
        id: 'stellwerk.git.compareBranch',
        label: tr('editor:git.compareBranch'),
        contextMenuGroupId: '1_git',
        contextMenuOrder: 7,
        run: () => {
          if (currentPath.current) requestBranchCompare(groupRef.current, currentPath.current)
        },
      }),
    ]
    // ⌥Z: Zeilenumbruch umschalten (wie VS Code).
    const wrap = ed.addAction({
      id: 'stellwerk.toggleWrap',
      label: tr('editor:code.toggleWrap'),
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
      run: () => updateSettings({ wordWrap: !getSettings().wordWrap }),
    })
    // Sprünge merken (für Zurück/Vorwärts): Mausklick oder Befehl weit weg von der bisherigen Stelle.
    let last = ed.getPosition()
    const cursor = ed.onDidChangeCursorPosition((e) => {
      const p = currentPath.current
      if (
        p &&
        last &&
        !navigating.current &&
        e.reason === monaco.editor.CursorChangeReason.Explicit &&
        e.source !== 'keyboard' &&
        Math.abs(e.position.lineNumber - last.lineNumber) > 10
      )
        recordNav(groupRef.current, { path: p, line: last.lineNumber, col: last.column })
      last = e.position
    })
    const modelChange = ed.onDidChangeModel(() => {
      last = ed.getPosition()
    })
    return () => {
      // Cursor/Scroll der offenen Datei merken (z. B. alle Tabs zu, Wechsel auf eine Binärdatei).
      if (currentPath.current) saveViewState(groupRef.current, currentPath.current, ed.saveViewState())
      offFont()
      offSettings()
      menu.dispose()
      send.dispose()
      gitActions.forEach((a) => a.dispose())
      blameOff.forEach((d) => d.dispose())
      hierActions.forEach((a) => a.dispose())
      saveKey?.dispose()
      debugActions.forEach((a) => a.dispose())
      offDebug()
      wrap.dispose()
      cursor.dispose()
      modelChange.dispose()
      ed.dispose()
      diffRef.current?.dispose()
      diffRef.current = null
      edRef.current = null
    }
  }, [])

  useEffect(() => {
    edRef.current?.updateOptions({ readOnly })
  }, [readOnly])

  // Modell tauschen, Cursor/Scroll je Datei merken, Dateiwechsel im Verlauf merken.
  useEffect(() => {
    const ed = edRef.current
    if (!ed || diff) return
    if (ed.getModel() === model) return
    const prev = currentPath.current
    if (prev) {
      saveViewState(g.groupId, prev, ed.saveViewState())
      const pos = ed.getPosition()
      if (pos && !navigating.current && prev !== path)
        recordNav(g.groupId, { path: prev, line: pos.lineNumber, col: pos.column })
    }
    ed.setModel(model)
    currentPath.current = model ? path : null
    if (model && entry?.viewState) ed.restoreViewState(entry.viewState)
    if (model && visible && focused) ed.focus()
  }, [model, path, diff, g.groupId, entry, visible, focused])

  // Diff gegen HEAD bzw. gegen den Stand auf der Platte. Der Diff-Editor wird nur beim Öffnen aufgebaut; ändert sich
  // git (Commit) oder die Platte, bekommt nur die linke Seite neuen Text – sonst flackert er und verliert die Position.
  const diffJumped = useRef('')
  const originalRef = useRef<monaco.editor.ITextModel | null>(null)
  const repoPath = diffSource?.repoPath
  const loadBase = useCallback((): Promise<string | null> => {
    if (!diff) return Promise.resolve(null)
    return diff === 'head'
      ? window.stellwerk.gitHead(g.groupId, path)
      : diff.startsWith('rev:')
        ? window.stellwerk.gitFileAt(g.groupId, path, diff.slice(4), repoPath).catch(() => null)
        : diff.startsWith('local:')
          ? window.stellwerk.historyRead(g.groupId, path, diff.slice(6)).catch(() => null)
          : Promise.resolve(diskContentOf(g.groupId, path))
  }, [diff, g.groupId, path, repoPath])
  useEffect(() => {
    if (!diff || !model) {
      diffJumped.current = ''
      return
    }
    let cancelled = false
    let original: monaco.editor.ITextModel | null = null
    let unhook: monaco.IDisposable | null = null
    void loadBase().then((base) => {
      if (cancelled) return
      setHeadMissing(base === null)
      if (!diffRef.current) {
        diffRef.current = monaco.editor.createDiffEditor(diffHostRef.current!, {
          ...EDITOR_OPTIONS,
          ...settingsOptions(getSettings()),
          renderSideBySide: true,
          useInlineViewWhenSpaceIsLimited: true,
          originalEditable: false,
          renderOverviewRuler: false,
          minimap: { enabled: false },
        })
        attachEditorMenu(diffRef.current.getModifiedEditor(), () => groupRef.current)
        attachReadOnlyMenu(diffRef.current.getOriginalEditor())
      }
      const first = diffJumped.current !== `${path}|${diff}`
      diffJumped.current = `${path}|${diff}`
      original = monaco.editor.createModel(base ?? '', model.getLanguageId())
      originalRef.current = original
      // Tab im Diff zu (Modell wird freigegeben, bevor dieser Effekt aufräumt): den Diff vorher lösen, sonst wirft
      // Monaco „TextModel got disposed before DiffEditorWidget model got reset“. Vor setModel anmelden, damit
      // dieser Hörer vor dem des Diff-Editors läuft.
      unhook = model.onWillDispose(() => diffRef.current?.setModel(null))
      diffRef.current.setModel({ original, modified: model })
      const mod = diffRef.current.getModifiedEditor()
      onEditor(mod)
      if (!first) return
      // Zur ersten Änderung springen, sobald der Diff berechnet ist.
      const sub = diffRef.current.onDidUpdateDiff(() => {
        sub.dispose()
        const change = diffRef.current?.getLineChanges()?.[0]
        if (change) mod.revealLineInCenter(change.modifiedStartLineNumber || change.originalStartLineNumber)
      })
      if (focusedRef.current) mod.focus()
    })
    return () => {
      cancelled = true
      unhook?.dispose()
      diffRef.current?.setModel(null)
      if (originalRef.current === original) originalRef.current = null
      original?.dispose()
    }
  }, [diff, model, path, onEditor, loadBase])

  // Nach einem Commit gegen das neue HEAD vergleichen bzw. den neuen Plattenstand zeigen – nur bei echter Änderung.
  useEffect(() => {
    if (!diff || !model) return
    let cancelled = false
    void loadBase().then((base) => {
      const original = originalRef.current
      if (cancelled || !original || original.isDisposed()) return
      setHeadMissing(base === null)
      if (original.getValue() !== (base ?? '')) original.setValue(base ?? '')
    })
    return () => {
      cancelled = true
    }
  }, [diff, model, loadBase, g.gitVersion, g.diskChanged])

  useEffect(() => {
    if (!diff) onEditor(edRef.current)
  }, [diff, onEditor, model])

  // Beim Einblenden neu messen und fokussieren.
  useEffect(() => {
    if (!visible) return
    const frame = requestAnimationFrame(() => {
      edRef.current?.layout()
      diffRef.current?.layout()
      if (!focusedRef.current) return
      if (diff) diffRef.current?.getModifiedEditor().focus()
      else edRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [visible, diff])

  // Breakpoints (Klick in die Spalte links der Zeilennummern, ⌘F8) und die Zeile, an der der Debugger steht.
  useEffect(() => {
    const ed = edRef.current
    if (!ed || !model || diff) return
    const root = g.root
    const groupId = g.groupId
    const bpDeco = ed.createDecorationsCollection()
    const atDeco = ed.createDecorationsCollection()
    const render = (): void => {
      if (ed.getModel() !== model) return
      const lines = breakpointsOf(root, path)
      ed.updateOptions({ glyphMargin: model.getLanguageId() === 'java' || lines.length > 0 })
      bpDeco.set(
        lines.map((l) => ({
          range: new monaco.Range(l, 1, l, 1),
          options: {
            glyphMarginClassName: 'bp-glyph',
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
      )
      const at = stoppedAt(groupId)
      atDeco.set(
        at && at.path === path
          ? [
              {
                range: new monaco.Range(at.line, 1, at.line, 1),
                options: { isWholeLine: true, className: 'dbg-line', glyphMarginClassName: 'dbg-arrow' },
              },
            ]
          : [],
      )
    }
    render()
    const unsub = subscribeDebug(render)
    const mouse = ed.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position) return
      toggleBreakpoint(groupId, path, e.target.position.lineNumber)
    })
    // Bearbeiten verschiebt Zeilen: die Breakpoints wandern mit ihren Dekorationen.
    let timer = 0
    const sub = model.onDidChangeContent(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (ed.getModel() !== model) return
        const lines = bpDeco.getRanges().map((r) => r.startLineNumber)
        if (lines.length) setBreakpoints(groupId, path, lines)
      }, 300)
    })
    return () => {
      window.clearTimeout(timer)
      unsub()
      mouse.dispose()
      sub.dispose()
      bpDeco.clear()
      atDeco.clear()
    }
  }, [model, path, diff, g.groupId, g.root])

  // Git-Änderungen am Rand (gegen HEAD), nach Tippen kurz verzögert.
  const mark = g.marks[path]
  const [gutterOn, setGutterOn] = useState(getSettings().gitGutter)
  useEffect(() => onSettings(() => setGutterOn(getSettings().gitGutter)), [])
  useEffect(() => {
    const ed = edRef.current
    if (!ed || !model || diff || !gutterOn || !mark || mark === 'U' || mark === 'A') return
    let head: string | null | undefined
    let cancelled = false
    const deco = ed.createDecorationsCollection()
    let timer = 0
    const render = (): void => {
      if (cancelled || head == null || ed.getModel() !== model) return
      const changes = lineChanges(head.split(/\r?\n/), model.getLinesContent())
      if (!changes) return deco.clear()
      deco.set(
        changes.map((c) => ({
          range: new monaco.Range(Math.max(1, c.start), 1, Math.max(1, c.end), 1),
          options: {
            isWholeLine: true,
            linesDecorationsClassName: `gutter-${c.kind}${c.kind === 'deleted' && c.start === 0 ? ' top' : ''}`,
            overviewRuler: {
              color: c.kind === 'added' ? '#1f8a4399' : c.kind === 'deleted' ? '#ff4b4b99' : '#ff7a3d99',
              position: monaco.editor.OverviewRulerLane.Left,
            },
          },
        })),
      )
    }
    void window.stellwerk.gitHead(g.groupId, path).then((h) => {
      head = h
      render()
    })
    const sub = model.onDidChangeContent(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(render, 300)
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      sub.dispose()
      deco.clear()
    }
  }, [model, path, diff, g.groupId, g.gitVersion, mark, gutterOn])

  // Sprung (Suche, Link, Folgen, Zurück) – jeder Sprung nur einmal (sonst springt ein später wieder
  // geöffnetes File zurück).
  const handledReveal = useRef(0)
  useEffect(() => {
    const r = g.reveal
    const ed = diff ? diffRef.current?.getModifiedEditor() : edRef.current
    // Der Sprung gilt der Hälfte mit dem Fokus; die andere holt ihn später nicht nach.
    if (r && !focused) handledReveal.current = r.at
    if (!r || r.at === handledReveal.current || r.path !== path || !ed || ed.getModel() !== model || !model)
      return
    const line = Math.min(Math.max(1, r.line), model.getLineCount())
    const text = model.getLineContent(line)
    // Der Suchtext ist evtl. gekürzt – den Treffer im echten Zeilentext suchen.
    const at = r.match ? text.toLowerCase().indexOf(r.match.toLowerCase()) : -1
    const col = r.col > 0 ? Math.min(r.col, text.length + 1) : 1
    const range =
      at >= 0
        ? new monaco.Range(line, at + 1, line, at + 1 + r.match.length)
        : new monaco.Range(line, col, line, col)
    let deco: monaco.editor.IEditorDecorationsCollection | null = null
    // Erst nach dem Modellwechsel/Layout scrollen, sonst geht der Sprung bei frisch geladenen Dateien verloren.
    const frame = requestAnimationFrame(() => {
      handledReveal.current = r.at
      const pos = ed.getPosition()
      if (!r.nav && pos && Math.abs(pos.lineNumber - line) > 2)
        recordNav(g.groupId, { path, line: pos.lineNumber, col: pos.column })
      navigating.current = r.nav
      ed.setSelection(range)
      ed.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth)
      navigating.current = false
      deco = ed.createDecorationsCollection([
        {
          range: new monaco.Range(line, 1, line, 1),
          options: { isWholeLine: true, className: 'reveal-line' },
        },
      ])
      if (r.focus) ed.focus()
    })
    const t = window.setTimeout(() => deco?.clear(), 1400)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(t)
    }
  }, [g.reveal, path, model, diff, g.groupId, focused])

  return (
    <div className="code-editor">
      {/* `monaco-component`: Monacos Farbvariablen auch hier – das Kontextmenü hängt neben dem Editor, nicht darin. */}
      <div
        ref={hostRef}
        className="monaco-host monaco-component"
        style={{ display: diff ? 'none' : 'block' }}
      />
      <div
        ref={diffHostRef}
        className="monaco-host monaco-component"
        style={{ display: diff ? 'block' : 'none' }}
      />
      {diff && (
        <div className="diff-note">
          {diff === 'disk'
            ? t('code.diskVsMine')
            : diff !== 'head'
              ? headMissing
                ? t('code.missingAt', { label: diffSource?.label ?? '' })
                : t('code.otherVsCurrent', { label: diffSource?.label ?? '' })
              : headMissing
                ? t('code.newFile')
                : t('code.headVsCurrent')}
          {diff !== 'disk' && (
            <button
              className="diff-close"
              title={t('code.closeDiff')}
              onClick={() => toggleDiff(g.groupId, path, diff)}
            >
              ×
            </button>
          )}
        </div>
      )}
    </div>
  )
}
