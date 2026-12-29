// Integration check against a local native build and Kettu checkout. No installation or live data.
// Usage: node dev/check-engine.mjs ../kettu dist/threadtail-v2-local
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { NOW, rows, APART, corpus } from './recall-data.mjs'

const kettuRoot = path.resolve(process.argv[2])
const folder = path.resolve(process.argv[3])
const repoRoot = path.resolve(import.meta.dirname, '..')
const deps = createRequire(path.join(kettuRoot, 'package.json'))
const vite = createRequire(deps.resolve('vite'))
const { rolldown } = await import(pathToFileURL(vite.resolve('rolldown')).href)
const tmp = mkdtempSync(path.join(tmpdir(), 'threadtail-check-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
symlinkSync(path.join(kettuRoot, 'node_modules'), path.join(tmp, 'node_modules'), 'dir')

async function hostModule(file) {
  const bundle = await rolldown({
    input: path.join(kettuRoot, 'src', file),
    platform: 'node',
    external: (id) => !id.startsWith('semver/') && /^[a-z]/i.test(id),
    resolve: { alias: { '@shared': path.join(kettuRoot, 'src/shared') } },
  })
  try {
    const { output } = await bundle.generate({ format: 'esm' })
    assert.equal(output.length, 1)
    const dest = path.join(tmp, path.basename(file) + '.mjs')
    writeFileSync(dest, output[0].code)
    return import(pathToFileURL(dest).href)
  } finally {
    await bundle.close()
  }
}

const { PluginEnvironment } = await hostModule('plugin-host/environment.ts')
const { NativePrograms } = await hostModule('agent-host/plugin-runtime/native-programs.ts')
const { nativeDomain } = await hostModule('agent-host/plugin-runtime/domains/native.ts')
const { readPackageFolder, readPackage } = await hostModule('agent-host/plugins/package.ts')
const { folderPaths } = await hostModule('agent-host/plugins/native-manifest.ts')
const { unpackProgram } = await hostModule('agent-host/plugins/program-archive.ts')

const manifest = readFileSync(path.join(folder, 'plugin.json'), 'utf8')
const files = await readPackageFolder(folder, undefined, true, folderPaths(manifest))
const { contents } = readPackage(files, '0.1.110')
assert.equal(contents.name, 'threadtail')
assert.equal(contents.programs.start, 'demand')
assert.equal(contents.programs.headless, true)
assert(contents.permissions.includes('native'))
assert(!contents.permissions.includes('plugins.call'))
assert.deepEqual(contents.warnings, [])
const [program] = contents.programs.programs
assert.equal(program.platform, process.platform)
assert.equal(program.arch, process.arch)

const unpacked = path.join(tmp, 'unpacked')
mkdirSync(unpacked)
const kind = program.path.endsWith('.zip') ? 'zip' : 'tar.gz'
await unpackProgram(path.join(folder, program.path), kind, unpacked)
const file =
  process.platform === 'darwin'
    ? path.join(unpacked, program.run, 'Contents', 'MacOS', 'threadtail-rank')
    : path.join(unpacked, program.run)
const script = readFileSync(path.join(folder, contents.script.entry), 'utf8')
const { newQuickJSWASMModuleFromVariant } = deps('quickjs-emscripten-core')
const variant = deps('@jitl/quickjs-wasmfile-release-sync').default
const engine = { instantiate: () => newQuickJSWASMModuleFromVariant(variant) }

const settings = Object.fromEntries(contents.settings.filter((x) => x.key).map((x) => [x.key, x.default]))
assert.equal(settings.localModel, 'ask')
Object.assign(settings, { keepDays: 30, keepCount: 100 })

const evData = JSON.parse(execFileSync(process.execPath, [path.join(repoRoot, 'dev/everyday.mjs'), '--cases'], { encoding: 'utf8' }))
const paData = JSON.parse(execFileSync(process.execPath, [path.join(repoRoot, 'dev/paraphrases.mjs'), '--cases'], { encoding: 'utf8' }))
const trData = JSON.parse(execFileSync(process.execPath, [path.join(repoRoot, 'dev/title-recall.mjs'), '--cases'], { encoding: 'utf8' }))

const shift = Date.now() - NOW
const activeSessions = []
const notesMap = {}
for (const [pk, list] of [
  ['shop', corpus('words')],
  ['daily', evData.notes],
  ['bench', paData.notes],
  ['sample', trData.notes],
]) {
  for (const n of list) {
    const keyId = `${pk}_${n.id}`
    notesMap[keyId] = { ...n, id: keyId, project: pk, at: n.at + shift }
    activeSessions.push({ id: keyId, title: n.title, origin: 'user', projectKey: pk, lastTurn: null })
  }
}
const activeState = {
  projects: { shop: 'shop', daily: 'daily', bench: 'bench', sample: 'sample' },
  notes: notesMap,
  seen: [], links: [], muted: [], excluded: [], forgotten: [],
}

const id = contents.name
const errors = []
let vm, child, domain, ready = false, calls = 0, sends = 0, counter = 0
const pids = []
const problem = (e) => errors.push(String(e))

async function boot() {
  const native = new NativePrograms({
    programs: {
      async attach(_, { file: f, cwd }, out) {
        const c = (child = spawn(f, [], { cwd, stdio: 'pipe', env: {} }))
        c.on('error', problem)
        pids.push(c.pid)
        c.stdout.setEncoding('utf8').on('data', out.stdout)
        c.stderr.setEncoding('utf8').on('data', out.stderr)
        const ended = new Promise((r) => c.on('close', (code, signal) => r({ code, signal })))
        return {
          pid: c.pid, stdin: c.stdin, ended,
          hold(on) { if (on) c.stdout.pause(); else c.stdout.resume() },
          async end() { c.stdin.end(); await ended },
        }
      },
      async stopped() { if (child?.exitCode === null) child.kill() },
      async dispose() { if (child?.exitCode === null) child.kill() },
    },
    plugins: {
      installed: () => [{ id, revision: '1', start: contents.programs.start, script: true, bar: null }],
      ready: async () => ({ file, cwd: tmp, app: false }),
      firstStart: () => null,
      ran() {},
    },
    wake: async () => {},
    loaded: () => true,
    loading: () => false,
    async deliver(_, event, payload) {
      if (payload.message?.ready) ready = true
      vm.event(event, payload)
    },
    started() {},
    log(_, level, msg) { if (level === 'error') problem(msg) },
    changed() {},
  })
  domain = nativeDomain(() => ({ native }))
  vm = await PluginEnvironment.create(
    {
      engine,
      onCrash: problem,
      log(level, msg) { if (level !== 'info') problem(msg) },
      async callHost(name, args) {
        switch (name) {
          case 'storage.get': return activeState
          case 'storage.set': return null
          case 'settings.get': return settings[args[0]]
          case 'sessions.list': return { sessions: activeSessions }
          case 'views.refresh': return null
          default:
            assert.equal(domain.calls[name]?.permission, 'native')
            calls++
            if (name === 'native.send') sends++
            await domain.calls[name].run({ pluginId: id }, args)
            return null
        }
      },
    },
    script,
  )
  await domain.start(Promise.resolve())
  domain.loaded(id)
  native.revive(id)
  native.sync()
}

async function shutdown() {
  await domain.dispose()
  vm.dispose()
}

async function toggle(value) {
  settings.localModel = value
  ready = false
  const reply = await vm.hook('settings.changed', { key: 'localModel', value }, 'call')
  assert.deepEqual(reply.errors, [])
}

async function askOnce(projectKey, text) {
  const sessionId = 'q' + ++counter
  const before = sends
  const start = performance.now()
  const reply = await vm.hook('session.beforeSend', {
    sessionId,
    session: { id: sessionId, origin: 'user', projectKey, lastTurn: null, title: null },
    text,
  })
  const ms = performance.now() - start
  assert.deepEqual(reply.errors, [])
  const hint = reply.answers[0]?.attach?.[0]?.text ?? ''
  return {
    ids: [...hint.matchAll(/id: (\w+)/g)].map((m) => m[1]),
    ms,
    usedNative: sends !== before,
  }
}

const pct = (arr, q) => {
  const s = [...arr].sort((a, b) => a - b)
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] * 10) / 10
}

