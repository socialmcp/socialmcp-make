#!/usr/bin/env node
// Replays every module, RPC and the connection test against a real SocialMCP API, building each
// request from the app's own IML (scripts/iml.mjs) the way Make would, then checking every
// output bundle against the module's interface and every error against the Base error mapping.
//
//   SOCIALMCP_TEST_API_KEY=smcp_… SOCIALMCP_TEST_BASE_URL=http://localhost:8787/api/v1 node scripts/replay.mjs
//
// (or put them in ../.env.test.make). Never posts anything live: every post is scheduled at least
// 30 days out, and everything it creates is canceled and deleted at the end.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evalTemplate } from './iml.mjs'
import { checkAgainstInterface } from './interface.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const envFile = join(ROOT, '..', '.env.test.make')
if (existsSync(envFile))
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim())
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
const KEY = process.env.SOCIALMCP_TEST_API_KEY
const TEST_BASE = (process.env.SOCIALMCP_TEST_BASE_URL ?? 'http://localhost:8787/api/v1').replace(/\/$/, '')
if (!KEY) {
  console.log('Set SOCIALMCP_TEST_API_KEY (and SOCIALMCP_TEST_BASE_URL) to run the replay.')
  process.exit(0)
}

const json = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'))
const app = json('makecomapp.json')
const base = json(app.generalCodeFiles.base)
const LIVE_BASE = base.baseUrl
const LIVE_ORIGIN = new URL(LIVE_BASE).origin
const connection = { apiKey: KEY }

const failures = []
let checks = 0
const ok = (cond, what) => {
  checks++
  if (!cond) failures.push(what)
  console.log(`${cond ? '  ok  ' : '  FAIL'} ${what}`)
  return cond
}

/* ------------------------------------------------------------------ request building */

/** Builds the HTTP request Make would send for a communication block (with Base merged in). */
export function buildRequest(comm, ctx, { inheritBase = true } = {}) {
  const c = evalTemplate(comm, ctx)
  let url = c.url
  if (!/^https?:\/\//.test(url)) url = (inheritBase ? base.baseUrl : '') + (url.startsWith('/') ? url : `/${url}`)
  url = url.replace(/^(https?:\/\/[^/]+)\/+/, '$1/') // Make drops the doubled slash in https://host//path
  const headers = { ...(inheritBase ? evalTemplate(base.headers, ctx) : {}), ...(c.headers ?? {}) }
  return { method: c.method ?? 'GET', url, qs: c.qs ?? {}, headers, body: c.body, type: c.type ?? 'json', response: comm.response, pagination: comm.pagination }
}

/** Points a request built for getsocialmcp.com at the test API instead. */
const toTestUrl = (url) =>
  url.startsWith(LIVE_BASE) ? TEST_BASE + url.slice(LIVE_BASE.length) : url.startsWith(LIVE_ORIGIN) ? new URL(TEST_BASE).origin + url.slice(LIVE_ORIGIN.length) : url

async function send(req) {
  const u = new URL(toTestUrl(req.url))
  for (const [k, v] of Object.entries(req.qs)) {
    if (v === undefined || v === null || v === '') continue
    for (const x of [].concat(v)) u.searchParams.append(k, x instanceof Date ? x.toISOString() : String(x))
  }
  const headers = { ...req.headers }
  let body
  if (req.body !== undefined && req.method !== 'GET') {
    if (req.type === 'multipart/form-data') {
      const form = new FormData()
      for (const [k, v] of Object.entries(req.body)) {
        if (v === undefined) continue
        if (v && typeof v === 'object' && 'value' in v) form.append(k, new Blob([v.value]), v.options?.filename)
        else form.append(k, String(v))
      }
      body = form
    } else if (req.type === 'text') body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body)
    else {
      body = JSON.stringify(req.body)
      headers['Content-Type'] = 'application/json'
    }
  }
  const res = await fetch(u, { method: req.method, headers, body })
  const text = await res.text()
  let parsed = text
  try { parsed = JSON.parse(text) } catch {}
  return { statusCode: res.status, headers: Object.fromEntries(res.headers), body: parsed, url: u.toString() }
}

