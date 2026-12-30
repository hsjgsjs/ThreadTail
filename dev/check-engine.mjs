// Integration check against a local native build and Kettu checkout. No installation or live data.
// Usage: node dev/check-engine.mjs ../kettu dist/threadtail-v2-local [--cold|--cache]
// --cold runs only the check of new chats with a cold engine, dev/eval/cold-open.mjs.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { NOW, rows, APART, corpus } from './recall-data.mjs'
import { coldOpen } from './eval/cold-open.mjs'

const kettuRoot = path.resolve(process.argv[2])
const folder = path.resolve(process.argv[3])
const cacheOnly = process.argv[4] === '--cache'
const coldOnly = process.argv[4] === '--cold'
assert.ok(process.argv.length === 4 || ((coldOnly || cacheOnly) && process.argv.length === 5), 'Usage: node dev/check-engine.mjs <Kettu checkout> <native plugin folder> [--cold|--cache]')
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
let file =
  process.platform === 'darwin'
    ? path.join(unpacked, program.run, 'Contents', 'MacOS', 'threadtail-rank')
    : path.join(unpacked, program.run)
const script = readFileSync(path.join(folder, contents.script.entry), 'utf8')
const { newQuickJSWASMModuleFromVariant } = deps('quickjs-emscripten-core')
const variant = deps('@jitl/quickjs-wasmfile-release-sync').default
const engine = { instantiate: () => newQuickJSWASMModuleFromVariant(variant) }

/** New chats with a cold engine. Last, because it takes over the clock while it runs. */
async function cold() {
  const failures = await coldOpen({ PluginEnvironment, NativePrograms, nativeDomain, engine, contents, script, file, cwd: tmp })
  for (const failure of failures) console.error('失败  ' + failure)
  if (failures.length) process.exitCode = 1
  else console.log('PASS cold start')
}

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
/** What Kettu's own code says about the program: null, or 'system' where it has none for this computer. */
let bar = null
let native
let vm, child, domain, ready = false, calls = 0, sends = 0, answers = 0, counter = 0
const pids = []
const stored = new Map()
const cacheFile = path.join(tmp, 'vectors.json')
let verify = async () => {}
let encoded = 0
let firstChunk
const problem = (e) => errors.push(String(e))

