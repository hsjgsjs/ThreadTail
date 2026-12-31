// Exercise Kettu's own QuickJS wrapper. Host calls only use synthetic session metadata.
// node dev/host-check.mjs <Kettu checkout> [Kettu checkout with dependencies] [plugin folder]
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const root = path.resolve(process.argv[2])
const installed = path.resolve(process.argv[3] ?? root)
const folder = path.resolve(process.argv[4] ?? path.join(import.meta.dirname, '../plugin'))
const deps = createRequire(path.join(installed, 'package.json'))
const vite = createRequire(deps.resolve('vite'))
const { rolldown } = await import(pathToFileURL(vite.resolve('rolldown')).href)
async function hostModule(file) {
  const bundle = await rolldown({
    input: path.join(root, file),
    platform: 'node',
    resolve: { alias: { '@shared': path.join(root, 'src/shared') } },
  })
  try {
    const { output } = await bundle.generate({ format: 'esm' })
    assert.equal(output.length, 1)
    return import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))
  } finally { await bundle.close() }
}
const { PluginEnvironment, DEFAULT_LIMITS } = await hostModule('src/plugin-host/environment.ts')
const { gatewayList, gatewayInput, GATEWAY_TOOL } = await hostModule('src/agent-host/tool-gateway.ts')

// Verify the generated example with Kettu's own compact tool list and parser.
// Only the history tool name and a synthetic ID are used. No agent gets a message.
function checkGateway(hint, id) {
  const footer = hint.split('\n').at(-1)
  const direct = 'read_session_history'
  assert.ok(footer.indexOf(direct) >= 0 && footer.indexOf(direct) < footer.indexOf(GATEWAY_TOOL))
  const tools = gatewayList([{ name: direct }])
  assert.ok(tools.some(t => t.name === GATEWAY_TOOL))
  const example = footer.match(/call_kettu_tool\((\{.*\})\)/)?.[1]
  assert.ok(example)
  assert.deepEqual(gatewayInput(JSON.parse(example.replace('<ID>', id))), { tool: direct, arguments: { id } })
}
const { newQuickJSWASMModuleFromVariant } = deps('quickjs-emscripten-core')
const variant = deps('@jitl/quickjs-wasmfile-release-sync').default
const engine = { instantiate: () => newQuickJSWASMModuleFromVariant(variant) }

const source = readFileSync(path.join(folder, 'sh.kettu/main.js'), 'utf8')
const manifest = JSON.parse(readFileSync(path.join(folder, 'plugin.json')))
const cfg = manifest.extensions['sh.kettu']
const settings = Object.fromEntries(cfg.settings.filter(s => s.key).map(s => [s.key, s.default]))
const corpus = Object.values(JSON.parse(readFileSync(new URL('recall-notes.json', import.meta.url))))
const base = { projectKey: 'sandbox', origin: 'user', state: 'ready', archived: false, lastTurn: null }
const target = { title: '冬季保暖衣物', summary: '出门穿上厚外套以免着凉。', words: '低温防寒, 御寒衣服, 防冻' }
const randomChars = (i, n) => Array.from({ length: n }, (_, j) => String.fromCharCode(0x4e00 + ((i * 353 + j) * 31 % 20760))).join('')
const round = n => Math.round(n * 10) / 10

