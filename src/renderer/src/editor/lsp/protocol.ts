// LSP-Typen (nur was gebraucht wird) und Umrechnung LSP ⇄ Monaco. LSP zählt ab 0, Monaco ab 1.
import { monaco } from '../monaco'
import { baseName } from '@shared/paths'
import { sameUriPath } from './paths'

export interface Position {
  line: number
  character: number
}
export interface Range {
  start: Position
  end: Position
}
export interface TextEdit {
  range: Range
  newText: string
}
export interface Location {
  uri: string
  range: Range
}
export interface LocationLink {
  targetUri: string
  targetRange: Range
  targetSelectionRange: Range
}
export interface CodeLens {
  range: Range
  command?: Command
  data?: unknown
}

export interface Command {
  title: string
  command: string
  arguments?: unknown[]
}
export interface MarkupContent {
  kind: 'markdown' | 'plaintext'
  value: string
}
export type MarkedString = string | { language: string; value: string }
export interface Diagnostic {
  range: Range
  severity?: 1 | 2 | 3 | 4
  code?: string | number
  source?: string
  message: string
  tags?: number[]
  data?: unknown
}
export interface CompletionItem {
  label: string
  labelDetails?: { detail?: string; description?: string }
  kind?: number
  tags?: number[]
  detail?: string
  documentation?: string | MarkupContent
  deprecated?: boolean
  preselect?: boolean
  sortText?: string
  filterText?: string
  insertText?: string
  insertTextFormat?: 1 | 2
  textEdit?: TextEdit | { newText: string; insert: Range; replace: Range }
  additionalTextEdits?: TextEdit[]
  commitCharacters?: string[]
  command?: Command
  data?: unknown
  /** LSP 3.17: Text für den Ersetzungsbereich aus `itemDefaults.editRange`. */
  textEditText?: string
}
export interface CompletionList {
  isIncomplete: boolean
  items: CompletionItem[]
  /** LSP 3.17: Werte, die für alle Einträge gelten (Tailwind schickt den Ersetzungsbereich nur hier). */
  itemDefaults?: {
    editRange?: Range | { insert: Range; replace: Range }
    insertTextFormat?: 1 | 2
    commitCharacters?: string[]
    data?: unknown
  }
}

/** Einträge mit den `itemDefaults` der Liste ergänzen (eigene Werte des Eintrags gehen vor). */
export function withItemDefaults(list: CompletionList): CompletionItem[] {
  const d = list.itemDefaults
  if (!d) return list.items
  return list.items.map((it) => {
    const out = { ...it }
    if (!out.textEdit && d.editRange) {
      const newText = out.textEditText ?? out.insertText ?? out.label
      out.textEdit = 'start' in d.editRange ? { range: d.editRange, newText } : { ...d.editRange, newText }
    }
    out.insertTextFormat ??= d.insertTextFormat
    out.commitCharacters ??= d.commitCharacters
    if (out.data === undefined && d.data !== undefined) out.data = d.data
    return out
  })
}
export interface Hover {
  contents: MarkupContent | MarkedString | MarkedString[]
  range?: Range
}
export interface SignatureHelp {
  signatures: {
    label: string
    documentation?: string | MarkupContent
    parameters?: { label: string | [number, number]; documentation?: string | MarkupContent }[]
    activeParameter?: number
  }[]
  activeSignature?: number
  activeParameter?: number
}
export interface DocumentSymbol {
  name: string
  detail?: string
  kind: number
  tags?: number[]
  deprecated?: boolean
  range: Range
  selectionRange: Range
  children?: DocumentSymbol[]
}
export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>
  documentChanges?: ({ textDocument: { uri: string }; edits: TextEdit[] } | { kind: string })[]
}
/** Tokenarten und -modifikatoren für semantische Färbung (Standard aus LSP 3.17). */
export const SEMANTIC_TYPES = [
  'namespace',
  'type',
  'class',
  'enum',
  'interface',
  'struct',
  'typeParameter',
  'parameter',
  'variable',
  'property',
  'enumMember',
  'event',
  'function',
  'method',
  'macro',
  'keyword',
  'modifier',
  'comment',
  'string',
  'number',
  'regexp',
  'operator',
  'decorator',
  'annotation',
]
export const SEMANTIC_MODIFIERS = [
  'declaration',
  'definition',
  'readonly',
  'static',
  'deprecated',
  'abstract',
  'async',
  'modification',
  'documentation',
  'defaultLibrary',
]