/** The Make error a response maps to under Base (type + message), or null for 2xx. */
function makeError(res, errorBlock = base.response.error) {
  if (res.statusCode < 400) return null
  const ctx = { body: res.body, headers: res.headers, statusCode: res.statusCode }
  const specific = errorBlock[String(res.statusCode)]
  const defaultType = res.statusCode === 429 ? 'RateLimitError' : res.statusCode >= 500 ? 'ConnectionError' : 'RuntimeError'
  return {
    type: specific?.type ?? errorBlock.type ?? defaultType,
    message: evalTemplate(specific?.message ?? errorBlock.message, ctx),
  }
}

/** Runs a component the way Make would: request, pagination, iterate, limit, output. */
async function execute(comm, parameters, { inheritBase = true, pageSize, data } = {}) {
  // data: a polling trigger's state from its last run ({ lastDate, lastId }), as Make passes it.
  const ctx = { parameters, connection, data: data ?? {} }
  const req = buildRequest(comm, ctx, { inheritBase })
  if (pageSize) req.qs.limit = pageSize // only to force several pages in the replay
  const r = req.response ?? {}
  const limit = r.limit === undefined ? Infinity : Number(evalTemplate(r.limit, ctx))
  const out = []
  const pages = []
  for (let page = 1; ; page++) {
    const res = await send(req)
    pages.push(res.url)
    const error = makeError(res, inheritBase ? base.response.error : comm.response?.error ?? {})
    if (error) return { error, res, request: req, bundles: out, pages }
    const rctx = { ...ctx, body: res.body, headers: res.headers, statusCode: res.statusCode }
    if (!r.iterate) {
      out.push(r.output === undefined ? res.body : evalTemplate(r.output, rctx))
      return { bundles: out, request: req, res, pages }
    }
    const items = evalTemplate(r.iterate, rctx) ?? []
    for (const item of items) {
      if (out.length >= limit) break
      const ictx = { ...rctx, item }
      out.push({
        output: r.output === undefined ? item : evalTemplate(r.output, ictx),
        trigger: r.trigger && evalTemplate(r.trigger, ictx),
      })
    }
    if (out.length >= limit || !req.pagination || !items.length) break
    const pctx = { ...ctx, body: res.body, headers: res.headers }
    if (!evalTemplate(req.pagination.condition, pctx)) break
    Object.assign(req.qs, evalTemplate(req.pagination.qs ?? {}, pctx))
  }
  return { bundles: out.map((b) => b.output), triggers: out.map((b) => b.trigger), request: req, pages }
}

const mod = (name) => {
  const m = app.components.module[name]
  return { comm: json(m.codeFiles.communication), iface: json(m.codeFiles.interface), epoch: m.codeFiles.epoch && json(m.codeFiles.epoch) }
}
const rpc = (name) => json(app.components.rpc[name].codeFiles.communication)

async function runModule(name, parameters, opts = {}) {
  const { comm, iface } = mod(name)
  const r = await execute(comm, parameters, opts)
  if (r.error) return r
  const problems = []
  r.bundles.forEach((b, i) => checkAgainstInterface(`${name}[${i + 1}]`, b, iface, (w, m) => problems.push(`${w}: ${m}`)))
  ok(problems.length === 0, `${name}: ${r.bundles.length} bundle(s) match the interface${problems.length ? ` (${problems.slice(0, 5).join('; ')})` : ''}`)
  return r
}
const expectError = (r, type, what) =>
  ok(r.error && r.error.type === type && /^\[\d{3}\] \S/.test(r.error.message), `${what} -> ${r.error ? `${r.error.type} "${r.error.message}"` : 'no error'}`)

/* ------------------------------------------------------------------ scenario */

const DAY = 86_400_000
const at = (days, hour = 9) => {
  const d = new Date(Date.now() + days * DAY)
  d.setUTCHours(hour, 0, 0, 0)
  return d.toISOString()
}
const created = new Set()
const track = (r) => {
  if (r.bundles?.[0]?.id) created.add(r.bundles[0].id)
  for (const p of r.bundles?.[0]?.alsoCreated ?? []) created.add(p.id)
  return r
}

console.log(`Replaying against ${TEST_BASE}\n`)

