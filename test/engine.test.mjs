import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin, runTargetFor } from '../dev/package-engine.mjs'
import { lockedEngine } from '../dev/engine.mjs'
import { NATIVE_VERSION } from '../dev/release.mjs'
import { NOW, corpus } from '../dev/recall-data.mjs'

const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const notes = corpus('words')
const prompt = '接口老是被人刷怎么办'
const original = ['A0', 'B9']
const session = (id, title = null, projectKey = 'shop') => ({
  id, title, projectKey, origin: 'user', lastTurn: null,
})

const make = ({ settings, ...rest } = {}) =>
  loadPluginFromSource(source, {
    now: NOW,
    settings: { keepCount: 100, keepDays: 30, ...settings },
    storage: {
      state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map((n) => [n.id, n])) },
    },
    sessions: notes.map((n) => session(n.id, n.title)),
    nativeStart: (native) => native.say({ ready: true }),
    nativeSend: (msg, native) => {
      const scores = msg.docs.map((d) =>
        d.startsWith('接口文档生成') ? 0.72 : d.startsWith('登录接口限流') ? 0.68 : 0.35,
      )
      native.say({ id: msg.id, scores })
    },
    ...rest,
  })

async function change(p, key, value) {
  p.setSetting(key, value)
  await p.emit('settings.changed', { key, secret: false, value })
}
async function ask(p, text = prompt, id = 'query', project) {
  const answer = await p.hook('session.beforeSend', {
    sessionId: id,
    session: session(id, null, project),
    text,
  })
  const hint = answer?.attach?.[0]?.text ?? ''
  return [...hint.matchAll(/id: (\w+)/g)].map((m) => m[1])
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('native plugin declares headless demand-start worker and defaults to zero native activity', async () => {
  const config = source.manifest.extensions['sh.kettu']
  assert.equal(source.manifest.name, 'threadtail')
  assert.equal(config.native.start, 'demand')
  assert.equal(config.native.headless, true)
  assert(config.permissions.includes('native'))
  assert(!config.permissions.includes('plugins.call'))
  assert.equal(config.settings.find((s) => s.key === 'localModel').default, 'ask')
  const p = make()
  await p.emit('session.created', { session: session('query') })
  assert.deepEqual(await ask(p), original)
  assert.equal(p.native.starts, 0)
  assert.equal(p.native.sent.length, 0)
})

test('first-time home page guides mode selection and supports live switching without setting conflicts', async () => {
  const p = make()
  const home1 = await p.hook('view.data', { view: 'home', locale: 'zh-CN' })
  const guide = home1.blocks.find((b) => b.id === 'local-mode-guide')
  assert.ok(guide && guide.type === 'notice')
  assert.deepEqual(guide.actions.map((a) => a.id), ['localModeOn', 'localModeOff'])
  assert.equal(p.native.starts, 0)

  const onReply = await p.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  assert.match(onReply.notice, /已开启本地语义增强/)
  assert.equal(p.native.running, true)
  assert.deepEqual(await ask(p), ['B9', 'A0'])

  const home2 = await p.hook('view.data', { view: 'home', locale: 'zh-CN' })
  assert.equal(home2.blocks.find((b) => b.id === 'local-mode-guide'), undefined)
  const panelOn = home2.blocks.find((b) => b.id === 'local-mode-panel')
  assert.ok(panelOn && panelOn.type === 'disclosure')
  assert.equal(panelOn.blocks[1].actions[0].id, 'localModeOff')

  const offReply = await p.hook('view.action', { view: 'home', action: 'localModeOff', locale: 'zh-CN' })
  assert.match(offReply.notice, /原版极简模式/)
  assert.equal(p.native.running, false)
  assert.deepEqual(await ask(p, prompt, 'q-after-off'), original)

  // Explicit Settings override locks the mode and hides home toggle button
  await change(p, 'localModel', 'on')
  assert.equal(p.native.running, true)
  const homeLocked = await p.hook('view.data', { view: 'home', locale: 'zh-CN' })
  assert.equal(homeLocked.blocks.find((b) => b.id === 'local-mode-panel').blocks.length, 1)
  await change(p, 'localModel', 'off')
  assert.equal(p.native.running, false)
})

test('redacts secrets, sends no session IDs, and stops cleanly when disabled', async () => {
  const p = make()
  await change(p, 'localModel', 'on')
  assert.deepEqual(await ask(p, prompt + ' token=secretkey123'), ['B9', 'A0'])
  assert.equal(p.native.sent.length, 1)
  const [msg] = p.native.sent
  assert.equal(typeof msg.id, 'number')
  assert.equal(msg.q, prompt + ' token=***')
  assert.equal(msg.docs.length, notes.length)
  assert.doesNotMatch(JSON.stringify(msg), /secretkey123|"A0"|"B9"/)
  await change(p, 'localModel', 'off')
  assert.equal(p.native.running, false)
  assert.deepEqual(await ask(p, prompt, 'next'), original)
  assert.equal(p.native.starts, 1)
})

test('temporary, unselected, declined, general-knowledge, browse, and explicit continuation never call worker', async () => {
  const p = make()
  await change(p, 'localModel', 'on')
  for (const text of [
    '[临时] ' + prompt,
    '不要参考之前的会话 ' + prompt,
    'CSV 字段里有逗号怎么转义？',
    '[回忆] ' + prompt,
    '继续',
    '继续昨天的对话',
  ]) {
    await ask(p, text, 'q-' + text.slice(0, 6))
  }
  assert.deepEqual(await ask(p, prompt, 'other', 'outside'), [])
  assert.equal(p.native.sent.length, 0)
})

test('attachSummary=false and matchKeywords=false strictly restrict worker inputs to titles only', async () => {
  const p = make({ settings: { attachSummary: false, matchKeywords: false } })
  await change(p, 'localModel', 'on')
  await ask(p, '登录接口限流和接口文档生成')
  assert.equal(p.native.sent.length, 1)
  const { docs } = p.native.sent[0]
  assert(docs.every((text) => notes.some((n) => n.title === text)))
})

test('1-note project privacy guard stays quiet on vague prompts below high threshold', async () => {
  const single = notes[0]
  const p = loadPluginFromSource(source, {
    now: NOW,
    settings: { localModel: 'on' },
    storage: { state: { projects: { shop: 'shop' }, notes: { [single.id]: single } } },
    sessions: [session(single.id, single.title)],
    nativeStart: (n) => n.say({ ready: true }),
    nativeSend: (msg, n) => n.say({ id: msg.id, scores: [0.55] }),
  })
  await p.emit('session.created', { session: session('q1') })
  assert.deepEqual(await ask(p, '排查一下客户端反馈', 'q1'), [])
})

test('unready, unavailable, or malformed replies fall back to JS baseline', async () => {
  // One that never gets ready is waited for, but not beyond what Kettu allows a message.
  const unready = make({ nativeStart() {} })
  await change(unready, 'localModel', 'on')
  const waited = ask(unready)
  await tick()
  await unready.advance(400)
  assert.deepEqual(await waited, original)
  assert.equal(unready.native.sent.length, 0)
  for (const options of [
    { nativeStart() { throw Error('not available') } },
    { nativeSend: (msg, n) => n.say({ id: msg.id, scores: 'bad' }) },
    { nativeSend: (msg, n) => n.say({ id: msg.id, scores: [0.5] }) },
    { nativeSend() { throw Error('exited') } },
  ]) {
    const p = make(options)
    await change(p, 'localModel', 'on')
    assert.deepEqual(await ask(p), original)
  }
})

test('busy worker skips concurrent calls, detaches cold timeout without killing worker, and kills stuck worker after 10s', async () => {
  let lastNative = null
  let lastId = 0
  const p = make({
    nativeSend: (msg, n) => {
      lastNative = n
      lastId = msg.id
    },
  })
  await change(p, 'localModel', 'on')
  const first = ask(p)
  await tick()
  assert.deepEqual(await ask(p, prompt, 'other'), original)
  assert.equal(p.native.sent.length, 1)
  // Cold hook deadline (320ms) detaches without killing worker so cold vectors finish warming
  await p.advance(340)
  assert.deepEqual(await first, original)
  assert.equal(p.native.running, true)
  // Late reply completes warming and clears pending
  lastNative.say({ id: lastId, scores: notes.map((n) => (n.id === 'B9' ? 0.72 : n.id === 'A0' ? 0.68 : 0.35)) })
  await tick()
  assert.equal(p.native.running, true)

  // Now simulate a genuinely hung worker (no reply for 10s) -> killed with cooldown
  const stuck = ask(p, prompt, 'q-stuck')
  await tick()
  await p.advance(350)
  assert.deepEqual(await stuck, original)
  assert.equal(p.native.running, true)
  await p.advance(10_000)
  assert.equal(p.native.running, false)
  assert.deepEqual(await ask(p, prompt, 'retry'), original)
  assert.equal(p.native.starts, 1)
})

test('redacts secrets before focus() and across the 600-char boundary', async () => {
  const p = make()
  await change(p, 'localModel', 'on')
  const longWithPassword =
    '数据库密码：\nHunter2Secret99\n' + '接口今天在压测环境出现了较多重试和排队现象，'.repeat(6) + '为什么登录接口限流还是连不上？'
  await ask(p, longWithPassword, 'q-pwd')
  assert.equal(p.native.sent.length, 1)
  assert.doesNotMatch(p.native.sent[0].q, /Hunter2Secret99/)

  const crossing600 = '接口限流排查说明：' + '背景补充内容，'.repeat(80) + ' ghp_1234567890abcdef1234567890abcdef 为什么会失败？'
  await ask(p, crossing600, 'q-ghp')
  assert.equal(p.native.sent.length, 2)
  assert.doesNotMatch(p.native.sent[1].q, /ghp_123456/)
})

test('labelled values in harmless looking parts never reach the worker, from a question or a note', async () => {
  const values = ['ab12/CD34/ef56/gh78/ij90', 'abcdefgh/1234567890123456', '12345678/abcdefghij1234']
  for (const [i, value] of values.entries()) {
    const old = [{ ...notes[0], title: '网关 key: ' + value, words: '令牌\n' + value }, ...notes.slice(1)]
    const p = make({ settings: { localModel: 'on' }, sessions: old.map((n) => session(n.id, n.title)),
      storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(old.map((n) => [n.id, n])) } } })
    await p.emit('session.created', { session: session('q') })
    await ask(p, prompt + '，key:    ' + value, 'q')
    assert.equal(p.native.sent.length, 1)
    assert.match(p.native.sent[0].q, /key: \*\*\*/)
    // Cut by the length limit of a question, no part of it may stay either.
    await ask(p, '接口限流' + '说明，'.repeat(390 - i) + 'key: ' + value + ' 为什么接口老是被人刷？', 'long')
    assert.doesNotMatch(JSON.stringify(p.native.sent), /ab12|CD34|gh78|abcdefg|12345678/)
  }
})