export interface InlayHint {
  position: Position
  label: string | { value: string; tooltip?: string | MarkupContent }[]
  kind?: 1 | 2
  tooltip?: string | MarkupContent
  paddingLeft?: boolean
  paddingRight?: boolean
}

export function toInlayHint(h: InlayHint): monaco.languages.InlayHint {
  return {
    position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
    label: typeof h.label === 'string' ? h.label : h.label.map((p) => ({ label: p.value })),
    kind:
      h.kind === 1
        ? monaco.languages.InlayHintKind.Type
        : h.kind === 2
          ? monaco.languages.InlayHintKind.Parameter
          : undefined,
    tooltip: h.tooltip ? toDoc(h.tooltip) : undefined,
    paddingLeft: h.paddingLeft,
    paddingRight: h.paddingRight,
  }
}

export interface WorkspaceSymbol {
  name: string
  kind: number
  containerName?: string
  location: { uri: string; range?: Range }
}

export type DocumentDiagnosticReport =
  { kind: 'full'; resultId?: string; items: Diagnostic[] } | { kind: 'unchanged'; resultId: string }

export interface CodeAction {
  title: string
  kind?: string
  diagnostics?: Diagnostic[]
  isPreferred?: boolean
  disabled?: { reason: string }
  edit?: WorkspaceEdit
  command?: Command
}

// ---------- Positionen ----------

export const toLspPosition = (p: monaco.IPosition): Position => ({
  line: p.lineNumber - 1,
  character: p.column - 1,
})

export const toLspRange = (r: monaco.IRange): Range => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
})

export const toRange = (r: Range): monaco.Range =>
  new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1)

// ---------- Inhalte ----------

export function toDoc(d: string | MarkupContent): string | monaco.IMarkdownString {
  if (typeof d === 'string') return d
  return d.kind === 'markdown' ? { value: d.value } : d.value
}

const marked = (m: MarkedString): monaco.IMarkdownString =>
  typeof m === 'string' ? { value: m } : { value: `\`\`\`${m.language}\n${m.value}\n\`\`\`` }

export function toHover(h: Hover): monaco.languages.Hover | null {
  const c = h.contents
  const contents = Array.isArray(c)
    ? c.map(marked)
    : typeof c === 'object' && 'kind' in c
      ? [{ value: c.kind === 'markdown' ? c.value : `\`\`\`\n${c.value}\n\`\`\`` }]
      : [marked(c)]
  const filled = contents.filter((x) => x.value.trim())
  return filled.length ? { contents: filled, range: h.range ? toRange(h.range) : undefined } : null
}

export function toSignatureHelp(h: SignatureHelp): monaco.languages.SignatureHelp {
  return {
    activeSignature: h.activeSignature ?? 0,
    activeParameter: h.activeParameter ?? h.signatures[h.activeSignature ?? 0]?.activeParameter ?? 0,
    signatures: h.signatures.map((s) => ({
      label: s.label,
      documentation: s.documentation ? toDoc(s.documentation) : undefined,
      parameters: (s.parameters ?? []).map((p) => ({
        label: p.label,
        documentation: p.documentation ? toDoc(p.documentation) : undefined,
      })),
      activeParameter: s.activeParameter,
    })),
  }
}

// ---------- Vervollständigung ----------

const KIND_NAMES = [
  '',
  'Text',
  'Method',
  'Function',
  'Constructor',
  'Field',
  'Variable',
  'Class',
  'Interface',
  'Module',
  'Property',
  'Unit',
  'Value',
  'Enum',
  'Keyword',
  'Snippet',
  'Color',
  'File',
  'Reference',
  'Folder',
  'EnumMember',
  'Constant',
  'Struct',
  'Event',
  'Operator',
  'TypeParameter',
] as const

function completionKind(k: number | undefined): monaco.languages.CompletionItemKind {
  const name = KIND_NAMES[k ?? 1] || 'Text'
  return monaco.languages.CompletionItemKind[name as keyof typeof monaco.languages.CompletionItemKind]
}

/** Liegt der Ersetzungsbereich einer Vervollständigung ganz in der Zeile `line`? (Sonst verwirft Monaco ihn.) */
export function onCursorLine(range: monaco.languages.CompletionItem['range'], line: number): boolean {
  const rs = 'insert' in range ? [range.insert, range.replace] : [range]
  return rs.every((r) => r.startLineNumber === line && r.endLineNumber === line)
}