console.log('Connection')
{
  const c = app.components.connection.socialmcp
  const comm = json(c.codeFiles.communication)
  const good = await send(buildRequest(comm, { parameters: { apiKey: KEY } }, { inheritBase: false }))
  ok(good.statusCode === 200, 'GET /me with the key is accepted')
  const meta = evalTemplate(comm.response.metadata, { body: good.body })
  ok(meta.type === 'email' && /@/.test(meta.value), `metadata shows the account email (${meta.value ? 'present' : 'missing'})`)
  ok(typeof evalTemplate(comm.response.uid, { body: good.body }) === 'string', 'uid is the SocialMCP user id')
  const req = buildRequest(comm, { parameters: { apiKey: KEY } }, { inheritBase: false })
  ok(req.headers['X-SocialMCP-Client'] === 'make/1' && req.headers.Authorization === `Bearer ${KEY}`, 'connection sends Bearer key and X-SocialMCP-Client: make/1')
  const bad = await send(buildRequest(comm, { parameters: { apiKey: 'smcp_wrong' } }, { inheritBase: false }))
  const e = makeError(bad, comm.response.error)
  ok(bad.statusCode === 401 && /^\[401\] /.test(e.message), `a wrong key fails the connection test: "${e?.message}"`)
}

console.log('\nRPCs')
const rpcOut = {}
for (const name of ['listNetworks', 'listAccounts', 'listPosts']) {
  const r = await execute(rpc(name), {})
  rpcOut[name] = r.bundles
  ok(!r.error && r.bundles.every((o) => typeof o.label === 'string' && o.label && typeof o.value === 'string'), `${name}: ${r.bundles.length} option(s), e.g. ${JSON.stringify(r.bundles[0] ?? null)}`)
}
const accountId = rpcOut.listAccounts[0]?.value
if (!accountId) {
  console.log('The test user needs at least one connected account.')
  process.exit(1)
}

console.log('\nAccounts, networks and posting slots')
await runModule('listNetworks', { limit: 10 })
const accounts = await runModule('listAccounts', { limit: 10 })
ok(accounts.bundles[0]?.id === accountId, 'List accounts returns the connected account')
const limited = await runModule('listNetworks', { limit: 1 })
ok(limited.bundles.length === 1, 'Limit 1 returns one network')

// Posting slots every day at 09:00 and 15:00, set through the universal module.
const put = await runModule('makeApiCall', {
  url: '/api/v1/posting-times',
  method: 'PUT',
  headers: [{ key: 'Content-Type', value: 'application/json' }],
  body: JSON.stringify({ times: [{ time: '09:00', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }, { time: '15:00', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }] }),
})
ok(put.bundles?.[0]?.statusCode === 200, `Make an API call: PUT /api/v1/posting-times -> ${put.bundles?.[0]?.statusCode}`)
const me = await runModule('makeApiCall', { url: 'api/v1/me', method: 'GET', qs: [{ key: 'unused', value: '1' }] })
ok(me.bundles?.[0]?.statusCode === 200 && me.bundles[0].body?.user?.id, 'Make an API call: GET api/v1/me (no leading slash) works')
ok(!me.request.headers['Content-Type'] && me.request.headers.Authorization === `Bearer ${KEY}`, 'Make an API call keeps the Base Authorization header')

const slots = await runModule('listOpenPostingSlots', { from: at(31, 0), to: at(45, 0), limit: 5 })
ok(slots.bundles.length === 5, `List open posting slots: ${slots.bundles.length} slots between day 31 and 45 (limit 5)`)
const slotRpc = await execute(rpc('listOpenPostingSlots'), {})
ok(!slotRpc.error && slotRpc.bundles.length > 0 && !Number.isNaN(Date.parse(slotRpc.bundles[0].value)), `listOpenPostingSlots RPC: ${slotRpc.bundles.length} options, e.g. ${JSON.stringify(slotRpc.bundles[0])}`)
ok(slotRpc.request.qs.from.endsWith('+00:00'), `RPC range is sent as ISO 8601 with offset (${slotRpc.request.qs.from})`)

