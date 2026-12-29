import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin, runTargetFor } from '../dev/package-engine.mjs'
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
  for (const options of [
    { nativeStart() {} },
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
  const programs = [
    { platform: 'linux', arch: 'x64', url: 'https://github.com/hsjgsjs/ThreadTail/releases/download/v2.0.0/threadtail-rank-linux-x64.tar.gz', sha256: hash, size: 1024, run: 'threadtail-rank' },
    { platform: 'linux', arch: 'arm64', url: 'https://github.com/hsjgsjs/ThreadTail/releases/download/v2.0.0/threadtail-rank-linux-arm64.tar.gz', sha256: hash, size: 1024, run: 'threadtail-rank' },
    { platform: 'darwin', arch: 'arm64', url: 'https://github.com/hsjgsjs/ThreadTail/releases/download/v2.0.0/threadtail-rank-darwin-arm64.tar.gz', sha256: hash, size: 1024, run: 'ThreadTailRank.app' },
    { platform: 'win32', arch: 'x64', url: 'https://github.com/hsjgsjs/ThreadTail/releases/download/v2.0.0/threadtail-rank-win32-x64.zip', sha256: hash, size: 1024, run: 'threadtail-rank.exe' },
  ]
  const built = localPlugin({ programs, version: '2.0.0' })
  assert.equal(built.manifest.version, '2.0.0')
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
    assert.equal(manifest.extensions['sh.kettu'].native.programs.length, 4)
    assert.equal(manifest.extensions['sh.kettu'].native.programs[2].run, 'ThreadTailRank.app')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