export function toCompletion(it: CompletionItem, fallback: monaco.IRange): monaco.languages.CompletionItem {
  const te = it.textEdit
  const range: monaco.languages.CompletionItem['range'] = !te
    ? fallback
    : 'range' in te
      ? toRange(te.range)
      : { insert: toRange(te.insert), replace: toRange(te.replace) }
  const insertText = te?.newText ?? it.insertText ?? it.label
  return {
    label: it.labelDetails
      ? { label: it.label, detail: it.labelDetails.detail, description: it.labelDetails.description }
      : it.label,
    kind: completionKind(it.kind),
    tags: it.deprecated || it.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
    detail: it.detail,
    documentation: it.documentation ? toDoc(it.documentation) : undefined,
    sortText: it.sortText,
    filterText: it.filterText,
    preselect: it.preselect,
    insertText,
    insertTextRules:
      it.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range,
    commitCharacters: it.commitCharacters,
    additionalTextEdits: it.additionalTextEdits?.map((e) => ({ range: toRange(e.range), text: e.newText })),
    command: it.command
      ? { id: it.command.command, title: it.command.title, arguments: it.command.arguments }
      : undefined,
  }
}

/** Editor-Befehle unverändert, Server-Befehle über unseren Ausführer (schickt `workspace/executeCommand`). */
export function mapCommand(
  c: monaco.languages.Command,
  target: unknown[],
  exec: string,
): monaco.languages.Command | undefined {
  if (c.id.startsWith('editor.')) return c
  // Rückmeldungen an den Server („Auswahl getroffen“) ohne sichtbare Wirkung: weglassen.
  if (c.id === 'java.completion.onDidSelect' || c.id === '_typescript.didOrganizeImports') return undefined
  return {
    id: exec,
    title: c.title,
    arguments: [...target, { title: c.title, command: c.id, arguments: c.arguments }],
  }
}

// ---------- Diagnosen, Symbole, Aktionen ----------

const SEVERITY: Record<number, monaco.MarkerSeverity> = {
  1: monaco.MarkerSeverity.Error,
  2: monaco.MarkerSeverity.Warning,
  3: monaco.MarkerSeverity.Info,
  4: monaco.MarkerSeverity.Hint,
}

export function toMarker(d: Diagnostic): monaco.editor.IMarkerData {
  const r = toRange(d.range)
  return {
    ...r,
    severity: SEVERITY[d.severity ?? 1],
    message: d.message,
    source: d.source ?? 'Java',
    code: d.code === undefined ? undefined : String(d.code),
    tags: d.tags?.map((t) => (t === 1 ? monaco.MarkerTag.Unnecessary : monaco.MarkerTag.Deprecated)),
  }
}

export function sameDiagnostic(d: Diagnostic, m: monaco.editor.IMarkerData): boolean {
  const r = toRange(d.range)
  return (
    d.message === m.message &&
    r.startLineNumber === m.startLineNumber &&
    r.startColumn === m.startColumn &&
    r.endLineNumber === m.endLineNumber &&
    r.endColumn === m.endColumn
  )
}

export function toSymbol(s: DocumentSymbol): monaco.languages.DocumentSymbol {
  return {
    name: s.name,
    detail: s.detail ?? '',
    kind: Math.max(0, s.kind - 1) as monaco.languages.SymbolKind,
    tags: s.deprecated || s.tags?.includes(1) ? [monaco.languages.SymbolTag.Deprecated] : [],
    range: toRange(s.range),
    selectionRange: toRange(s.selectionRange),
    children: s.children?.map(toSymbol),
  }
}

/** Textänderungen je Datei-URI. Anlegen/Umbenennen von Dateien und geschlossene Dateien: `workspaceEdit.ts`. */
export function editsByUri(e: WorkspaceEdit): Map<string, TextEdit[]> {
  const out = new Map<string, TextEdit[]>()
  for (const [uri, edits] of Object.entries(e.changes ?? {})) out.set(uri, edits)
  for (const c of e.documentChanges ?? [])
    if ('textDocument' in c) out.set(c.textDocument.uri, [...(out.get(c.textDocument.uri) ?? []), ...c.edits])
  return out
}

export function toMonacoEdit(
  e: WorkspaceEdit,
  model: monaco.editor.ITextModel,
): monaco.languages.WorkspaceEdit {
  const edits: monaco.languages.IWorkspaceTextEdit[] = []
  for (const [uri, list] of editsByUri(e)) {
    const path = monaco.Uri.parse(uri).path
    const resource =
      // Server nennen das Laufwerk oft klein (`/c:/…`), das Modell hat die Schreibweise des Projektordners.
      sameUriPath(path, model.uri.path)
        ? model.uri
        : (monaco.editor.getModels().find((m) => m.uri.scheme !== 'jdt' && sameUriPath(m.uri.path, path))
            ?.uri ?? monaco.Uri.parse(uri))
    for (const t of list)
      edits.push({ resource, textEdit: { range: toRange(t.range), text: t.newText }, versionId: undefined })
  }
  return { edits }
}