async function boot() {
  native = new NativePrograms({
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
      installed: () => [{ id, revision: '1', start: contents.programs.start, script: true, bar }],
      ready: async () => { await verify(); return { file, cwd: tmp, app: false } },
      firstStart: () => null,
      ran() {},
    },
    wake: async () => {},
    loaded: () => true,
    loading: () => false,
    async deliver(_, event, payload) {
      if (payload.message?.ready) ready = true
      vm.event(event, payload)
      if (payload.message?.scores || payload.message?.vecs) answers++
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
          case 'storage.get':
            if (cacheOnly && args[0] === 'vectors') return existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : null
            return args[0] === 'state' ? activeState : stored.get(args[0]) ?? null
          case 'storage.set':
            if (cacheOnly && args[0] === 'vectors') writeFileSync(cacheFile, JSON.stringify(args[1]))
            if (args[0] !== 'state') stored.set(args[0], args[1])
            return null
          case 'storage.delete':
            if (cacheOnly && args[0] === 'vectors' && existsSync(cacheFile)) rmSync(cacheFile)
            stored.delete(args[0])
            return null
          case 'settings.get': return settings[args[0]]
          case 'sessions.list': return { sessions: activeSessions }
          case 'sessions.get': {
            const found = activeSessions.find((s) => s.id === args[0])
            if (!found) throw Error('No session ' + args[0])
            return found
          }
          case 'views.refresh': return null
          default:
            assert.equal(domain.calls[name]?.permission, 'native')
            calls++
            if (name === 'native.send') {
              sends++
              if (cacheOnly) {
                assert.ok(args[0].embed?.length)
                encoded += args[0].embed.length
                firstChunk?.resolve(args[0].embed.length)
              }
            }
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
  const answeredInHook = sends > before && answers >= sends
  // A slow first batch outlives its question, and the plugin skips the worker until it is done. People
  // type slower than this loop, so wait for the answer as they would.
  if (sends !== before) await until(() => answers >= sends || !running(), 'scores')
  assert.deepEqual(reply.errors, [])
  const hint = reply.answers[0]?.attach?.[0]?.text ?? ''
  return {
    ids: [...hint.matchAll(/id: (\w+)/g)].map((m) => m[1]),
    ms,
    usedNative: sends !== before, answeredInHook,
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

const running = () => !!child && child.exitCode === null && child.signalCode === null
async function until(test, what) {
  for (let i = 0; i < 500; i++) {
    if (test()) return
    await wait(10)
  }
  assert.fail('Timed out: ' + what)
}
async function page(action, view = 'home', params = {}) {
  const reply = action
    ? await vm.hook('view.action', { view: 'home', action, locale: 'zh-CN' }, 'call')
    : await vm.hook('view.data', { view, params, locale: 'zh-CN' }, 'call')
  assert.deepEqual(reply.errors, [])
  return JSON.stringify(reply.answers[0])
}

// The real process and Kettu's own start and stop rules, without anything installed.
async function lifecycle() {
  await toggle('on')
  await until(() => ready && running(), 'start')
  assert.ok((await askOnce('shop', rows[0].query)).usedNative)

  // A temporary error keeps the note and the process. A confirmed deletion ends both.
  const first = pids.at(-1), gone = activeSessions.findIndex((s) => s.id === 'shop_A1')
  const [session] = activeSessions.splice(gone, 1)
  activeSessions.push({ ...session, get origin() { throw Error('temporarily unavailable') } })
  await page(null, 'note', { id: 'shop_A1' })
  assert.ok(activeState.notes.shop_A1 && running())
  activeSessions.pop()
  await page(null, 'note', { id: 'shop_A1' })
  await until(() => !running(), 'end after a deletion')
  if (process.platform === 'linux') assert(!existsSync('/proc/' + first))

  // The next question starts another process. It answers once ready.
  ready = false
  await askOnce('shop', rows[0].query)
  await until(() => ready && running(), 'restart')
  assert.notEqual(pids.at(-1), first)
  assert.ok((await askOnce('shop', rows[0].query)).usedNative)

  // It crashes before it is ready, the user starts it on the plugin's page, and it is used again.
  await toggle('off')
  const works = file
  file = path.join(tmp, 'broken')
  writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  await toggle('on')
  await until(() => !running(), 'crash')
  await wait(50)
  assert.match(await page(), /local-mode-failed/)
  assert.ok(!(await askOnce('shop', rows[0].query)).usedNative)
  file = works
  ready = false
  await native.startByUser(id)
  await until(() => ready, 'start by the user')
  await wait(50)
  assert.doesNotMatch(await page(), /local-mode-failed/)
  assert.ok((await askOnce('shop', rows[0].query)).usedNative, 'A program the user started must be used')

  // Started by the user while switched off, it is ended again.
  await toggle('off')
  await until(() => !running(), 'switch off')
  await native.startByUser(id)
  await until(() => ready && !running(), 'end while switched off')

  // Kettu's own refusal on a computer without a program.
  await shutdown()
  bar = 'system'
  await boot()
  const before = pids.length
  await toggle('on')
  const told = await page()
  assert.match(told, /local-mode-unsupported/)
  assert.doesNotMatch(told, /隐私与安全性|已开启本地语义增强/)
  assert.ok(!(await askOnce('shop', rows[0].query)).usedNative)
  assert.equal(pids.length, before)
  assert.deepEqual(errors.filter((e) => !/ended by itself/.test(e)), [])
  console.log('LIFECYCLE: deletion, restart, start by the user, switched off, unsupported')
}

// Wall clock, unlike coldOpen's deterministic simulated time. Exercise
// Kettu's real directory hashing, QuickJS, JSON storage and child process.
// Stop the worker explicitly to repeat the idle case without five-minute waits.
async function benchmarkCache() {
  const { listProgram, programHash } = await hostModule('agent-host/plugins/program-files.ts')
  const digest = async () => programHash(await listProgram(unpacked, process.platform === 'win32'))
  const hash = await digest()
  verify = async () => { assert.equal(await digest(), hash) }
  settings.localModel = 'on'
  const chosen = Object.values(notesMap).filter(n => n.project === 'shop').slice(0, 28)
  activeState.notes = Object.fromEntries(chosen.map(n => [n.id, n]))
  const question = rows[0].query
  const samples = 30
  await boot()
  try {
    const cold = await askOnce('shop', question)
    assert.equal(encoded, chosen.length + 1)
    await until(() => existsSync(cacheFile), 'L2 write')
    const kept = JSON.parse(readFileSync(cacheFile, 'utf8'))
    assert.equal(Object.keys(kept.items).length, chosen.length)
    console.log('INITIAL:', { ms: Math.round(cold.ms), encoded, bytes: statSync(cacheFile).size })
    const reference = await askOnce('shop', question)
    assert.equal(reference.ids[0], 'shop_' + rows[0].id)
    const partial = structuredClone(kept)
    delete partial.items[chosen.at(-1).id]
    for (const tier of ['warm', 'L1', 'L2', 'partial', 'empty', 'background']) {
      const times = []
      let fallbacks = 0
      const expected = tier === 'partial' ? 2 : ['empty', 'background'].includes(tier) ? chosen.length + 1 : 1
      for (let i = 0; i < samples; i++) {
        if (tier === 'L1') {
          await native.stop(id)
          await until(() => !running(), 'worker exit')
        }
        if (tier !== 'warm' && tier !== 'L1') {
          await shutdown()
          if (tier === 'partial') writeFileSync(cacheFile, JSON.stringify(partial))
          if (tier === 'empty' || tier === 'background') rmSync(cacheFile, { force: true })
          await boot()
        }
        const before = encoded, replied = answers, started = pids.length
        if (tier === 'background') {
          firstChunk = Promise.withResolvers()
          const wake = await vm.hook('background.wake', {}, 'call')
          assert.deepEqual(wake.errors, [])
          const timeout = wait(5000, 'background dispatch timeout', { ref: false })
          assert.equal(await Promise.race([firstChunk.promise, timeout]), 2)
          firstChunk = undefined
        }
        const result = await askOnce('shop', question)
        assert.equal(pids.length - started, tier === 'warm' ? 0 : 1)
        assert.equal(encoded - before, expected, tier + ' encoded unexpected inputs')
        assert.equal(answers - replied, tier === 'background' ? 2 : 1)
        if (!result.answeredInHook || result.ids.join() !== reference.ids.join()) fallbacks++
        times.push(result.ms)
      }
      console.log(tier, { samples, p50: pct(times, .5), p95: pct(times, .95), max: pct(times, 1), encoded: expected, fallbacks })
      if (expected === 1) assert.equal(fallbacks, 0)
    }
    // Fill three projects with the same synthetic texts under distinct ids.
    // A single foreground request must never exceed the per-project limit.
    for (const total of [100, 300]) {
      await shutdown()
      activeSessions.length = 0
      activeState.notes = {}
      const items = {}
      for (let i = 0; i < total; i++) {
        const project = ['shop', 'bench', 'sample'][Math.floor(i / 100)]
        const n = chosen[i % chosen.length], key = 'stress' + i
        activeState.notes[key] = { ...n, project, id: key }
        activeSessions.push({ id: key, title: n.title, projectKey: project, origin: 'user', lastTurn: null })
        items[key] = { ...kept.items[n.id], project }
      }
      writeFileSync(cacheFile, JSON.stringify({ ...kept, items }))
      await boot()
      const before = encoded
      const result = await askOnce('shop', question)
      console.log('STRESS:', { total, ms: Math.round(result.ms), encoded: encoded - before, bytes: statSync(cacheFile).size })
      assert.equal(encoded - before, 1)
      assert.ok(result.answeredInHook)
    }
    assert.deepEqual(errors, [])
  } finally {
    await shutdown()
  }
}

if (cacheOnly) {
  await benchmarkCache()
  process.exit()
}
if (coldOnly) {
  await cold()
  process.exit()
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
  await lifecycle()
  console.log('PASS native v2 host integration')
} finally {
  await shutdown()
}
await cold()
