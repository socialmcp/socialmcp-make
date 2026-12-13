#!/usr/bin/env node
// Static checks for the Make app source: every file parses, makecomapp.json points at real
// files, parameters and RPC references resolve, IML parses and uses documented functions,
// every module's request matches an operation in openapi.json, and the naming rules from
// Make's best practices hold. Exit code 1 on any error.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DOCUMENTED_FUNCTIONS, expressions, parse, pathOf, walk } from './iml.mjs'
import { checkAgainstInterface } from './interface.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []
const warnings = []
const err = (where, msg) => errors.push(`${where}: ${msg}`)
const warn = (where, msg) => warnings.push(`${where}: ${msg}`)

const readJson = (rel) => {
  try {
    return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
  } catch (e) {
    err(rel, `does not parse: ${e.message}`)
    return undefined
  }
}

/* --------------------------------------------------------------- every JSON file parses */
const walkFiles = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (['node_modules', '.git', '.secrets'].includes(f)) return []
    return statSync(p).isDirectory() ? walkFiles(p) : [relative(ROOT, p)]
  })
const allFiles = walkFiles(ROOT)
const componentFiles = allFiles.filter((f) => /^(general|connections|modules|rpcs|functions|webhooks)\//.test(f))
for (const f of allFiles.filter((f) => f.endsWith('.json'))) readJson(f)

/* --------------------------------------------------------------- makecomapp.json */
const app = readJson('makecomapp.json')
if (!app) process.exit(report())
if (app.fileVersion !== 1) err('makecomapp.json', 'fileVersion must be 1')
for (const k of ['base', 'common', 'readme', 'groups']) if (!(k in app.generalCodeFiles)) err('makecomapp.json', `generalCodeFiles.${k} missing`)
for (const kind of ['connection', 'module', 'function', 'rpc', 'webhook']) if (!app.components[kind]) err('makecomapp.json', `components.${kind} missing`)

const referenced = new Set()
const ref = (where, rel) => {
  if (rel === null) return
  referenced.add(rel)
  if (!existsSync(join(ROOT, rel))) err(where, `file ${rel} does not exist`)
}
for (const [k, rel] of Object.entries(app.generalCodeFiles)) ref(`generalCodeFiles.${k}`, rel)
for (const [kind, comps] of Object.entries(app.components))
  for (const [name, c] of Object.entries(comps)) {
    if (!c) { err(`${kind} ${name}`, 'metadata is null'); continue }
    for (const [k, rel] of Object.entries(c.codeFiles ?? {})) {
      ref(`${kind} ${name}.${k}`, rel)
      if (rel && !rel.startsWith(`${kind === 'connection' ? 'connections' : kind + 's'}/${name}/${name}.`)) err(`${kind} ${name}`, `code file ${rel} doesn't follow <component>/<name>/<name>.<code>.<ext>`)
    }
  }
for (const f of componentFiles) if (!referenced.has(f)) err(f, 'not referenced from makecomapp.json')
for (const o of app.origins ?? []) {
  if (!/^https:\/\/[a-z0-9.]+\.make\.com\/api$/.test(o.baseUrl)) err('origins', `baseUrl ${o.baseUrl} should look like https://eu1.make.com/api`)
  if (!o.apikeyFile) err('origins', 'apikeyFile missing')
}

const connectionNames = Object.keys(app.components.connection)
const rpcNames = Object.keys(app.components.rpc)
const moduleNames = Object.keys(app.components.module)
const MODULE_TYPES = ['trigger', 'action', 'search', 'instant_trigger', 'responder', 'universal']
const CRUD = ['create', 'read', 'update', 'delete']

/* --------------------------------------------------------------- openapi */
const spec = readJson('openapi.json')
const ops = []
for (const [path, item] of Object.entries(spec.paths))
  for (const [method, op] of Object.entries(item)) {
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue
    ops.push({ method: method.toUpperCase(), path, op, re: new RegExp('^' + path.replace(/\{[^}]+\}/g, '[^/]+') + '$') })
  }