console.log('\nMedia')
const png = readFileSync(join(ROOT, 'assets/icon.png'))
const media = await runModule('uploadMedia', { fileName: 'icon.png', data: png, alt: 'The SocialMCP octopus.' })
ok(!media.error && media.bundles[0]?.id && media.bundles[0].mime === 'image/png', `Upload media (multipart): ${media.error ? media.error.message : media.bundles[0].id}`)
const mediaId = media.bundles?.[0]?.id
const notImage = await runModule('uploadMedia', { fileName: 'notes.txt', data: Buffer.from('not an image') })
expectError(notImage, notImage.res?.statusCode === 415 ? 'DataError' : 'DataError', 'Upload media with a text file')
const fromUrl = await runModule('uploadMediaFromUrl', { url: 'https://getsocialmcp.com/apple-touch-icon.png', alt: 'Icon' })
if (fromUrl.error) console.log(`  note  Upload media from a URL could not fetch the link from the test API: ${fromUrl.error.message}`)
const pageLink = await runModule('uploadMediaFromUrl', { url: 'https://getsocialmcp.com/' })
ok(pageLink.error?.type === 'DataError', `Upload media from a URL with a web page -> ${pageLink.error ? `${pageLink.error.type} "${pageLink.error.message}"` : 'accepted?'}`)

console.log('\nCreate a post')
const single = { content: 'text', text: `Make replay ${Date.now()}: single post with an image.`, mediaIds: mediaId ? [mediaId] : undefined, target: 'accounts', accounts: [accountId], when: 'schedule', scheduledAt: at(35) }
const p1 = track(await runModule('createPost', single))
ok(!p1.error && p1.bundles[0].status === 'scheduled' && p1.bundles[0].parts[0].mediaIds?.[0] === mediaId, `single post with media, scheduled on day 35: ${p1.error?.message ?? p1.bundles[0].id}`)
ok(/^make-[0-9a-f]{64}$/.test(p1.request.body.idempotencyKey), 'an idempotency key is made from the input when none is given')
const p1again = await runModule('createPost', single)
ok(p1again.res.statusCode === 200 && p1again.bundles[0].id === p1.bundles[0].id, 'the same bundle sent again returns the first post (HTTP 200), no double post')
const p1own = track(await runModule('createPost', { ...single, scheduledAt: at(35, 13), idempotencyKey: `own-${Date.now()}` }))
ok(!p1own.error && p1own.bundles[0].id !== p1.bundles[0].id && p1own.request.body.idempotencyKey.startsWith('own-'), 'a mapped idempotency key is used as given')

const slotAt = slots.bundles[0]?.at
const thread = { content: 'thread', parts: [{ text: `Make replay ${Date.now()}: thread 1/2` }, { text: 'Thread 2/2', mediaIds: mediaId ? [mediaId] : [] }], target: 'networks', networks: ['x'], when: 'slot', postingTime: slotAt }
const p2 = track(await runModule('createPost', thread))
ok(!p2.error && p2.bundles[0].kind === 'thread' && p2.bundles[0].slotAt === slotAt, `thread on X in an open posting slot (${slotAt}): ${p2.error?.message ?? p2.bundles[0].id}`)

const withOverride = { content: 'text', text: `Make replay ${Date.now()}: default text.`, target: 'default', when: 'schedule', scheduledAt: at(36), overrides: { x: [{ text: 'X gets its own version.' }] } }
const p3 = track(await runModule('createPost', withOverride))
ok(!p3.error && p3.bundles[0].targets.find((t) => t.network === 'x')?.parts[0].text === 'X gets its own version.', `default networks + per-network version for X: ${p3.error?.message ?? p3.bundles[0].id}`)

// "Next posting slot" may be within days, so it is checked as a request only (never sent).
const nextReq = buildRequest(mod('createPost').comm, { parameters: { content: 'text', text: 'Next slot', target: 'default', when: 'next' }, connection })
ok(nextReq.body.postingTime === 'next' && !('scheduledAt' in nextReq.body) && !('networks' in nextReq.body) && !('accounts' in nextReq.body), 'Next posting slot sends postingTime "next" and nothing for the empty fields (request built, not sent)')
const nowReq = buildRequest(mod('createPost').comm, { parameters: { content: 'text', text: 'Now "quoted" \\ text', target: 'default', when: 'now' }, connection })
ok(JSON.stringify(nowReq.body.parts) === JSON.stringify([{ text: 'Now "quoted" \\ text' }]) && !('postingTime' in nowReq.body), 'Post now sends no time; quotes and backslashes survive the single-part JSON (request built, not sent)')