/** Eigener Befehl: WorkspaceEdit anwenden, danach den Befehl der Aktion ausführen. */
export const APPLY_EDIT = 'stellwerk.applyEdit'

export function toCodeAction(
  a: Command | CodeAction,
  target: unknown[],
  exec: string,
  model: monaco.editor.ITextModel,
  /** Änderungen, die Monaco nicht anwenden kann: laufen als Befehl `APPLY_EDIT`. */
  own: (e: WorkspaceEdit) => boolean,
): monaco.languages.CodeAction {
  const run = (c: Command): monaco.languages.Command => ({
    id: exec,
    title: c.title,
    arguments: [...target, c],
  })
  if (typeof (a as Command).command === 'string') return { title: a.title, command: run(a as Command) }
  const ca = a as CodeAction
  if (ca.edit && own(ca.edit))
    return {
      title: ca.title,
      kind: ca.kind,
      isPreferred: ca.isPreferred,
      disabled: ca.disabled?.reason,
      command: run({ command: APPLY_EDIT, title: ca.title, arguments: [ca.edit, ca.command] }),
    }
  return {
    title: ca.title,
    kind: ca.kind,
    isPreferred: ca.isPreferred,
    disabled: ca.disabled?.reason,
    edit: ca.edit ? toMonacoEdit(ca.edit, model) : undefined,
    command: ca.command ? run(ca.command) : undefined,
  }
}

// ---------- Start ----------

/** Einstellungen für jdtls (`java.*`), angelehnt an die Vorgaben der VS-Code-Erweiterung. */
export const JAVA_SETTINGS = {
  java: {
    import: {
      maven: { enabled: true },
      gradle: { enabled: true, wrapper: { enabled: true } },
      exclusions: [
        '**/node_modules/**',
        '**/.metadata/**',
        '**/archetype-resources/**',
        '**/META-INF/maven/**',
      ],
      // Eclipse-Dateien (.project, .classpath, .settings) nicht ins Projekt schreiben.
      generatesMetadataFilesAtProjectRoot: false,
    },
    configuration: { updateBuildConfiguration: 'automatic' },
    maven: { downloadSources: true },
    autobuild: { enabled: true },
    completion: {
      enabled: true,
      guessMethodArguments: 'insertBestGuessedArguments',
      postfix: { enabled: true },
      chain: { enabled: true },
      importOrder: ['#', 'java', 'javax', 'org', 'com', ''],
      favoriteStaticMembers: [
        'org.junit.jupiter.api.Assertions.*',
        'org.assertj.core.api.Assertions.*',
        'org.mockito.Mockito.*',
        'org.mockito.ArgumentMatchers.*',
        'java.util.Objects.requireNonNull',
      ],
      filteredTypes: ['java.awt.*', 'com.sun.*', 'sun.*', 'jdk.*', 'org.graalvm.*', 'io.micrometer.shaded.*'],
    },
    signatureHelp: { enabled: true, description: { enabled: true } },
    contentProvider: { preferred: 'fernflower' },
    sources: { organizeImports: { starThreshold: 99, staticStarThreshold: 99 } },
    references: { includeDecompiledSources: true },
    // „N Verwendungen“ / „N Implementierungen“ über Deklarationen (abschaltbar in den Editor-Einstellungen).
    implementationsCodeLens: { enabled: true },
    implementationCodeLens: 'types',
    referencesCodeLens: { enabled: true },
    // Parameternamen bei Literalen (`convert(true, 3)` → `enabled: true, count: 3`), wie IntelliJ.
    inlayHints: { parameterNames: { enabled: 'literals' } },
  },
}

/** Antwort auf `workspace/configuration`: Abschnitt (`java.import`) aus den Einstellungen des Servers. */
export function configSection(settings: unknown, section: string | undefined): unknown {
  if (!section) return settings
  let cur: unknown = settings
  for (const part of section.split('.')) cur = (cur as Record<string, unknown> | undefined)?.[part]
  return cur ?? null
}