const resolveSchema = (s) => (s && s.$ref ? resolveSchema(spec.components.schemas[s.$ref.split('/').pop()]) : s)
const findOp = (method, url) => ops.find((o) => o.method === method && o.re.test(url))

/* --------------------------------------------------------------- parameters */
const PARAM_TYPES = new Set(['any', 'array', 'boolean', 'buffer', 'cert', 'collection', 'color', 'date', 'email', 'filename', 'file', 'folder', 'hidden', 'integer', 'number', 'password', 'path', 'pkey', 'port', 'select', 'text', 'time', 'timestamp', 'timezone', 'uinteger', 'url', 'uuid'])
const sentence = (s) => /^[A-Z0-9]/.test(s) && !/[.:]$/.test(s)

/** Checks a parameter list; returns every parameter name declared anywhere in it. */
function checkParams(where, params, { help = true } = {}) {
  const names = new Set()
  if (!Array.isArray(params)) { err(where, 'parameters must be an array'); return names }
  const seen = new Set()
  for (const p of params) {
    const w = `${where} > ${p.name}`
    if (!p.name || !/^[A-Za-z][A-Za-z0-9_]*$/.test(p.name)) err(w, 'bad or missing name')
    if (seen.has(p.name)) err(w, 'duplicate name at this level')
    seen.add(p.name)
    names.add(p.name)
    if (!PARAM_TYPES.has(p.type)) err(w, `unknown type ${p.type}`)
    if (!p.label) err(w, 'missing label')
    else if (!sentence(p.label)) err(w, `label "${p.label}" should be sentence case without trailing punctuation`)
    if (p.help !== undefined && !/[.)]$/.test(p.help.trim())) err(w, 'help should end with a period')
    if (p.help && /\{\{/.test(p.help)) err(w, 'help must not contain {{ }} (Make would evaluate it)')
    if (help && !p.help && !['key', 'value', 'method', 'body', 'qs'].includes(p.name) && p.type !== 'buffer') warn(w, 'no help text')
    if (p.type === 'select') {
      if (typeof p.options === 'string') {
        const m = /^rpc:\/\/([A-Za-z0-9]+)$/.exec(p.options)
        if (!m || !rpcNames.includes(m[1])) err(w, `options ${p.options} does not resolve to an RPC`)
      } else if (Array.isArray(p.options)) {
        for (const o of p.options) {
          if (o.label === undefined || o.value === undefined) err(w, 'option without label/value')
          if (o.nested) for (const n of checkParams(`${w}[${o.value}]`, o.nested, { help })) names.add(n)
        }
        if (p.default !== undefined) {
          const values = p.options.map((o) => o.value)
          for (const d of [].concat(p.default)) if (!values.includes(d)) err(w, `default ${d} is not an option`)
        }
      } else err(w, 'select without options')
    }
    if (p.type === 'array' && p.spec) {
      if (Array.isArray(p.spec)) checkParams(`${w}[]`, p.spec, { help })
      else if (!PARAM_TYPES.has(p.spec.type)) err(w, `array spec type ${p.spec.type} unknown`)
    }
    if (p.type === 'collection') {
      if (!Array.isArray(p.spec)) err(w, 'collection needs a spec array')
      else checkParams(`${w}{}`, p.spec, { help })
    }
  }
  return names
}

/* --------------------------------------------------------------- interface + samples */
const INTERFACE_TYPES = new Set([...PARAM_TYPES])
function checkInterface(where, fields) {
  if (!Array.isArray(fields)) return err(where, 'interface must be an array')
  for (const f of fields) {
    const w = `${where} > ${f.name}`
    if (!f.name || !f.label || !INTERFACE_TYPES.has(f.type)) err(w, 'interface field needs name, label and a known type')
    if (f.label && !sentence(f.label)) err(w, `label "${f.label}" should be sentence case`)
    if (f.type === 'array' && f.spec?.type === 'collection') checkInterface(`${w}[]`, f.spec.spec)
    if (f.type === 'collection' && f.spec) checkInterface(`${w}{}`, f.spec)
  }
}
/* --------------------------------------------------------------- IML */
const ALLOWED_ROOTS = {
  module: ['parameters', 'connection', 'body', 'headers', 'statusCode', 'item', 'now', 'temp', 'data', 'common'],
  rpc: ['parameters', 'connection', 'body', 'headers', 'statusCode', 'item', 'now', 'temp', 'common'],
  connection: ['parameters', 'body', 'headers', 'statusCode', 'now', 'common', 'data'],
  base: ['connection', 'body', 'headers', 'statusCode', 'now', 'common'],
}
function checkIml(where, tpl, { kind, paramNames }) {
  const visit = (v, path) => {
    if (typeof v === 'string') {
      for (const src of expressions(v)) {
        let ast
        try { ast = parse(src) } catch (e) { err(`${where} ${path}`, e.message); continue }
        walk(ast, (n) => {
          if (n.k === 'call' && !DOCUMENTED_FUNCTIONS.has(n.name)) err(`${where} ${path}`, `IML function ${n.name}() is not a documented built-in (custom IML functions need Make support to enable them)`)
          if (n.k === 'var' && !ALLOWED_ROOTS[kind].includes(n.name)) err(`${where} ${path}`, `unknown IML variable ${n.name}`)
          const p = (n.k === 'get' || n.k === 'var') && pathOf(n)
          if (p && p.startsWith('parameters.')) {
            const name = p.split('.')[1]
            if (paramNames && !paramNames.has(name)) err(`${where} ${path}`, `parameters.${name} is not a parameter of this component`)
          }
          if (p && p.startsWith('connection.') && kind !== 'connection' && p !== 'connection.apiKey') err(`${where} ${path}`, `${p} is not stored by the connection`)
        })
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${path}[${i}]`))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, `${path}.${k}`)
  }
  visit(tpl, '')
}

/* --------------------------------------------------------------- base + connection */
const base = readJson(app.generalCodeFiles.base)
if (!base.baseUrl?.startsWith('https://')) err('base', 'baseUrl must be https')
if (!base.log?.sanitize?.includes('request.headers.authorization')) err('base', 'must sanitize the Authorization header')
if (!base.response?.error?.message) err('base', 'needs response.error.message')
if ('type' in (base.response?.error ?? {})) err('base', 'a top-level error type would replace Make\'s defaults (429 RateLimitError, 5xx ConnectionError)')
// Our 429 is a posting limit (daily, or too close to another post). Make's RateLimitError would pause the
// scenario and retry, which can't help, so it stops the run as a RuntimeError instead.
if (base.response?.error?.['429']?.type !== 'RuntimeError') err('base', '429 must map to RuntimeError (a posting limit, not a rate limit to wait out)')
if (base.response?.error?.['401']?.type !== 'InvalidAccessTokenError') err('base', '401 must map to InvalidAccessTokenError')
if (base.headers?.['X-SocialMCP-Client'] !== 'make/1') err('base', 'X-SocialMCP-Client must be make/1')
checkIml('base', base, { kind: 'base' })

for (const [name, c] of Object.entries(app.components.connection)) {
  if (c.connectionType !== 'basic') err(`connection ${name}`, 'expected an API key (basic) connection')
  const params = readJson(c.codeFiles.params)
  const names = checkParams(`connection ${name}`, params)
  if (!params.some((p) => p.name === 'apiKey' && p.type === 'password')) err(`connection ${name}`, 'apiKey must be a password parameter')
  if (!params.find((p) => p.name === 'apiKey')?.help?.includes('getsocialmcp.com/app/settings?section=developers')) err(`connection ${name}`, 'apiKey help must link to the developer settings')
  const comm = readJson(c.codeFiles.communication)
  checkIml(`connection ${name}`, comm, { kind: 'connection', paramNames: names })
  if (!comm.url?.endsWith('/me') || comm.method !== 'GET') err(`connection ${name}`, 'should validate the key with GET /me')
  if (!comm.log?.sanitize?.includes('request.headers.authorization')) err(`connection ${name}`, 'must sanitize the Authorization header')
  if (!comm.response?.error) err(`connection ${name}`, 'needs error handling')
  if (!['email', 'text'].includes(comm.response?.metadata?.type)) err(`connection ${name}`, 'metadata.type must be email or text')
}

/* --------------------------------------------------------------- RPCs */
for (const [name, r] of Object.entries(app.components.rpc)) {
  const w = `rpc ${name}`
  if (!connectionNames.includes(r.connection)) err(w, `connection ${r.connection} unknown`)
  const params = readJson(r.codeFiles.params)
  const names = checkParams(w, params)
  const comm = readJson(r.codeFiles.communication)
  checkIml(w, comm, { kind: 'rpc', paramNames: names })
  if (!comm.response?.output?.label || !comm.response?.output?.value) err(w, 'output needs label and value')
  if (comm.response?.limit === undefined) err(w, 'RPCs need a limit (Make review)')
  const op = findOp(comm.method, comm.url)
  if (!op) err(w, `${comm.method} ${comm.url} is not in openapi.json`)
  else checkQs(w, comm, op)
}

function checkQs(w, comm, op) {
  const qsNames = new Set((op.op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name))
  for (const k of Object.keys(comm.qs ?? {})) if (!qsNames.has(k)) err(w, `query ${k} is not a parameter of ${op.method} ${op.path}`)
  for (const k of Object.keys(comm.pagination?.qs ?? {})) if (!qsNames.has(k)) err(w, `pagination query ${k} is not a parameter of ${op.method} ${op.path}`)
  for (const p of op.op.parameters ?? []) if (p.in === 'query' && p.required && !(comm.qs ?? {})[p.name]) err(w, `required query ${p.name} is not sent`)
}

/* --------------------------------------------------------------- modules */
const groups = readJson(app.generalCodeFiles.groups)
const grouped = groups.flatMap((g) => g.modules)
for (const m of grouped) if (!moduleNames.includes(m)) err('groups', `module ${m} does not exist`)
for (const m of moduleNames) if (!grouped.includes(m)) err('groups', `module ${m} is in no group`)
if (new Set(grouped).size !== grouped.length) err('groups', 'a module is listed twice')

const types = readJson('scripts/module-types.json')
const TYPE_IDS = { trigger: 1, action: 4, search: 9, instant_trigger: 10, responder: 11, universal: 12 }
const opsCovered = new Set()

for (const [name, m] of Object.entries(app.components.module)) {
  const w = `module ${name}`
  if (!/^[a-zA-Z][0-9a-zA-Z]+[0-9a-zA-Z]$/.test(name) || name.length < 3 || name.length > 48) err(w, 'name must be 3-48 alphanumerics starting with a letter')
  if (!MODULE_TYPES.includes(m.moduleType)) err(w, `moduleType ${m.moduleType} unknown`)
  if (m.moduleType === 'action' && !CRUD.includes(m.actionCrud)) err(w, 'action modules need actionCrud')
  if (types[name]?.typeId !== TYPE_IDS[m.moduleType]) err(w, 'scripts/module-types.json typeId does not match moduleType')
  if (!connectionNames.includes(m.connection)) err(w, `connection ${m.connection} unknown`)
  if (!sentence(m.label)) err(w, `label "${m.label}" should be sentence case`)
  if (!m.description?.endsWith('.')) err(w, 'description should be a sentence ending with a period')
  if (m.moduleType === 'trigger' && !/^Triggers when /.test(m.description)) err(w, 'trigger descriptions start with "Triggers when"')
  if (m.moduleType === 'universal' && m.label !== 'Make an API call') err(w, 'universal module label must be "Make an API call"')
  if (/^(Watch|Search|List) /.test(m.label) && /^(Watch|Search|List) [a-z]+[^s]$/.test(m.label)) err(w, 'watch/search/list labels use plural entities')

  const statics = readJson(m.codeFiles.staticParams)
  const mappables = readJson(m.codeFiles.mappableParams)
  const names = new Set([...checkParams(`${w} static`, statics), ...checkParams(`${w} mappable`, mappables)])
  const comm = readJson(m.codeFiles.communication)
  checkIml(w, comm, { kind: 'module', paramNames: names })

  if (['search', 'trigger'].includes(m.moduleType)) {
    if (!names.has('limit')) err(w, 'search and trigger modules need a limit parameter')
    const limitParam = [...statics, ...mappables].find((p) => p.name === 'limit')
    // Make's review: a search's limit is optional (empty returns everything); a polling trigger's is required.
    if (limitParam && m.moduleType === 'search' && limitParam.required) err(w, 'a search module\'s limit must not be required')
    if (limitParam && m.moduleType === 'trigger' && !limitParam.required) err(w, 'a trigger\'s limit must be required')
    if (limitParam?.advanced) err(w, 'limit must not be advanced')
    if (comm.response?.limit !== '{{parameters.limit}}') err(w, 'response.limit must be {{parameters.limit}}')
    if (!comm.response?.iterate) err(w, 'needs response.iterate')
  }
  if (m.moduleType === 'trigger') {
    const t = comm.response?.trigger
    if (!t?.id || !t?.type || !t?.order || (t.type === 'date' && !t.date)) err(w, 'trigger needs id, type, order (and date for type date)')
    if (!m.codeFiles.epoch) err(w, 'triggers need an epoch')
    else {
      const ep = readJson(m.codeFiles.epoch)
      if (!ep.response?.output?.label || typeof ep.response?.limit !== 'number' || ep.response.limit > 300) err(w, 'epoch needs output.label and a static limit of at most 300')
      checkIml(`${w} epoch`, ep, { kind: 'module', paramNames: names })
      if (ep.url) {
        const op = findOp(ep.method ?? 'GET', ep.url)
        if (!op) err(`${w} epoch`, `${ep.method} ${ep.url} is not an operation in openapi.json`)
        else checkQs(`${w} epoch`, ep, op)
        if (!ep.response?.iterate) err(`${w} epoch`, 'an epoch with its own request needs response.iterate')
      }
    }
    // A post's outcome can arrive long after later posts were seen (a failure after retries, a slow network).
    // A trigger dated by anything but the time the post last changed would skip it, so: ask the API for
    // what changed since the last run, date each item by updatedAt, oldest first.
    if (comm.url === '/posts') {
      if (t?.date !== '{{item.updatedAt}}') err(w, 'a posts trigger must be dated by {{item.updatedAt}}')
      if (t?.order !== 'asc') err(w, 'a posts trigger must be order asc (updatedSince lists the least recently changed first)')
      if (!/data\.lastDate/.test(comm.qs?.updatedSince ?? '')) err(w, 'a posts trigger must send updatedSince from data.lastDate')
    }
  }

  // A mapped ID with a space, slash or ? must not change the path it is sent to.
  for (const raw of comm.url.match(/\{\{[^}]+\}\}/g) ?? [])
    if (!/^\{\{encodeURL\(parameters\.[A-Za-z]+\)\}\}$/.test(raw) && m.moduleType !== 'universal') err(w, `path value ${raw} must be wrapped in encodeURL()`)

  if (m.moduleType !== 'universal') {
    const url = comm.url.replace(/\{\{[^}]+\}\}/g, 'X')
    const op = findOp(comm.method, url)
    if (!op) err(w, `${comm.method} ${comm.url} is not an operation in openapi.json`)
    else {
      opsCovered.add(`${op.method} ${op.path}`)
      if ((op.op.tags ?? []).includes('Dashboard')) err(w, 'uses a dashboard-only operation')
      checkQs(w, comm, op)
      if (comm.body) {
        const content = op.op.requestBody?.content ?? {}
        const wanted = comm.type === 'multipart/form-data' ? 'multipart/form-data' : 'application/json'
        const schema = resolveSchema(content[wanted]?.schema)
        if (!schema) err(w, `${op.method} ${op.path} takes no ${wanted} body`)
        else for (const k of Object.keys(comm.body)) if (!(k in (schema.properties ?? {}))) err(w, `body field ${k} is not in the ${wanted} schema`)
      }
      // Array limits on per-network versions follow the API (LinkedIn takes up to 20 images; the others follow the API's limit).
      const bodySchema = resolveSchema(op.op.requestBody?.content?.['application/json']?.schema)
      const overridesParam = mappables.find((p) => p.name === 'overrides')
      const overridesSchema = bodySchema?.properties?.overrides?.properties
      if (overridesParam && overridesSchema)
        for (const net of overridesParam.spec) {
          const s = overridesSchema[net.name]
          if (!s) { err(w, `overrides.${net.name} is not in the API`); continue }
          if (s.maxItems !== undefined && net.validate?.maxItems !== s.maxItems) err(w, `overrides.${net.name} allows ${net.validate?.maxItems} parts; the API allows ${s.maxItems}`)
          const item = s.items?.allOf ? s.items.allOf.map(resolveSchema) : [resolveSchema(s.items)]
          const apiMax = item.map((x) => x?.properties?.mediaIds?.maxItems).filter((x) => x !== undefined).pop()
          const ours = net.spec.find((x) => x.name === 'mediaIds')?.validate?.maxItems
          if (apiMax !== undefined && ours !== apiMax) err(w, `overrides.${net.name} media IDs allow ${ours}; the API allows ${apiMax}`)
        }
      const success = Object.keys(op.op.responses).find((s) => s.startsWith('2'))
      const respSchema = resolveSchema(op.op.responses[success]?.content?.['application/json']?.schema)
      if (respSchema && comm.response?.iterate) {
        const key = /^\{\{body\.([A-Za-z]+)\}\}$/.exec(comm.response.iterate)?.[1]
        if (!key || !respSchema.properties?.[key]) err(w, `iterate ${comm.response.iterate} is not an array in the response`)
      }
    }
  }

  const iface = readJson(m.codeFiles.interface)
  checkInterface(`${w} interface`, iface)
  // Every field the API returns for this module's item is in its interface (so new fields like updatedAt show).
  if (m.moduleType !== 'universal') {
    const op = findOp(comm.method, comm.url.replace(/\{\{[^}]+\}\}/g, 'X'))
    const success = op && Object.keys(op.op.responses).find((s) => s.startsWith('2'))
    let item = op && resolveSchema(op.op.responses[success]?.content?.['application/json']?.schema)
    const key = /^\{\{body\.([A-Za-z]+)\}\}$/.exec(comm.response?.iterate ?? '')?.[1]
    if (item && key) item = resolveSchema(item.properties?.[key]?.items)
    const names = new Set(iface.map((f) => f.name))
    for (const prop of Object.keys(item?.properties ?? {})) if (!names.has(prop)) err(`${w} interface`, `the API returns ${prop}, which the interface doesn't list`)
  }
  const sample = readJson(m.codeFiles.samples)
  checkAgainstInterface(`${w} sample`, sample, iface, err)
}

/* --------------------------------------------------------------- coverage */
const expected = [
  'POST /posts', 'GET /posts', 'GET /posts/{id}', 'PATCH /posts/{id}', 'DELETE /posts/{id}', 'POST /posts/{id}/cancel', 'POST /posts/{id}/retry',
  'POST /media', 'GET /accounts', 'GET /networks', 'GET /posting-times/open',
]
for (const e of expected) if (!opsCovered.has(e)) err('coverage', `no module calls ${e}`)
if (!Object.values(app.components.module).some((m) => m.moduleType === 'universal')) err('coverage', 'Make review needs a universal module')

/* --------------------------------------------------------------- report */
function report() {
  for (const w of warnings) console.log(`warn  ${w}`)
  for (const e of errors) console.log(`error ${e}`)
  console.log(`\n${errors.length} errors, ${warnings.length} warnings, ${moduleNames.length} modules, ${rpcNames.length} RPCs, ${allFiles.filter((f) => f.endsWith('.json')).length} JSON files checked.`)
  return errors.length ? 1 : 0
}
process.exit(report())