test('sanitizes lone UTF-16 surrogates and handles null reply without killing worker', async () => {
  const badNotes = [{ ...notes[0], title: '异常标题\ud83d测试' }, ...notes.slice(1)]
  let replies = 0
  const p = loadPluginFromSource(source, {
    now: NOW,
    settings: { keepCount: 100, keepDays: 30, localModel: 'on' },
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(badNotes.map((n) => [n.id, n])) } },
    sessions: badNotes.map((n) => session(n.id, n.title)),
    nativeStart: (n) => n.say({ ready: true }),
    nativeSend: (msg, n) => {
      replies++
      if (replies === 1) n.say(null)
      else n.say({ id: msg.id, scores: msg.docs.map((d) => (d.startsWith('接口文档生成') ? 0.72 : d.startsWith('异常标题') ? 0.68 : 0.35)) })
    },
  })
  await p.emit('session.created', { session: session('q0') })
  await ask(p, prompt, 'q1')
  assert.equal(p.native.sent.length, 1)
  assert.doesNotMatch(p.native.sent[0].docs[0], /[\uD800-\uDFFF]/)
  // Null reply did not kill the worker or trigger cooldown
  assert.equal(p.native.running, true)
  assert.deepEqual(await ask(p, prompt, 'q2'), ['B9', 'A0'])
})

