#!/usr/bin/env node
// Uploads this folder to an existing Make custom app with Make's TypeScript SDK (@makehq/sdk),
// the route Make's docs now recommend (the VS Code extension is deprecated). It reads the same
// makecomapp.json layout the extension uses, so either tool works.
//
//   node scripts/deploy.mjs --app socialmcp-abc123              # dry run: prints what it would upload
//   MAKE_API_KEY=… MAKE_ZONE=eu1.make.com node scripts/deploy.mjs --app socialmcp-abc123 --live
//
// The Make API key needs the sdk-apps:read and sdk-apps:write scopes. Create the app in Make first
// (Custom Apps → Create a new app) and pass its name (the id in its URL). Every write is read back
// and compared. It never deletes anything and never publishes the app.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const { values: args } = parseArgs({
  options: { app: { type: 'string' }, version: { type: 'string', default: '1' }, live: { type: 'boolean', default: false } },
})
if (!args.app) {
  console.error('Usage: node scripts/deploy.mjs --app <make-app-name> [--version 1] [--live]')
  process.exit(2)
}
const appName = args.app
const version = Number(args.version)
const text = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const manifest = JSON.parse(text('makecomapp.json'))
const types = JSON.parse(text('scripts/module-types.json'))

/** Make API section name for each local code file. */
const MODULE_SECTIONS = { communication: 'api', staticParams: 'parameters', mappableParams: 'expect', interface: 'interface', samples: 'samples', epoch: 'epoch', scope: 'scope' }
const RPC_SECTIONS = { communication: 'api', params: 'parameters' }
const CONNECTION_SECTIONS = { communication: 'api', params: 'parameters' }

const plan = []
plan.push(['app', 'base', manifest.generalCodeFiles.base], ['app', 'groups', manifest.generalCodeFiles.groups], ['app', 'docs', manifest.generalCodeFiles.readme], ['app', 'icon', 'assets/icon.png'])
for (const [name, c] of Object.entries(manifest.components.connection))
  for (const [k, rel] of Object.entries(c.codeFiles)) if (rel && CONNECTION_SECTIONS[k]) plan.push([`connection ${name}`, CONNECTION_SECTIONS[k], rel])
for (const [name, r] of Object.entries(manifest.components.rpc))
  for (const [k, rel] of Object.entries(r.codeFiles)) if (rel && RPC_SECTIONS[k]) plan.push([`rpc ${name}`, RPC_SECTIONS[k], rel])
for (const [name, m] of Object.entries(manifest.components.module))
  for (const [k, rel] of Object.entries(m.codeFiles)) if (rel && MODULE_SECTIONS[k]) plan.push([`module ${name} (typeId ${types[name].typeId})`, MODULE_SECTIONS[k], rel])

if (!args.live) {
  console.log(`Dry run for app ${appName} v${version}. Would upload:`)
  for (const [what, section, rel] of plan) console.log(`  ${what.padEnd(48)} ${section.padEnd(11)} <- ${rel}`)
  console.log('\nRun again with --live (and MAKE_API_KEY, MAKE_ZONE) to upload.')
  process.exit(0)
}

const { MAKE_API_KEY, MAKE_ZONE } = process.env
if (!MAKE_API_KEY || !MAKE_ZONE || !/^[a-z0-9.]+\.make\.com$/.test(MAKE_ZONE)) {
  console.error('Set MAKE_API_KEY and MAKE_ZONE (a bare host like eu1.make.com or us1.make.com).')
  process.exit(2)
}
let Make
try {
  ;({ Make } = await import('@makehq/sdk'))
} catch {
  console.error('Install the SDK first: npm install')
  process.exit(2)
}
const make = new Make(MAKE_API_KEY, MAKE_ZONE)
const sdk = make.sdk

