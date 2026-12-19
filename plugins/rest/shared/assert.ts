import type { Pair } from './bru'
import { parseJson } from './json'

// Prüfungen und Werte aus der Antwort, wie in Brunos `assert` und `vars:post-response`. Ausdrücke sind nur Pfade
// (`res.body.items[0].id`) – hier läuft nie Code aus dem Projekt.

export interface ResponseData {
  status: number
  headers: Record<string, string>
  /** Zerlegtes JSON, sonst Text. */
  body: unknown
  responseTime: number
}
export interface AssertResult {
  expr: string
  check: string
  ok: boolean
  /** Tatsächlicher Wert, gekürzt. */
  actual: string
}

export function read(res: ResponseData, expr: string): unknown {
  const m = /^res\.(status|body|headers|responseTime)\b(.*)$/.exec(expr.trim())
  if (!m) return undefined
  let cur: unknown = res[m[1] as keyof ResponseData]
  let rest = m[2]
  while (rest) {
    const step = /^(?:\.([\w$-]+)|\[(\d+)\]|\[(?:"([^"]*)"|'([^']*)')\])/.exec(rest)
    if (!step) return undefined
    rest = rest.slice(step[0].length)
    const key = step[1] ?? step[2] ?? step[3] ?? step[4]
    if (typeof cur !== 'object' || cur === null) return key === 'length' ? lengthOf(cur) : undefined
    if (Array.isArray(cur) && key === 'length') cur = cur.length
    else {
      const k = m[1] === 'headers' ? key.toLowerCase() : key
      cur = Object.hasOwn(cur, k) ? (cur as Record<string, unknown>)[k] : undefined
    }
  }
  return cur
}

const lengthOf = (v: unknown): number | undefined =>
  typeof v === 'string' || Array.isArray(v) ? v.length : undefined

const literal = (s: string): unknown => {
  const x = s.trim()
  if (x === 'undefined') return undefined
  const q = /^(["'])(.*)\1$/s.exec(x)
  if (q) return q[2]
  try {
    return parseJson(x)
  } catch {
    return x
  }
}
const equal = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b))
const contains = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' ? a.includes(String(b)) : Array.isArray(a) && a.some((x) => equal(x, b))
const list = (s: string): unknown[] => {
  const v = literal(s)
  return Array.isArray(v) ? v : s.split(',').map(literal)
}
const matches = (a: unknown, s: string): boolean => {
  try {
    const m = /^\/(.*)\/([a-z]*)$/s.exec(s.trim())
    return new RegExp(m ? m[1] : s.trim(), m?.[2]).test(String(a))
  } catch {
    return false
  }
}

const OPERATORS: Record<string, (actual: unknown, expected: string) => boolean> = {
  eq: (a, e) => equal(a, literal(e)),
  neq: (a, e) => !equal(a, literal(e)),
  gt: (a, e) => Number(a) > Number(e),
  gte: (a, e) => Number(a) >= Number(e),
  lt: (a, e) => Number(a) < Number(e),
  lte: (a, e) => Number(a) <= Number(e),
  in: (a, e) => list(e).some((x) => equal(a, x)),
  notIn: (a, e) => !list(e).some((x) => equal(a, x)),
  contains: (a, e) => contains(a, literal(e)),
  notContains: (a, e) => !contains(a, literal(e)),
  length: (a, e) => lengthOf(a) === Number(e),
  matches,
  notMatches: (a, e) => !matches(a, e),
  startsWith: (a, e) => typeof a === 'string' && a.startsWith(String(literal(e))),
  endsWith: (a, e) => typeof a === 'string' && a.endsWith(String(literal(e))),
  between: (a, e) => {
    const [from, to] = e.split(',').map(Number)
    return Number(a) >= from && Number(a) <= to
  },
  isEmpty: (a) => a === '' || (typeof a === 'object' && a !== null && !Object.keys(a).length),
  isNotEmpty: (a) => !(a === '' || a == null || (typeof a === 'object' && !Object.keys(a).length)),
  isNull: (a) => a === null,
  isUndefined: (a) => a === undefined,
  isDefined: (a) => a !== undefined,
  isTruthy: (a) => !!a,
  isFalsy: (a) => !a,
  isJson: (a) => typeof a === 'object' && a !== null,
  isNumber: (a) => typeof a === 'number',
  isString: (a) => typeof a === 'string',
  isBoolean: (a) => typeof a === 'boolean',
  isArray: (a) => Array.isArray(a),
}
export const OPERATOR_NAMES = Object.keys(OPERATORS)

const show = (v: unknown): string => {
  const s = v === undefined ? 'undefined' : typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > 200 ? `${s.slice(0, 200)}…` : s
}

/** `fill` setzt Variablen in den erwarteten Wert ein. */
export function runAsserts(
  asserts: readonly Pair[],
  res: ResponseData,
  fill: (s: string) => string,
): AssertResult[] {
  return asserts
    .filter((a) => a.enabled && a.name)
    .map((a) => {
      const text = a.value.trim()
      const op = /^\S*/.exec(text)![0]
      const known = Object.hasOwn(OPERATORS, op)
      // Ohne Operator gilt wie bei Bruno `eq`.
      const expected = fill(known ? text.slice(op.length).trim() : text)
      const actual = read(res, a.name)
      return {
        expr: a.name,
        check: `${known ? op : 'eq'} ${expected}`.trim(),
        ok: OPERATORS[known ? op : 'eq'](actual, expected),
        actual: show(actual),
      }
    })
}

/** Werte für folgende Anfragen; was es in der Antwort nicht gibt, fällt weg. */
export function readVars(vars: readonly Pair[], res: ResponseData): Record<string, string> {
  const out: Record<string, string> = {}
  for (const v of vars) {
    if (!v.enabled || !v.name) continue
    const value = read(res, v.value)
    if (value === undefined || value === null) continue
    out[v.name.replace(/^@/, '')] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return out
}