test('forgetting, clearing summaries/notes, and unticking a project stop the worker to wipe cached note text', async () => {
  for (const act of ['forget', 'clearSummaries', 'clear', 'choose']) {
    const p = make({ settings: { localModel: 'on' } })
    await p.emit('session.created', { session: session('q-init') })
    assert.equal(p.native.running, true)
    if (act === 'forget') await p.hook('view.action', { view: 'home', action: 'forget', row: 'A0', locale: 'zh-CN' })
    else if (act === 'clearSummaries') await p.hook('view.action', { view: 'home', action: 'clearSummaries', locale: 'zh-CN' })
    else if (act === 'clear') await p.hook('view.action', { view: 'home', action: 'clear', locale: 'zh-CN' })
    else await p.hook('view.action', { view: 'home', action: 'choose', values: { on: [] }, locale: 'zh-CN' })
    assert.equal(p.native.running, false, `Expected worker stopped on ${act}`)
  }
})

test('startup failure surfaces home warning, pauses auto-retries, and allows manual retry', async () => {
  let failStart = true
  const p = make({
    settings: { localModel: 'ask' },
    nativeStart: async (n) => {
      if (failStart) {
        await n.exit({ outcome: 'ended', exitCode: 1 })
        return
      }
      await n.say({ ready: true })
    },
  })
  await p.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  assert.equal(p.native.starts, 1)
  assert.equal(p.native.running, false)
  // Subsequent session.created must not spam repeated OS prompts
  await p.emit('session.created', { session: session('q-next') })
  assert.equal(p.native.starts, 1)
  const homeFail = await p.hook('view.data', { view: 'home', locale: 'zh-CN' })
  assert.ok(homeFail.blocks.find((b) => b.id === 'local-mode-failed'))

  // Manual retry succeeds once OS allows the app
  failStart = false
  await p.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  assert.equal(p.native.running, true)
  const homeOk = await p.hook('view.data', { view: 'home', locale: 'zh-CN' })
  assert.equal(homeOk.blocks.find((b) => b.id === 'local-mode-failed'), undefined)
})