// An X Article needs an X account with a subscription, so it is checked as a request only (never sent).
const articleReq = buildRequest(mod('createPost').comm, { parameters: { content: 'article', articleTitle: 'A "quoted" title', articleText: '## Why\n\nIt was **slow**.', articleCover: 'med_cover', target: 'networks', networks: ['x'], when: 'now' }, connection })
ok(JSON.stringify(articleReq.body.parts) === JSON.stringify([{ text: '## Why\n\nIt was **slow**.', article: { title: 'A "quoted" title', cover: 'med_cover' } }]), 'X Article sends one part with its Markdown text, title and cover (request built, not sent)')
const articleNoCover = buildRequest(mod('createPost').comm, { parameters: { content: 'article', articleTitle: 'No cover', articleText: 'Body', target: 'default', when: 'now' }, connection })
ok(JSON.stringify(articleNoCover.body.parts) === JSON.stringify([{ text: 'Body', article: { title: 'No cover' } }]), 'X Article with no cover sends no cover field (request built, not sent)')
const articleUpd = buildRequest(mod('updatePost').comm, { parameters: { postId: 'pst_1', content: 'article', articleTitle: 'New title', articleText: 'New body' }, connection })
ok(JSON.stringify(articleUpd.body.parts) === JSON.stringify([{ text: 'New body', article: { title: 'New title' } }]), 'Update a post as an X Article sends the new title beside the new text (request built, not sent)')

// Chosen networks or accounts that map to nothing must never fall back to the default networks.
for (const [target, empty] of [['networks', []], ['networks', ''], ['networks', undefined], ['accounts', []], ['accounts', '']]) {
  const params = { content: 'text', text: `Make replay ${Date.now()}: empty ${target}.`, target, [target]: empty, when: 'schedule', scheduledAt: at(37, 11) }
  const req = buildRequest(mod('createPost').comm, { parameters: params, connection })
  const other = target === 'networks' ? 'accounts' : 'networks'
  ok(Array.isArray(req.body[target]) && req.body[target].length === 0 && !(other in req.body), `${target} mapped to ${JSON.stringify(empty) ?? 'nothing'} sends ${target}: [] (not the default networks)`)
}
const emptyNets = track(await runModule('createPost', { content: 'text', text: `Make replay ${Date.now()}: empty networks.`, target: 'networks', networks: [], when: 'schedule', scheduledAt: at(37, 11) }))
expectError(emptyNets, 'DataError', 'Create a post with chosen networks that map to nothing')
const defaultReq = buildRequest(mod('createPost').comm, { parameters: { content: 'text', text: 'x', target: 'default', networks: ['x'], accounts: ['a'], when: 'now' }, connection })
ok(!('networks' in defaultReq.body) && !('accounts' in defaultReq.body), 'Default networks sends neither networks nor accounts, even with stale values')

const tooLong = await runModule('createPost', { content: 'text', text: 'x'.repeat(400), target: 'networks', networks: ['x'], when: 'schedule', scheduledAt: at(37) })
expectError(tooLong, 'DataError', 'Create a post over the X character limit')

console.log('\nGet, update, search, watch')
const id = p1.bundles[0].id
await runModule('getPost', { postId: id })
const upd = await runModule('updatePost', { postId: id, content: 'text', text: 'Edited from the Make replay.', when: 'schedule', scheduledAt: at(38) })
ok(!upd.error && upd.bundles[0].parts[0].text === 'Edited from the Make replay.' && upd.bundles[0].scheduledAt === at(38) && !upd.bundles[0].parts[0].mediaIds?.length, `Update a post: new text and time (${upd.error?.message ?? JSON.stringify([upd.bundles[0].parts, upd.bundles[0].scheduledAt, at(38)])})`)
const updKeep = await runModule('updatePost', { postId: id, when: 'schedule', scheduledAt: at(39) })
ok(!updKeep.error && updKeep.bundles[0].parts[0].text === 'Edited from the Make replay.' && !('parts' in updKeep.request.body), 'Update a post with no content keeps the text and sends no parts')

