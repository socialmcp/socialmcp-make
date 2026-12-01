// A tiny evaluator for the subset of Make's IML this app uses. It is for local checks only
// (Make runs the real one): templates `{{ … }}`, paths with 1-based `[n]`, + == != < > <= >=
// && || !, string/number literals, and the built-in functions listed in FUNCTIONS.
import { createHash } from 'node:crypto'

/** Built-in IML functions documented for custom apps (developers.make.com, IML page). */
export const DOCUMENTED_FUNCTIONS = new Set(
  (
    'get if ifempty switch omit pick ' +
    'ascii base64 capitalize contains decodeURL encodeURL escapeHTML escapeMarkdown indexOf length lower md5 mime replace ' +
    'replaceEmojiCharacters sha1 sha256 sha512 split startcase stripHTML substring toBinary toString trim upper ' +
    'add deduplicate distinct first flatten join keys last map merge remove reverse shuffle slice sort toArray toCollection ' +
    'formatDate parseDate addDays addHours addMinutes addMonths addSeconds addYears setSecond setMinute setHour setDay setDate setMonth setYear ' +
    'abs average ceil floor formatNumber max median min parseNumber round stdevP sum trunc createJSON parseJSON'
  ).split(' '),
)

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
const toDate = (v) => (v instanceof Date ? v : new Date(v))
const pad = (n, w = 2) => String(n).padStart(w, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Moment-style formatting in UTC (Make uses the scenario's timezone; UTC is enough to check shape). */
export function formatDate(value, fmt) {
  if (isEmpty(value)) return undefined
  const d = toDate(value)
  if (Number.isNaN(d.getTime())) return undefined
  const tokens = {
    YYYY: () => String(d.getUTCFullYear()),
    MMM: () => MONTHS[d.getUTCMonth()],
    MM: () => pad(d.getUTCMonth() + 1),
    DD: () => pad(d.getUTCDate()),
    ddd: () => DAYS[d.getUTCDay()],
    D: () => String(d.getUTCDate()),
    HH: () => pad(d.getUTCHours()),
    mm: () => pad(d.getUTCMinutes()),
    ss: () => pad(d.getUTCSeconds()),
    SSS: () => pad(d.getUTCMilliseconds(), 3),
    Z: () => '+00:00',
  }
  const re = /YYYY|MMM|MM|DD|ddd|D|HH|mm|ss|SSS|Z/g
  return fmt.replace(re, (t) => tokens[t]())
}

export const FUNCTIONS = {
  if: (c, a, b) => (c ? a : b),
  ifempty: (a, b) => (isEmpty(a) ? b : a),
  length: (v) => (v === undefined || v === null ? 0 : typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).length : v.length),
  join: (arr, sep) => (Array.isArray(arr) ? arr.join(sep) : undefined),
  createJSON: (v) => JSON.stringify(v),
  parseJSON: (s) => JSON.parse(s),
  sha256: (s) => createHash('sha256').update(String(s)).digest('hex'),
  formatDate,
  addDays: (d, n) => new Date(toDate(d).getTime() + n * 86_400_000),
  substring: (s, a, b) => (s === undefined || s === null ? undefined : String(s).substring(a, b)),
  toCollection: (arr, k, v) => (Array.isArray(arr) ? Object.fromEntries(arr.filter((i) => i && i[k]).map((i) => [i[k], i[v]])) : undefined),
  encodeURL: (s) => encodeURIComponent(s),
}

/* ------------------------------------------------------------------ parser */

function tokenize(src) {
  const out = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === "'" || c === '"') {
      let j = i + 1, s = ''
      while (j < src.length && src[j] !== c) { if (src[j] === '\\') { s += src[j + 1]; j += 2 } else s += src[j++] }
      if (j >= src.length) throw new Error(`Unterminated string in: ${src}`)
      out.push({ t: 'str', v: s }); i = j + 1; continue
    }
    if (/[0-9]/.test(c)) { const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i)); out.push({ t: 'num', v: Number(m[0]) }); i += m[0].length; continue }
    if (/[A-Za-z_$]/.test(c)) { const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i)); out.push({ t: 'id', v: m[0] }); i += m[0].length; continue }
    if (c === '`') { const j = src.indexOf('`', i + 1); out.push({ t: 'id', v: src.slice(i + 1, j) }); i = j + 1; continue }
    const two = src.slice(i, i + 3) === '===' || src.slice(i, i + 3) === '!==' ? src.slice(i, i + 3) : src.slice(i, i + 2)
    if (['===', '!==', '==', '!=', '<=', '>=', '&&', '||'].includes(two)) { out.push({ t: 'op', v: two.slice(0, 2) }); i += two.length; continue }
    if ('+-*/<>!(),.[]'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue }
    throw new Error(`Unexpected character '${c}' in: ${src}`)
  }
  return out
}