test('stale home-page toggle respects locked Settings override and stop/start race waits cleanly', async () => {
  const p = make({ settings: { localModel: 'off' } })
  const r = await p.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  assert.match(r.notice, /固定/)
  assert.equal(p.native.running, false)

  // Re-enabling immediately while stop() is in progress awaits stop() and still starts
  const p2 = make({ settings: { localModel: 'ask' } })
  await p2.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  assert.equal(p2.native.running, true)
  const stopping = p2.hook('view.action', { view: 'home', action: 'localModeOff', locale: 'zh-CN' })
  const restarting = p2.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })
  await Promise.all([stopping, restarting])
  assert.equal(p2.native.running, true)
})

test('project debugging cues with 换个思路 or 给另一个接口 are not falsely silenced', async () => {
  const p = make()
  assert.ok((await ask(p, '登录接口限流还是失败，换个思路排查', 'q-dbg1')).includes('A0'))
  assert.ok((await ask(p, '登录接口限流给另一个接口也加上', 'q-dbg2')).includes('A0'))
  assert.deepEqual(await ask(p, '给另一家新店设计登录接口限流方案', 'q-sep'), [])
})

test('opt-out during scoring cancels pending hint and stops worker', async () => {
  const p = make({ nativeSend() {} })
  await change(p, 'localModel', 'on')
  const first = ask(p)
  await tick()
  assert.equal(p.native.sent.length, 1)
  await change(p, 'attach', false)
  assert.deepEqual(await first, [])
  assert.equal(p.native.running, false)
})

test('warms only for opted-in projects, releases after 5-min idle, obeys strict/disabled modes', async () => {
  const p = make({ settings: { localModel: 'on' } })
  await p.emit('session.created', { session: session('other', null, 'outside') })
  assert.equal(p.native.starts, 0)
  await p.emit('session.created', { session: session('q') })
  assert.equal(p.native.starts, 1)
  assert.equal(p.native.sent.length, 0)
  await p.advance(300001)
  assert.equal(p.native.running, false)
  await p.emit('session.created', { session: session('q2') })
  assert.equal(p.native.starts, 2)
  for (const [key, value] of [
    ['onlyRelated', true],
    ['adaptive', false],
    ['semantic', false],
  ]) {
    await change(p, key, value)
    await ask(p, prompt, 'q-' + key)
    assert.equal(p.native.running, false)
    await change(p, key, !value)
    assert.equal(p.native.running, true)
  }
  assert.equal(p.native.sent.length, 0)
})