const all = await runModule('searchPosts', { status: ['scheduled'], limit: 3 }, { pageSize: 1 })
ok(all.bundles.length === 3 && all.pages.length === 3 && all.pages.slice(1).every((u) => /cursor=/.test(u)), `Search posts follows nextCursor: ${all.pages.length} pages for limit 3 at page size 1`)
ok(new Set(all.bundles.map((b) => b.id)).size === 3, 'no post repeats across pages')
const ranged = await runModule('searchPosts', { from: at(34, 0), to: at(40, 0), limit: 10 })
ok(ranged.bundles.every((b) => b.scheduledAt >= at(34, 0) && b.scheduledAt < at(40, 0)), `Search posts with From and To: ${ranged.bundles.length} post(s) in range`)
const noLimit = await runModule('searchPosts', { status: ['scheduled'] }, { pageSize: 1 })
ok(!noLimit.error && noLimit.bundles.length >= 3 && noLimit.pages.length > 3, `Search posts with Limit left empty returns every match: ${noLimit.bundles.length} post(s) over ${noLimit.pages.length} pages`)
const spaced = await runModule('getPost', { postId: `${id}/cancel` })
ok(spaced.request.url.endsWith(encodeURIComponent(`${id}/cancel`)) && spaced.error?.type === 'DataError', `A mapped post ID with a slash stays one path segment (${spaced.error?.message ?? 'no error'})`)
const none = await runModule('searchPosts', { status: ['missed'], limit: 10 })
ok(!none.error && none.bundles.length === 0, 'Search posts with no matches returns no bundles')

console.log('\nCancel, retry, delete')
const c1 = await runModule('cancelPost', { postId: p2.bundles[0].id })
ok(!c1.error && c1.bundles[0].status === 'canceled', 'Cancel a post')
const retry = await runModule('retryPost', { postId: p2.bundles[0].id })
ok(retry.error && retry.res.statusCode === 409, `Retry a canceled post -> ${retry.error ? `${retry.error.type} "${retry.error.message}"` : 'accepted?'}`)

// Watch posts, run for canceled posts (the trigger only offers outcomes; the request is the same).
const { comm: watchComm, epoch } = mod('watchPosts')
const watch = await runModule('watchPosts', { statuses: ['canceled'], limit: 10 })
ok(watch.request.qs.status === 'canceled' && watch.bundles.some((b) => b.id === p2.bundles[0].id), 'Watch posts: the status filter reaches the API and the canceled post comes back')
ok(watch.triggers.every((t) => t.id && !Number.isNaN(Date.parse(t.date))), `Watch posts: every bundle has a trigger id and date (${JSON.stringify(watch.triggers[0])})`)
const watchPub = await runModule('watchPosts', { statuses: ['published', 'partial', 'failed', 'missed'], limit: 10 })
ok(!watchPub.error && watchPub.request.qs.status === 'published,partial,failed,missed', `Watch posts for every outcome: ${watchPub.bundles.length} bundle(s)`)
const ep = await execute(epoch.url ? epoch : { ...watchComm, response: { ...watchComm.response, ...epoch.response, limit: epoch.response.limit } }, { statuses: ['canceled'] })
ok(!ep.error && ep.bundles.length > 0 && ep.bundles.every((o) => typeof o.label === 'string' && !Number.isNaN(Date.parse(o.date))), `Epoch ("Choose where to start") options: ${JSON.stringify(ep.bundles[0])}`)
ok(ep.bundles.every((o, i, a) => i === 0 || a[i - 1].date >= o.date), 'Epoch lists the most recently changed first')

/**
 * One run of the Watch posts trigger the way Make runs it: the request gets the state of the last run
 * (data.lastDate), Make drops what it already processed (older than the state, or the state's own item),
 * and the state moves to the last bundle (order asc: the most recently changed).
 */