/** Parses one IML expression into an AST. Throws on syntax it doesn't know. */
export function parse(src) {
  const toks = tokenize(src)
  let p = 0
  const peek = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v
  const eat = (v) => { if (!peek(v)) throw new Error(`Expected '${v}' at token ${p} in: ${src}`); p++ }
  const bin = (next, ops) => () => {
    let left = next()
    while (toks[p] && toks[p].t === 'op' && ops.includes(toks[p].v)) { const op = toks[p++].v; left = { k: 'bin', op, left, right: next() } }
    return left
  }
  const primary = () => {
    const tk = toks[p++]
    if (!tk) throw new Error(`Unexpected end of: ${src}`)
    if (tk.t === 'num' || tk.t === 'str') return { k: 'lit', v: tk.v }
    if (tk.t === 'op' && tk.v === '(') { const e = expr(); eat(')'); return e }
    if (tk.t === 'op' && tk.v === '!') return { k: 'not', e: postfix() }
    if (tk.t === 'op' && tk.v === '-') return { k: 'neg', e: postfix() }
    if (tk.t === 'id') {
      if (peek('(')) {
        p++
        const args = []
        if (!peek(')')) { args.push(expr()); while (peek(',')) { p++; args.push(expr()) } }
        eat(')')
        return { k: 'call', name: tk.v, args }
      }
      if (tk.v === 'true') return { k: 'lit', v: true }
      if (tk.v === 'false') return { k: 'lit', v: false }
      if (tk.v === 'null') return { k: 'lit', v: null }
      if (tk.v === 'undefined') return { k: 'lit', v: undefined }
      return { k: 'var', name: tk.v }
    }
    throw new Error(`Unexpected token ${JSON.stringify(tk)} in: ${src}`)
  }
  const postfix = () => {
    let e = primary()
    for (;;) {
      if (peek('.')) { p++; const id = toks[p++]; if (!id || id.t !== 'id') throw new Error(`Bad path in: ${src}`); e = { k: 'get', e, key: { k: 'lit', v: id.v } } }
      else if (peek('[')) { p++; const key = expr(); eat(']'); e = { k: 'index', e, key } }
      else return e
    }
  }
  const mul = bin(postfix, ['*', '/'])
  const add = bin(mul, ['+', '-'])
  const rel = bin(add, ['<', '>', '<=', '>='])
  const eq = bin(rel, ['==', '!='])
  const and = bin(eq, ['&&'])
  const expr = bin(and, ['||'])
  const ast = expr()
  if (p !== toks.length) throw new Error(`Unexpected '${toks[p].v}' in: ${src}`)
  return ast
}

/** Every function name and variable path an expression uses (for the validator). */
export function walk(ast, visit) {
  visit(ast)
  for (const k of ['e', 'left', 'right', 'key']) if (ast[k]) walk(ast[k], visit)
  if (ast.args) ast.args.forEach((a) => walk(a, visit))
}
export function pathOf(ast) {
  if (ast.k === 'var') return ast.name
  if (ast.k === 'get') { const base = pathOf(ast.e); return base && `${base}.${ast.key.v}` }
  if (ast.k === 'index') return pathOf(ast.e)
  return null
}

function evaluate(ast, ctx) {
  switch (ast.k) {
    case 'lit': return ast.v
    case 'var': return ast.name === 'now' && !('now' in ctx) ? new Date() : ctx[ast.name]
    case 'get': { const o = evaluate(ast.e, ctx); return o === undefined || o === null ? undefined : o[ast.key.v] }
    case 'index': {
      const o = evaluate(ast.e, ctx), k = evaluate(ast.key, ctx)
      if (o === undefined || o === null) return undefined
      return Array.isArray(o) && typeof k === 'number' ? o[k - 1] : o[k] // IML arrays start at 1
    }
    case 'not': return !evaluate(ast.e, ctx)
    case 'neg': return -evaluate(ast.e, ctx)
    case 'call': {
      const fn = FUNCTIONS[ast.name]
      if (!fn) throw new Error(`IML function '${ast.name}' is not implemented in scripts/iml.mjs`)
      return fn(...ast.args.map((a) => evaluate(a, ctx)))
    }
    case 'bin': {
      const l = evaluate(ast.left, ctx)
      if (ast.op === '&&') return l && evaluate(ast.right, ctx)
      if (ast.op === '||') return l || evaluate(ast.right, ctx)
      const r = evaluate(ast.right, ctx)
      switch (ast.op) {
        case '+':
          if (typeof l === 'number' && typeof r === 'number') return l + r
          return `${l ?? ''}${r ?? ''}`
        case '-': return l - r
        case '*': return l * r
        case '/': return l / r
        case '==': return l === r
        case '!=': return l !== r
        case '<': return l < r
        case '>': return l > r
        case '<=': return l <= r
        case '>=': return l >= r
      }
    }
  }
  throw new Error(`Unknown node ${ast.k}`)
}

/** Every `{{ … }}` expression in a string. */
export function expressions(str) {
  const out = []
  const re = /\{\{([\s\S]*?)\}\}/g
  let m
  while ((m = re.exec(str))) if (m[1] !== '...') out.push(m[1])
  return out
}

export function evalString(str, ctx) {
  const whole = /^\{\{([\s\S]*)\}\}$/.exec(str)
  if (whole && !whole[1].includes('}}')) return evaluate(parse(whole[1]), ctx)
  return str.replace(/\{\{([\s\S]*?)\}\}/g, (_, e) => {
    const v = evaluate(parse(e), ctx)
    return v === undefined || v === null ? '' : v instanceof Date ? v.toISOString() : String(v)
  })
}

/** Evaluates an IML template (string, array or object). Keys whose value is undefined are dropped. */
export function evalTemplate(tpl, ctx) {
  if (typeof tpl === 'string') return evalString(tpl, ctx)
  if (Array.isArray(tpl)) return tpl.map((t) => evalTemplate(t, ctx))
  if (tpl && typeof tpl === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(tpl)) {
      if (k === '{{...}}') { Object.assign(out, evalTemplate(v, ctx) ?? {}); continue }
      const val = evalTemplate(v, ctx)
      if (val !== undefined) out[k] = val
    }
    return out
  }
  return tpl
}