const same = (a, b) => {
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b))
  } catch {
    return a.trim() === b.trim()
  }
}
const problems = []
async function put(what, write, read, body) {
  await write(body)
  const back = await read()
  const okay = same(typeof back === 'string' ? back : JSON.stringify(back), body)
  if (!okay) problems.push(`${what}: read-back differs`)
  console.log(`${okay ? 'ok  ' : 'DIFF'} ${what}`)
}

const app = await sdk.apps.get(appName, version, { cols: ['name', 'version', 'public'] })
console.log(`App ${app.name} v${app.version} (${app.public ? 'PUBLISHED: changes go live to everyone with the invite link' : 'private'})`)

// App-level sections.
const g = manifest.generalCodeFiles
await put('base', (b) => sdk.apps.setSection(appName, version, 'base', b), () => sdk.apps.getSection(appName, version, 'base'), text(g.base))
await put('groups', (b) => sdk.apps.setSection(appName, version, 'groups', b), () => sdk.apps.getSection(appName, version, 'groups'), text(g.groups))
await sdk.apps.setDocs(appName, version, text(g.readme))
await sdk.apps.setIcon(appName, version, readFileSync(join(ROOT, 'assets/icon.png')))
console.log('ok   docs and icon')

// Connection (app-global; Make names it, so find it by label).
const remoteConnection = {}
const existingConnections = await sdk.connections.list(appName)
for (const [local, c] of Object.entries(manifest.components.connection)) {
  let conn = existingConnections.find((x) => x.label === c.label)
  if (!conn) conn = await sdk.connections.create(appName, { type: c.connectionType, label: c.label })
  remoteConnection[local] = conn.name
  for (const [k, rel] of Object.entries(c.codeFiles)) {
    const section = CONNECTION_SECTIONS[k]
    if (!rel || !section) continue
    await put(`connection ${conn.name} ${section}`, (b) => sdk.connections.setSection(conn.name, section, b), () => sdk.connections.getSection(conn.name, section), text(rel))
  }
}

// RPCs before the modules that use them.
const existingRpcs = new Set((await sdk.rpcs.list(appName, version)).map((r) => r.name))
for (const [name, r] of Object.entries(manifest.components.rpc)) {
  if (!existingRpcs.has(name)) await sdk.rpcs.create(appName, version, { name, label: r.label })
  await sdk.rpcs.update(appName, version, name, { label: r.label, connection: remoteConnection[r.connection] })
  for (const [k, rel] of Object.entries(r.codeFiles)) {
    const section = RPC_SECTIONS[k]
    if (!rel || !section) continue
    await put(`rpc ${name} ${section}`, (b) => sdk.rpcs.setSection(appName, version, name, section, b), () => sdk.rpcs.getSection(appName, version, name, section), text(rel))
  }
}

// Modules.
const existingModules = new Map((await sdk.modules.list(appName, version)).map((m) => [m.name, m]))
for (const [name, m] of Object.entries(manifest.components.module)) {
  const typeId = types[name].typeId
  const remote = existingModules.get(name)
  if (!remote) await sdk.modules.create(appName, version, { name, typeId, label: m.label, description: m.description, moduleInitMode: 'blank' })
  else if (remote.typeId !== undefined && remote.typeId !== typeId) problems.push(`module ${name}: exists with typeId ${remote.typeId}, expected ${typeId} (Make can't change a module's type)`)
  await sdk.modules.update(appName, version, name, { label: m.label, description: m.description, connection: remoteConnection[m.connection] })
  for (const [k, rel] of Object.entries(m.codeFiles)) {
    const section = MODULE_SECTIONS[k]
    if (!rel || !section) continue
    await put(`module ${name} ${section}`, (b) => sdk.modules.setSection(appName, version, name, section, b), () => sdk.modules.getSection(appName, version, name, section), text(rel))
  }
}

console.log(problems.length ? `\nDone with ${problems.length} problem(s):\n- ${problems.join('\n- ')}` : '\nDone. Every section was read back and matches.')
console.log('Check in Make: each action module\'s type (Create, Read, Update, Delete) as listed in makecomapp.json (actionCrud).')
process.exit(problems.length ? 1 : 0)