async function runRecall() {
  const results = [], times = [], warmNative = []
  let coldFirstMs = null
  for (const text of [...rows.map((r) => r.query), ...APART]) {
    const r = await askOnce('shop', text)
    results.push(r.ids.map((x) => x.replace(/^shop_/, '')))
    times.push(r.ms)
    if (r.usedNative) {
      if (coldFirstMs === null) coldFirstMs = Math.round(r.ms * 10) / 10
      else warmNative.push(r.ms)
    }
  }
  const top1 = rows.filter((row, i) => row.id === results[i][0]).length
  const found = rows.filter((row, i) => results[i].includes(row.id)).length
  const clean = rows.filter((row, i) => results[i].length === 1 && results[i][0] === row.id).length
  const unrelated = results.slice(rows.length).filter((ids) => ids.length).length
  assert.deepEqual(errors, [])
  return {
    results,
    summary: {
      mode: settings.localModel, top1, found, clean, unrelated, coldFirstMs,
      warmMedMs: warmNative.length ? pct(warmNative, 0.5) : null,
      warmP95Ms: warmNative.length ? pct(warmNative, 0.95) : null,
      allP95Ms: pct(times, 0.95),
    },
  }
}

async function runSuite(name, pk, data) {
  let top1 = 0, found = 0, near = 0, fresh = 0
  const warm = []
  let first = true
  for (const q of data.queries) {
    const r = await askOnce(pk, q.text)
    const stripped = r.ids.map((x) => x.replace(new RegExp('^' + pk + '_'), ''))
    if (r.usedNative) { if (first) first = false; else warm.push(r.ms) }
    if (q.target) {
      if (stripped[0] === q.target) top1++
      if (stripped.includes(q.target)) found++
    } else if (stripped.length) {
      if (q.kind === 'near') near++; else fresh++
    }
  }
  return { name, targets: data.queries.filter((q) => q.target).length, top1, found, near, fresh, warmMedMs: warm.length ? pct(warm, 0.5) : null }
}