/** `initialize` für jeden Server; `initializationOptions` je Server (Java: `javaInitOptions`). */
export function initializeParams(
  root: string,
  rootUri: string,
  initializationOptions: unknown,
  processId: number | null = null,
): unknown {
  return {
    processId,
    clientInfo: { name: 'stellwerk' },
    rootPath: root,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: baseName(root) }],
    capabilities: {
      workspace: {
        applyEdit: true,
        workspaceEdit: {
          documentChanges: true,
          resourceOperations: ['create', 'rename', 'delete'],
          failureHandling: 'abort',
        },
        fileOperations: { willRename: true, didRename: true },
        configuration: true,
        workspaceFolders: true,
        didChangeConfiguration: { dynamicRegistration: true },
        didChangeWatchedFiles: { dynamicRegistration: true },
        executeCommand: { dynamicRegistration: false },
        symbol: { dynamicRegistration: false },
        diagnostics: { refreshSupport: true },
        codeLens: { refreshSupport: true },
      },
      textDocument: {
        synchronization: { didSave: true, willSave: false, dynamicRegistration: false },
        completion: {
          contextSupport: true,
          completionItem: {
            snippetSupport: true,
            commitCharactersSupport: true,
            documentationFormat: ['markdown', 'plaintext'],
            deprecatedSupport: true,
            preselectSupport: true,
            tagSupport: { valueSet: [1] },
            insertReplaceSupport: true,
            labelDetailsSupport: true,
            resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
          },
          completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => i + 1) },
          completionList: { itemDefaults: ['editRange', 'insertTextFormat', 'commitCharacters', 'data'] },
        },
        hover: { contentFormat: ['markdown', 'plaintext'] },
        signatureHelp: {
          signatureInformation: {
            documentationFormat: ['markdown', 'plaintext'],
            parameterInformation: { labelOffsetSupport: true },
            activeParameterSupport: true,
          },
          contextSupport: false,
        },
        definition: { linkSupport: true },
        implementation: { linkSupport: true },
        references: {},
        documentSymbol: {
          hierarchicalDocumentSymbolSupport: true,
          symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) },
        },
        codeAction: {
          codeActionLiteralSupport: {
            codeActionKind: {
              valueSet: [
                '',
                'quickfix',
                'refactor',
                'refactor.extract',
                'refactor.inline',
                'refactor.rewrite',
                'source',
                'source.organizeImports',
              ],
            },
          },
          isPreferredSupport: true,
          disabledSupport: true,
        },
        publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
        // Pull-Diagnosen (TypeScript 7 meldet Fehler nur auf Anfrage).
        diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
        rename: { prepareSupport: true },
        documentHighlight: {},
        typeDefinition: { linkSupport: true },
        codeLens: { dynamicRegistration: false },
        callHierarchy: { dynamicRegistration: false },
        typeHierarchy: { dynamicRegistration: false },
        inlayHint: { dynamicRegistration: false },
        semanticTokens: {
          requests: { full: { delta: false }, range: false },
          tokenTypes: SEMANTIC_TYPES,
          tokenModifiers: SEMANTIC_MODIFIERS,
          formats: ['relative'],
          overlappingTokenSupport: false,
          multilineTokenSupport: false,
        },
      },
      window: { workDoneProgress: true },
    },
    initializationOptions,
  }
}

/** Startoptionen für jdtls (Einstellungen und Fähigkeiten, die über LSP hinausgehen). */
/** `bundles` = Erweiterungen für jdtls (Spring Tools); dann schickt jdtls deren Rückrufe als `executeClientCommand`. */
export function javaInitOptions(rootUri: string, bundles: string[] = []): unknown {
  return {
    bundles,
    workspaceFolders: [rootUri],
    settings: JAVA_SETTINGS,
    extendedClientCapabilities: {
      progressReportProvider: true,
      classFileContentsSupport: true,
      resolveAdditionalTextEditsSupport: true,
      overrideMethodsPromptSupport: false,
      hashCodeEqualsPromptSupport: false,
      advancedOrganizeImportsSupport: false,
      generateToStringPromptSupport: false,
      advancedGenerateAccessorsSupport: false,
      generateConstructorsPromptSupport: false,
      generateDelegateMethodsPromptSupport: false,
      advancedExtractRefactoringSupport: false,
      moveRefactoringSupport: false,
      clientHoverProvider: false,
      clientDocumentSymbolProvider: false,
      gradleChecksumWrapperPromptSupport: false,
      executeClientCommandSupport: bundles.length > 0,
      snippetEditSupport: false,
    },
  }
}