test('multi-platform manifest builder emits valid 4-platform targets and --release works without --version', () => {
  assert.equal(runTargetFor('linux'), 'threadtail-rank')
  assert.equal(runTargetFor('darwin'), 'ThreadTailRank.app')
  assert.equal(runTargetFor('win32'), 'threadtail-rank.exe')
  const hash = 'a'.repeat(64)
  const base = `https://github.com/hsjgsjs/ThreadTail/releases/download/v${lockedEngine().version}`
  const programs = [
    { platform: 'linux', arch: 'x64', url: `${base}/threadtail-rank-linux-x64.tar.gz`, sha256: hash, size: 1024, run: 'threadtail-rank' },
    { platform: 'linux', arch: 'arm64', url: `${base}/threadtail-rank-linux-arm64.tar.gz`, sha256: hash, size: 1024, run: 'threadtail-rank' },
    { platform: 'darwin', arch: 'arm64', url: `${base}/threadtail-rank-darwin-arm64.tar.gz`, sha256: hash, size: 1024, run: 'ThreadTailRank.app' },
    { platform: 'win32', arch: 'x64', url: `${base}/threadtail-rank-win32-x64.zip`, sha256: hash, size: 1024, run: 'threadtail-rank.exe' },
  ]
  const built = localPlugin({ programs, version: NATIVE_VERSION })
  assert.equal(built.manifest.version, NATIVE_VERSION)
  assert.equal(built.manifest.extensions['sh.kettu'].native.programs.length, 4)
  assert.equal(built.manifest.extensions['sh.kettu'].native.headless, true)

  // Regression test for P2-1: CLI --release without --version must not drop args[0]
  const tmp = mkdtempSync(path.join(tmpdir(), 'tt-pkg-cli-'))
  try {
    const pFile = path.join(tmp, 'programs.json')
    const outDir = path.join(tmp, 'out')
    writeFileSync(pFile, JSON.stringify(programs, null, 2))
    execFileSync(process.execPath, ['dev/package-engine.mjs', '--release', pFile, outDir], { stdio: 'pipe' })
    const manifest = JSON.parse(readFileSync(path.join(outDir, 'plugin.json'), 'utf8'))
    assert.equal(manifest.version, NATIVE_VERSION)
    assert.deepEqual(manifest.extensions['sh.kettu'].native.programs, programs)
    assert.equal(manifest.extensions['sh.kettu'].native.programs[2].run, 'ThreadTailRank.app')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

// Cleanup that nobody clicked for --------------------------------------------------------------------

const MIN = 60_000
const DAY = 24 * 60 * MIN
const view = (p, id) => p.hook('view.data', id ? { view: 'note', params: { id }, locale: 'zh-CN' } : { view: 'home', params: {}, locale: 'zh-CN' })
const home = async (p) => JSON.stringify((await view(p)).blocks.filter((b) => /^local-mode/.test(b.id ?? '')))
/** A worker that keeps what it was sent until its process ends, as the real cache does. */
const holding = (options = {}) => {
  const held = new Set()
  const p = make({
    settings: { localModel: 'on' },
    nativeStart: (native) => { held.clear(); return native.say({ ready: true }) },
    nativeSend: (msg, native) => {
      for (const d of msg.docs) held.add(d)
      return native.say({ id: msg.id, scores: msg.docs.map(() => 0.4) })
    },
    ...options,
  })
  return { p, holds: (text) => p.native.running && [...held].some((d) => d.includes(text)) }
}
const list = (patch = {}, drop = []) => notes.filter((n) => !drop.includes(n.id)).map((n) => ({ ...session(n.id, n.title), ...patch[n.id] }))
/** What Kettu says about single sessions is `after` from the start. The list only shows it once told to. */
const turning = (after) => {
  let shown = list()
  return { options: { sessions: after, sessionsList: () => shown }, turn: () => { shown = after } }
}

test('confirmed deletion, a new project or origin, expiry and overflow all end the worker that saw the text', async () => {
  const target = notes.find((n) => n.id === 'A1')
  const same = list()
  const cases = {
    'deleted, seen on the home page': [list({}, ['A1']), (p) => view(p)],
    'deleted, seen on its own page': [list({}, ['A1']), (p) => view(p, 'A1')],
    'moved to another project': [list({ A1: { projectKey: 'elsewhere' } }), (p) => view(p, 'A1')],
    'no longer a chat of the user': [list({ A1: { origin: 'subagent' } }), (p) => view(p)],
    'marked as temporary': [list({ A1: { title: '[临时] 不记了' } }), (p) => view(p)],
    'more notes than allowed': [same, (p) => { p.setSetting('keepCount', 5); return view(p) }],
    'older than allowed': [same, (p) => { p.setSetting('keepDays', 1); return view(p) }],
    'found by the ten-minute wake': [list({}, ['A1']), (p) => p.emit('background.wake', {})],
    'a turn in another project': [same, (p) =>
      p.emit('session.turnEnded', { session: session('A1', target.title, 'other'), outcome: 'completed', durationMs: 1 })],
  }
  for (const [name, [after, act]] of Object.entries(cases)) {
    const { options, turn } = turning(after)
    const { p, holds } = holding({ ...options,
      storage: { state: { projects: { shop: 'shop', other: 'other' }, filled: ['shop', 'other'], notes: Object.fromEntries(notes.map((n) => [n.id, n])) } } })
    await p.emit('session.created', { session: session('q0') })
    await ask(p)
    assert.ok(holds(target.title), name + ': the worker saw the note')
    turn()
    await act(p)
    await tick()
    assert.equal(p.native.running, false, name)
    assert.ok(!holds(target.title), name)
    // The next chat gets a new worker, which never hears of a removed note.
    const sent = p.native.sent.length
    await p.emit('session.created', { session: session('q1') })
    await ask(p, prompt, 'q1')
    assert.ok(p.native.sent.length > sent, name)
    for (const { docs } of p.native.sent.slice(sent)) assert.ok(!docs.some((d) => d.includes(target.title)), name)
  }
})

test('temporary errors, archived and busy chats neither lose a note nor end the worker', async () => {
  for (const failure of ['Kettu is starting', 'No session data available', 'timeout: No session A1 yet']) {
    const broken = { ...session('A1'), get title() { throw Error(failure) } }
    const { p } = holding({ sessions: [...list({}, ['A1']), broken], sessionsList: () => list({}, ['A1']) })
    await p.emit('session.created', { session: session('q0') })
    await ask(p)
    await view(p)
    await view(p, 'A1')
    assert.ok(p.storage.get('state').notes.A1, failure)
    assert.equal(p.native.running, true, failure)
  }
  const { p } = holding({ sessions: list({ A1: { archived: true }, A2: { state: 'running' } }) })
  await p.emit('session.created', { session: session('q0') })
  await view(p, 'A1')
  await view(p, 'A2')
  assert.ok(p.storage.get('state').notes.A1 && p.storage.get('state').notes.A2)
  assert.equal(p.native.running, true)
})

test('a note removed while a question is on its way is neither scored later nor suggested', async () => {
  // Removed while the worker computes: the answer is dropped with the worker.
  let reply
  const { options, turn } = turning(list({}, ['A0']))
  const p = make({ ...options, settings: { localModel: 'on' }, nativeSend: (msg, native) => {
    reply = () => native.say({ id: msg.id, scores: msg.docs.map((d) => (d.startsWith('登录接口限流') ? 0.8 : 0.3)) })
  } })
  await p.emit('session.created', { session: session('q0') })
  const waiting = ask(p)
  await tick()
  assert.equal(p.native.sent.length, 1)
  turn()
  await view(p, 'A0')
  assert.equal(p.native.running, false)
  assert.ok(!(await waiting).includes('A0'))
  await assert.rejects(reply())

  // Removed between the list of notes and the request: a restarted worker must not get the old text.
  let hold = null
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const q = make({ settings: { localModel: 'on' }, sessionsList: async () => {
    if (hold) {
      hold = null
      entered.resolve(null)
      await gate.promise
    }
    return list()
  } })
  await q.emit('session.created', { session: session('q0') })
  hold = true
  const late = ask(q)
  await entered.promise
  await q.hook('view.action', { view: 'home', action: 'forget', row: 'A0', locale: 'zh-CN' })
  await q.emit('session.created', { session: session('q9') })
  assert.equal(q.native.running, true)
  gate.resolve(null)
  assert.ok(!(await late).includes('A0'))
  for (const { docs } of q.native.sent) assert.ok(!docs.some((d) => d.startsWith('登录接口限流')))
})

test('switching summaries or keywords off ends the worker that was given them', async () => {
  for (const key of ['attachSummary', 'matchKeywords', 'summarize']) {
    const { p } = holding()
    await p.emit('session.created', { session: session('q0') })
    await ask(p)
    await change(p, key, false)
    assert.equal(p.native.running, false, key)
    await p.emit('session.created', { session: session('q1') })
    await ask(p, prompt, 'q1')
    const { docs } = p.native.sent.at(-1)
    const gone = notes.find((n) => n.summary && n.words)
    if (key !== 'matchKeywords') assert.ok(!docs.some((d) => d.includes(gone.summary)), key)
    if (key !== 'attachSummary') assert.ok(!docs.some((d) => d.includes(gone.words.slice(0, 20))), key)
  }
})

// Starts and ends ------------------------------------------------------------------------------------

/** Kettu's own start button on the plugin's page. The script did not ask for this one. */
const startedByUser = async (p) => { await p.native.start() }

test('a worker the user starts on the plugin page after a failure is taken over, used and released', async () => {
  let works = false
  const p = make({ settings: { localModel: 'on' }, nativeStart: async (native) => {
    if (works) return native.say({ ready: true })
    await native.exit({ outcome: 'ended', exitCode: 1 })
  } })
  await p.emit('session.created', { session: session('q0') })
  assert.match(await home(p), /local-mode-failed/)
  works = true
  await startedByUser(p)
  assert.equal(p.native.running, true)
  assert.doesNotMatch(await home(p), /local-mode-failed/)
  assert.deepEqual(await ask(p), ['B9', 'A0'])
  assert.equal(p.native.sent.length, 1)
  // A retry from an old page finds it running and does not start another.
  const again = await p.hook('view.action', { view: 'home', action: 'localModeRetry', locale: 'zh-CN' })
  assert.match(again.notice, /已开启/)
  assert.equal(p.native.starts, 2)
  assert.deepEqual(await ask(p, prompt, 'q2'), ['B9', 'A0'])
  // It is released when idle, like one of our own, and comes back with the next chat.
  await p.advance(5 * MIN + 1)
  assert.equal(p.native.running, false)
  await p.emit('session.created', { session: session('q3') })
  assert.equal(p.native.running, true)
  await p.hook('view.action', { view: 'home', action: 'forget', row: 'A0', locale: 'zh-CN' })
  assert.equal(p.native.running, false)
})

test('a worker the user starts is ended again where it may not run', async () => {
  const off = [{ localModel: 'off' }, { localModel: 'ask' }, { localModel: 'on', onlyRelated: true }, { localModel: 'on', semantic: false },
    { localModel: 'on', attach: false }, { localModel: 'on', adaptive: false }]
  for (const settings of off) {
    const p = make({ settings })
    await startedByUser(p)
    await tick()
    assert.equal(p.native.running, false, JSON.stringify(settings))
    await ask(p)
    assert.equal(p.native.sent.length, 0)
  }
  const empty = loadPluginFromSource(source, { now: NOW, settings: { localModel: 'on' }, nativeStart: (n) => n.say({ ready: true }) })
  await startedByUser(empty)
  await tick()
  assert.equal(empty.native.running, false, 'no project selected')
})

test('stopping a worker that is still starting is no failure', async () => {
  // Kettu rejects the pending start then. The next chat must be able to start again.
  let refuse = null
  const p = make({ settings: { localModel: 'on' }, nativeStart: (native) => refuse === false ? native.say({ ready: true })
    : new Promise((_, reject) => { refuse = () => { refuse = false; reject(Error('The plugin was stopped')) } }) })
  const created = p.emit('session.created', { session: session('q0') })
  await tick()
  assert.match(await home(p), /正在启动/)
  await p.hook('view.action', { view: 'home', action: 'forget', row: 'A0', locale: 'zh-CN' })
  refuse()
  await created
  assert.doesNotMatch(await home(p), /local-mode-failed/)
  await p.emit('session.created', { session: session('q1') })
  assert.equal(p.native.running, true)
  // Neither is a stop by the user or by Kettu itself.
  await p.native.exit({ outcome: 'stopped' })
  assert.doesNotMatch(await home(p), /local-mode-failed/)
  await p.emit('session.created', { session: session('q2') })
  assert.equal(p.native.running, true)
})

test('the home page tells an unsupported computer from a failed, unready, idle or unneeded engine', async () => {
  const refused = 'The plugin brings no program for this computer: its system or architecture'
  const on = (p) => p.hook('view.action', { view: 'home', action: 'localModeOn', locale: 'zh-CN' })

  let p = make({ nativeStart: (native) => { native.running = false; throw Error(refused) } })
  const reply = await on(p)
  assert.match(reply.notice, /不支持.*原版/)
  assert.doesNotMatch(reply.notice, /已开启/)
  let page = await home(p)
  assert.match(page, /local-mode-unsupported/)
  assert.match(page, /正在使用原版极简模式/)
  assert.doesNotMatch(page, /隐私与安全性|已开启|重新尝试|~50 MB/)
  assert.deepEqual(await ask(p), original)
  await p.emit('session.created', { session: session('q1') })
  assert.equal(p.native.starts, 1, 'no further tries')
  const english = await p.hook('view.data', { view: 'home', params: {}, locale: 'en' })
  assert.match(JSON.stringify(english.blocks), /No local semantic engine for this computer/)
  assert.doesNotMatch(JSON.stringify(english.blocks.filter((b) => /^local-mode/.test(b.id ?? ''))), /Privacy & Security/)
  // Known before the first try of the next run, and forgotten once an engine works.
  p = make({ storage: { state: p.storage.get('state') } })
  assert.match(await home(p), /local-mode-unsupported/)
  await p.emit('session.created', { session: session('q2') })
  assert.doesNotMatch(await home(p), /unsupported/)
  assert.ok(!('noEngine' in p.storage.get('state')))
  // Choosing classic mode ends the notice.
  p = make({ nativeStart: (native) => { native.running = false; throw Error(refused) } })
  await on(p)
  await p.hook('view.action', { view: 'home', action: 'localModeOff', locale: 'zh-CN' })
  assert.match(await home(p), /原版极简 · 0 内存/)

  // Any other failure keeps the way to retry, and the hint for macOS.
  p = make({ nativeStart: (native) => { native.running = false; throw Error('The program could not be checked') } })
  assert.match((await on(p)).notice, /未能启动/)
  page = await home(p)
  assert.match(page, /local-mode-failed.*隐私与安全性.*重新尝试启动/)
  // Kettu holds one down that keeps ending. Only the user can start it, on the plugin's page.
  p = make({ settings: { localModel: 'on' } })
  await p.emit('session.created', { session: session('q0') })
  await p.native.exit({ outcome: 'down', exitCode: 1 })
  assert.match(await home(p), /多次意外退出.*手动启动/)
  await startedByUser(p)
  assert.match(await home(p), /~50 MB/)

  // Started but not ready, chosen but idle, and chosen without a project are not "on".
  p = make({ nativeStart() {} })
  assert.match((await on(p)).notice, /正在启动/)
  page = await home(p)
  assert.match(page, /未运行/)
  assert.match(page, /正在启动/)
  p = make({ settings: { localModel: 'on' } })
  assert.match(await home(p), /当前未运行/)
  p = make({ storage: { state: { projects: {}, notes: {} } } })
  assert.match((await on(p)).notice, /勾选项目后/)
  assert.match(await home(p), /尚未勾选项目/)
  assert.equal(p.native.starts, 0)
  p = make({ settings: { attach: false } })
  await on(p)
  assert.match(await home(p), /附加旧会话线索.*引擎不会启动/)
})

// What the scores may decide -------------------------------------------------------------------------

/** Scores by title, anything else at the level of an average note. */
const scored = (p, scores, rest = 0.4) => make({ ...p, nativeSend: (msg, native) => native.say({
  id: msg.id, scores: msg.docs.map((d) => Object.entries(scores).find(([title]) => d.startsWith(title))?.[1] ?? rest) }) })
const hintOf = async (p, text) => {
  await p.emit('session.created', { session: session('query') })
  return (await p.hook('session.beforeSend', { sessionId: 'query', session: session('query'), text }))?.attach?.[0]?.text ?? ''
}
const ids = (hint) => [...hint.matchAll(/id: (\w+)/g)].map((m) => m[1])

test('a low score never removes a clear literal match or a technical name, and withdraws its summary', async () => {
  const on = { settings: { localModel: 'on' } }
  const text = '登录接口限流的次数改成每分钟二十次'
  const sure = await hintOf(scored(on, { 登录接口限流: 0.8 }), text)
  assert.match(sure, /可能直接相关/)
  const summary = notes.find((n) => n.id === 'A0').summary
  assert.ok(sure.includes(summary))
  const doubtful = await hintOf(scored(on, { 登录接口限流: 0.41, 接口文档生成: 0.8 }), text)
  assert.ok(ids(doubtful).includes('A0'))
  assert.ok(!doubtful.includes(summary))
  assert.match(doubtful, /未必有关/)
  // The only word that says what is meant is a name. A model for Chinese cannot judge it.
  const titles = { settings: { localModel: 'on', summarize: false } }
  assert.deepEqual(ids(await hintOf(scored(titles, { 'Postgres 端口冲突': 0.41, 定时任务重复执行: 0.7 }), '本地的 Postgres 今天又起不来')), ['A2'])
})

test('two literal matches far apart keep both pointers, but only the closer one shares details', async () => {
  const pair = [{ ...notes[0], id: 'near', title: '商品搜索支持拼音', summary: '加了拼音字段。', words: '' },
    { ...notes[0], id: 'far', title: '商品搜索接口修复', summary: '改成参数化查询。', words: '' }, ...notes.slice(20)]
  const p = scored({ settings: { localModel: 'on' }, storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(pair.map((n) => [n.id, n])) } },
    sessions: pair.map((n) => session(n.id, n.title)) }, { 商品搜索支持拼音: 0.82, 商品搜索接口修复: 0.62 })
  const hint = await hintOf(p, '商品搜索支持首字母')
  assert.deepEqual(ids(hint), ['near', 'far'])
  assert.match(hint, /加了拼音字段/)
  assert.doesNotMatch(hint, /参数化查询/)
})

test('level scores leave a match alone that both passes agree on, and drop a stray word', async () => {
  const on = { settings: { localModel: 'on' } }
  const level = { 内存泄漏排查: 0.617, 'WebSocket 断线重连': 0.62, 定时任务重复执行: 0.608, 支付回调重复处理: 0.56 }
  assert.deepEqual(ids(await hintOf(scored(on, level), '服务隔几天就自己重启')), ['B1'])
  assert.deepEqual(ids(await hintOf(scored(on, { ...level, 内存泄漏排查: 0.47 }), '服务隔几天就自己重启')), [])
})

test('likeness alone needs a clear lead and a question with content', async () => {
  const on = { settings: { localModel: 'on' } }
  const quiet = '樱花季想出国玩怎么办手续'
  assert.deepEqual(ids(await hintOf(scored(on, { 签证材料清单: 0.6 }), quiet)), ['C7'])
  assert.deepEqual(ids(await hintOf(scored(on, { 签证材料清单: 0.6, 路由器信号差: 0.57, 咖啡豆太酸: 0.56 }), quiet)), [])
  // Nothing is left of these without the name, or without what someone asked.
  for (const text of ['vim 怎么退出', 'tmux 怎么退出', '客服在问咱们店里发的券', '有同事提到那边的门店', '领导问起楼下的快递']) {
    const p = scored(on, { 签证材料清单: 0.75, '导出 CSV 乱码': 0.75, 优惠券叠加规则: 0.75 })
    assert.deepEqual(ids(await hintOf(p, text)), [], text)
    assert.equal(p.native.sent.length, 0, text)
  }
  for (const text of ['客服在问发的券最多能叠几张', '有同事提到门店收银很慢', '编辑器里打字怎么退出全屏']) {
    const p = scored(on, { 优惠券叠加规则: 0.75 })
    assert.ok(ids(await hintOf(p, text)).includes('B6'), text)
  }
})