async function poll(state, parameters) {
  const r = await runModule('watchPosts', parameters, { data: state ? { lastDate: state.date, lastId: state.id } : {} })
  if (r.error) return { error: r.error, ids: [], state, request: r.request }
  const fresh = r.bundles
    .map((b, i) => ({ b, t: r.triggers[i] }))
    .filter(({ t }) => !state || t.date > state.date || (t.date === state.date && t.id !== state.id))
  const next = fresh.length ? { id: fresh.at(-1).t.id, date: fresh.at(-1).t.date } : state
  return { ids: fresh.map(({ b }) => b.id), bundles: fresh.map(({ b }) => b), state: next, request: r.request }
}

// A post whose outcome comes after a later post was already seen is still caught. Here: two posts, the
// early one scheduled first; the later one is canceled and seen, then the early one is canceled.
const early = track(await runModule('createPost', { content: 'text', text: `Make replay ${Date.now()}: early post.`, target: 'accounts', accounts: [accountId], when: 'schedule', scheduledAt: at(40) }))
const late = track(await runModule('createPost', { content: 'text', text: `Make replay ${Date.now()}: late post.`, target: 'accounts', accounts: [accountId], when: 'schedule', scheduledAt: at(41) }))
const watchFor = { statuses: ['canceled'], limit: 10 }
let state = { id: '', date: new Date(Date.now() - 1000).toISOString() } // "Since a specific date": just now
await runModule('cancelPost', { postId: late.bundles[0].id })
const run1 = await poll(state, watchFor)
ok(run1.ids.includes(late.bundles[0].id) && !run1.ids.includes(early.bundles[0].id), `Watch posts run 1 sees the later post canceled first (${run1.ids.join(', ')})`)
ok(run1.request.qs.updatedSince === state.date, `Watch posts asks for posts changed since the last run (updatedSince=${run1.request.qs.updatedSince})`)
const seenLate = run1.bundles.find((b) => b.id === late.bundles[0].id)
state = run1.state
await runModule('cancelPost', { postId: early.bundles[0].id })
const run2 = await poll(state, watchFor)
ok(run2.ids.includes(early.bundles[0].id) && !run2.ids.includes(late.bundles[0].id), `Watch posts run 2 still catches the earlier post that changed after the later one was seen (${run2.ids.join(', ')})`)
const earlyNow = run2.bundles.find((b) => b.id === early.bundles[0].id)
const oldDate = (p) => p.publishedAt ?? p.scheduledAt
ok(earlyNow && seenLate && oldDate(earlyNow) < oldDate(seenLate) && earlyNow.updatedAt > seenLate.updatedAt,
  'dated by publishedAt/scheduledAt (the old trigger) that post would have been skipped; by updatedAt it is newer')
const run3 = await poll(run2.state, watchFor)
ok(!run3.error && run3.ids.length === 0, `Watch posts run 3 with nothing new returns nothing again (${run3.ids.join(', ') || 'none'})`)
const first = await poll(undefined, { statuses: ['canceled'], limit: 1 })
ok(!first.error && first.request.qs.updatedSince === '1970-01-01T00:00:00.000Z' && first.ids.length === 1, 'Watch posts with no state yet starts from the oldest change, one bundle at a limit of 1')

for (const postId of created) {
  const d = await runModule('deletePost', { postId, fromNetworks: false })
  ok(!d.error && d.bundles[0].deleted === true && d.request.qs.fromNetworks === 'false', `Delete a post ${postId}`)
}
const gone = await runModule('getPost', { postId: id })
expectError(gone, 'DataError', 'Get a deleted post')
const badKey = await execute(mod('listAccounts').comm, { limit: 1 }).then(async () => {
  const req = buildRequest(mod('listAccounts').comm, { parameters: { limit: 1 }, connection: { apiKey: 'smcp_wrong' } })
  const res = await send(req)
  return { error: makeError(res) }
})
expectError(badKey, 'InvalidAccessTokenError', 'Any module with a deleted key')

console.log(`\n${checks - failures.length}/${checks} checks passed.`)
if (failures.length) {
  console.log('\nFailed:\n' + failures.map((f) => `- ${f}`).join('\n'))
  process.exit(1)
}