try {
  await boot()
  const baseline = await runRecall()
  console.log('OFF:', JSON.stringify(baseline.summary))
  assert.equal(calls, 0)
  assert.equal(pids.length, 0)

  await toggle('on')
  for (let i = 0; i < 500 && !ready; i++) await wait(10)
  assert(ready, 'No ready message')
  await wait(10)

  const enhanced = await runRecall()
  console.log('ON_RECALL:', JSON.stringify(enhanced.summary))
  assert.equal(pids.length, 1)
  assert(sends > 0)
  assert(enhanced.summary.clean >= baseline.summary.clean)

  const ev = await runSuite('everyday', 'daily', evData)
  const pa = await runSuite('paraphrases', 'bench', paData)
  const tr = await runSuite('title_recall', 'sample', trData)
  console.log('ON_SUITES:', JSON.stringify([ev, pa, tr]))
  assert(ev.found >= 18 && pa.found >= 18 && tr.found >= 18, 'Expected major paraphrase uplift')
  assert(enhanced.summary.unrelated <= 2, 'Too many unrelated recall hints: ' + enhanced.summary.unrelated)
  assert(ev.fresh <= 5, 'Too many everyday fresh false hints: ' + ev.fresh)
  assert(pa.fresh <= 3, 'Too many paraphrase fresh false hints: ' + pa.fresh)
  assert(tr.near <= 12, 'Too many title-recall near false hints: ' + tr.near)

  if (process.platform === 'linux') {
    console.log(readFileSync('/proc/' + child.pid + '/status', 'utf8').match(/VmRSS:.*/)[0].trim())
  }
  await toggle('off')
  if (process.platform === 'linux') assert(!existsSync('/proc/' + pids[0]))
  const prevCalls = calls
  await shutdown()
  await boot()
  const afterReboot = await runRecall()
  assert.deepEqual(afterReboot.results, baseline.results)
  assert.equal(calls, prevCalls)
  assert.equal(pids.length, 1)
  console.log('PASS native v2 host integration')
} finally {
  await shutdown()
}