async function scenario(size, stress = false) {
  const notes = Array.from({ length: size }, (_, i) => ({
    project: base.projectKey, id: 'item' + i, title: '事项' + i, at: Date.now() - 60000 * i,
    turn: 1, dirty: false, tries: 0,
    ...(i === 0 ? target : stress ? {
      title: randomChars(i, 40), summary: randomChars(i + 100, 70), words: randomChars(i + 200, 240),
    } : corpus[(i - 1) % corpus.length]),
  }))
  const sessions = notes.map(({ id, title }) => ({ ...base, id, title }))
  const state = { projects: { sandbox: 'Sandbox' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) }
  const errors = []
  let calls = 0, reads = 0
  const start = performance.now()
  const vm = await PluginEnvironment.create({
    engine,
    onCrash: reason => errors.push(reason),
    log: (level, text) => { if (level !== 'info') errors.push(text) },
    callHost(name, [key]) {
      switch (name) {
        case 'storage.get': return state
        case 'storage.set': return null
        case 'settings.get': reads++; return key === 'keepCount' ? size : settings[key]
        case 'sessions.list': calls++; return { sessions }
        default: errors.push('Unexpected call ' + name); throw Error(name)
      }
    },
  }, source)
  const startup = performance.now() - start
  try {
    const times = [], settingReads = []
    for (let i = 0; i < 10; i++) {
      const id = 'q' + i
      const before = performance.now(), previous = reads
      const { errors: hookErrors, answers } = await vm.hook('session.beforeSend', {
        session: { ...base, id }, sessionId: id, text: '天冷了穿啥抗冻',
      })
      times.push(performance.now() - before)
      settingReads.push(reads - previous)
      assert.deepEqual(hookErrors, [])
      assert.deepEqual(errors, [])
      if (settings.semantic && !stress) {
        const hint = answers[0]?.attach[0].text ?? ''
        assert.match(hint, /id: item0/)
        assert.doesNotMatch(hint, /外套|防冻/)
        checkGateway(hint, 'item0')
      }
    }
    assert.equal(calls, times.length)
    const laterTimes = []
    const follow = async (id, text) => {
      const lastTurn = { outcome: 'completed', endedAt: Date.now(), durationMs: 1, changedFiles: 0 }
      const before = performance.now()
      const result = await vm.hook('session.beforeSend', { session: { ...base, id, lastTurn }, sessionId: id, text })
      laterTimes.push(performance.now() - before)
      assert.deepEqual(result.errors, [])
      assert.deepEqual(errors, [])
      return result.answers[0]?.attach?.[0]?.text ?? ''
    }
    assert.equal(await follow('q0', '继续'), '')
    assert.equal(calls, times.length)
    if (settings.semantic && !stress) {
      assert.equal(await follow('q0', '继续「冬季保暖衣物」'), '')
      assert.match(await follow('q0', '[回忆] 继续「冬季保暖衣物」'), /id: item0/)
    }
    const fresh = await follow('later', '再检查冬季保暖衣物')
    assert.match(fresh, /id: item0/)
    assert.doesNotMatch(fresh, /外套|防冻|更早的会话/)
    checkGateway(fresh, 'item0')
    assert.equal(await follow('later', '冬季保暖衣物'), '')
    // Kettu delivers settings.changed to active scripts outside manifest.events.
    // Check the same warm instance, including a second change back to its default.
    if (settings.semantic && !stress) {
      assert.ok(!cfg.events.includes('settings.changed'))
      for (const enabled of [false, true]) {
        settings.semantic = enabled
        vm.event('settings.changed', { key: 'semantic', secret: false, value: enabled })
        const id = 'toggle-' + enabled
        const checked = await vm.hook('session.beforeSend', {
          session: { ...base, id }, sessionId: id, text: '天冷了穿啥抗冻',
        })
        assert.deepEqual(checked.errors, [])
        assert.deepEqual(errors, [])
        assert.equal((checked.answers[0]?.attach[0].text ?? '').includes('id: item0'), enabled)
      }
    }
    console.log({ version: manifest.version, size, stress, deadlineMs: DEFAULT_LIMITS.beforeSendMs,
      startup: round(startup), first: round(times[0]), warmMedian: round(times.slice(1).sort((a, b) => a - b)[4]),
      firstReads: settingReads[0], warmReads: Math.max(...settingReads.slice(1)),
      maxMs: round(Math.max(...times)), runs: times.length, followMaxMs: round(Math.max(...laterTimes)) })
  } finally { vm.dispose() }
  // Kettu reports failed runtime teardown through the host log, even when
  // every hook succeeded and dispose() returned normally.
  assert.deepEqual(errors, [], 'Errors during scenario shutdown')
}
// A full inbox can hide old chats from the first page. Exercise real host
// error propagation for a missing ID and an unrelated temporary failure.
async function cleanup() {
  const projects = { a: 'A', b: 'B', c: 'C' }
  const notes = Array.from({ length: 300 }, (_, i) => ({
    id: 'n' + i, title: 'Topic ' + i, summary: 'Summary ' + i, words: 'words ' + i,
    project: 'abc'[Math.floor(i / 100)], at: Date.now() - i * 1000, turn: 1, dirty: false, tries: 0,
  }))
  const sessions = notes.map(n => ({ ...base, id: n.id, title: n.title, projectKey: n.project, archived: n.id === 'n225' }))
  const stored = { projects, notes: Object.fromEntries(notes.map(n => [n.id, n])) }
  let writes = 0, lists = 0, gets = 0
  const errors = []
  const vm = await PluginEnvironment.create({
    engine, onCrash: reason => errors.push(reason),
    log: (level, text) => { if (level !== 'info') errors.push(text) },
    callHost(name, [key, value]) {
      switch (name) {
        case 'storage.get': return stored
        case 'storage.set': writes++; stored.notes = value.notes; return null
        case 'settings.get': return key === 'keepCount' ? 100 : settings[key]
        case 'sessions.list': lists++; return { sessions: sessions.slice(0, 200) }
        case 'sessions.get':
          gets++
          if (key === 'n240') throw Error('No session n240')
          if (key === 'n241') throw Error('No session data available')
          return sessions.find(s => s.id === key)
        default: errors.push(name); throw Error(name)
      }
    },
  }, source)
  try {
    const page = await vm.hook('view.data', { view: 'home', params: {}, locale: 'zh-CN' })
    assert.deepEqual(page.errors, [])
    assert.deepEqual(errors, [])
    assert.ok(Array.isArray(page.answers[0].blocks))
    assert.deepEqual([lists, gets, writes], [1, 100, 1])
    assert.equal(Object.keys(stored.notes).length, 299)
    assert.equal(stored.notes.n240, undefined)
    assert.equal(stored.notes.n241.summary, 'Summary 241')
    assert.equal(stored.notes.n225.summary, 'Summary 225')
    console.log({ cleanup: 'passed', lists, gets, writes })
  } finally { vm.dispose() }
  assert.deepEqual(errors, [], 'Errors during cleanup shutdown')
}
await cleanup()
await scenario(30)
await scenario(100)
await scenario(100, true)
