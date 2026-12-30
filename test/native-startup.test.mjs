// The worker is started by a new chat, and in Kettu the first message follows at once. These tests keep the
// two together and let the worker take its time, on the clock of the test host.
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { NOW, corpus } from '../dev/recall-data.mjs'

const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const HOUR = 3_600_000
const LIMIT = 30
// As many notes as are kept, newest first, so that every new chat pushes the last one out.
const all = corpus('words')
const wanted = all.filter((n) => ['A0', 'B9'].includes(n.id))
const notes = [...wanted, ...all.filter((n) => !wanted.includes(n))].slice(0, LIMIT)
  .map((n, i) => ({ ...n, at: NOW - (i + 1) * HOUR }))
const prompt = '服务隔几天就自己重启'
// The stand-in for the model always means this one. The classic pass never comes to it by itself, whatever
// else it finds: `fallback` below asks it anew each time.
const scored = ['A0']
/** Kettu gives a message 500 ms, loading the script included. */
const CEILING = 400

const chat = (id, title = null) => ({ id, title, projectKey: 'shop', origin: 'user', lastTurn: null })
const tick = () => new Promise((resolve) => setImmediate(resolve))
/** Lets everything happen that does not wait for the clock. */
const settle = async () => { for (let i = 0; i < 12; i++) await tick() }

/** A worker that says nothing by itself. It holds every text it was sent until its process ends. */
function bench({ settings = {}, state = {}, ...options } = {}) {
  const held = new Set()
  const requests = []
  const p = loadPluginFromSource(source, {
    now: NOW,
    settings: { keepCount: LIMIT, keepDays: 30, localModel: 'on', ...settings },
    storage: { state: { projects: { shop: 'shop' }, filled: ['shop'], notes: Object.fromEntries(notes.map((n) => [n.id, { ...n }])), ...state } },
    sessions: notes.map((n) => chat(n.id, n.title)),
    nativeStart: () => held.clear(),
    nativeSend: (msg) => {
      for (const d of msg.docs) held.add(d)
      requests.push(msg)
    },
    ...options,
  })
  const scores = (msg) => msg.docs.map((d) => (d.startsWith('登录接口限流') ? 0.8 : d.startsWith('接口文档生成') ? 0.7 : 0.35))
  return {
    p,
    requests,
    ready: async () => { await p.native.say({ ready: true }); await settle() },
    answer: async (msg = requests.at(-1)) => { await p.native.say({ id: msg.id, scores: scores(msg) }); await settle() },
    /** Whether a process that still runs has seen this title. */
    holds: (title) => p.native.running && [...held].some((d) => d.startsWith(title)),
  }
}

/** A message on its way, with how it ended once it did. */
function send(p, id = 'q', text = prompt) {
  const at = p.clock.now
  const one = { done: false, ids: null, hint: null, took: 0 }
  p.hook('session.beforeSend', { sessionId: id, session: chat(id), text }).then((reply) => {
    one.hint = reply?.attach?.[0]?.text ?? ''
    one.ids = [...one.hint.matchAll(/id: (\w+)/g)].map((m) => m[1])
    one.took = p.clock.now - at
    one.done = true
  })
  return one
}
/** As Kettu does it: the chat and its first message, neither waiting for the other. */
async function open(p, id = 'q', text = prompt) {
  void p.emit('session.created', { session: chat(id) })
  const one = send(p, id, text)
  await settle()
  return one
}
/** What the same notes give at this moment without the model, to the letter. */
async function fallback(p, text = prompt) {
  const plain = bench({ now: p.clock.now, settings: { localModel: 'off' }, state: structuredClone(p.storage.get('state')) }).p
  const one = send(plain, 'control', text)
  await settle()
  assert.equal(one.done, true)
  assert.equal(plain.native.starts, 0)
  assert.ok(!one.ids.includes(scored[0]), 'a scored answer can be told from this one')
  return one.hint
}
/** The message got exactly what it would have got without the model. */
const fellBack = async (p, one, text = prompt) => {
  assert.equal(one.done, true, text)
  assert.equal(one.hint, await fallback(p, text), text)
}
const ended = (p, id, title = '全新的话题 ' + id) =>
  p.emit('session.turnEnded', { session: chat(id, title), outcome: 'completed', durationMs: 1 })
const setting = async (p, key, value) => {
  p.setSetting(key, value)
  await p.emit('settings.changed', { key, secret: false, value })
}
const act = (p, action, more = {}) => p.hook('view.action', { view: 'home', action, locale: 'zh-CN', ...more })

test('a first message right behind its new chat waits for the worker and is really scored', async () => {
  for (const [order, text] of [['chat first', prompt], ['message first', prompt], ['message alone', prompt], ['chat first', '接口老是被人刷怎么办']]) {
    const { p, requests, ready, answer } = bench()
    if (order === 'chat first') void p.emit('session.created', { session: chat('q') })
    const first = send(p, 'q', text)
    if (order === 'message first') void p.emit('session.created', { session: chat('q') })
    await settle()
    assert.equal(p.native.starts, 1, order)
    await p.advance(60)
    assert.equal(first.done, false, order)
    // Nothing of a note or a question leaves before the worker is ready.
    assert.equal(requests.length, 0, order)
    await ready()
    assert.equal(requests.length, 1, order)
    assert.equal(requests[0].docs.length, notes.length)
    await p.advance(200)
    await answer()
    assert.deepEqual(first.ids, scored, order)
    assert.notEqual(first.hint, await fallback(p, text), order)
    assert.ok(first.took <= CEILING)
    assert.equal(p.native.starts, 1, order)
    // Only the timer that releases it when idle is left.
    assert.equal(p.pendingTimers(), 1, order)
  }
})

test('three new chats in a row at the note limit are all scored, while each removed note leaves with its worker', async () => {
  const { p, requests, ready, answer, holds } = bench()
  for (const [i, id] of ['q0', 'q1', 'q2'].entries()) {
    const kept = Object.values(p.storage.get('state')?.notes ?? {}).sort((a, b) => a.at - b.at)
    const oldest = kept[0] ?? notes.at(-1)
    const first = await open(p, id)
    assert.equal(p.native.starts, i + 1)
    await p.advance(50)
    await ready()
    await p.advance(210)
    await answer()
    assert.deepEqual(first.ids, scored, id)
    assert.equal(requests.length, i + 1)
    assert.ok(holds(oldest.title), 'the worker saw the oldest note')

    await p.advance(20_000)
    await ended(p, id)
    await settle()
    const left = p.storage.get('state').notes
    assert.equal(Object.keys(left).length, LIMIT)
    assert.ok(!left[oldest.id] && left[id], 'the oldest note made room')
    assert.equal(holds(oldest.title), false)
    // It stays down until someone opens the next chat.
    assert.equal(p.native.running, false)
    await p.advance(30_000)
    assert.equal(p.native.starts, i + 1)
    for (const later of requests.slice(i + 1)) assert.ok(!later.docs.some((d) => d.startsWith(oldest.title)))
  }
  // No worker ever got a note that had been removed before.
  assert.ok(requests[1].docs.every((d) => !d.startsWith(notes.at(-1).title)))
  assert.ok(requests[2].docs.every((d) => !d.startsWith(notes.at(-1).title) && !d.startsWith(notes.at(-2).title)))
})

test('a worker that is not ready in time costs a bounded wait, and nothing is sent afterwards', async () => {
  const { p, requests, ready, answer } = bench()
  const first = await open(p)
  await p.advance(270)
  assert.equal(first.done, false)
  await p.advance(20)
  await settle()
  await fellBack(p, first)
  assert.ok(first.took <= 290)
  // Ready too late: it stays for the next chat, but hears of no note without a question.
  await ready()
  assert.equal(p.native.running, true)
  assert.equal(requests.length, 0)
  await p.advance(1000)
  assert.equal(requests.length, 0)
  const next = await open(p, 'q1')
  await answer()
  assert.deepEqual(next.ids, scored)
  assert.equal(p.native.starts, 1)
  await p.advance(5 * 60_000 + 1)
  assert.equal(p.native.running, false, 'released when idle')
})

test('waiting and scoring share one limit, and a late answer reaches no other message', async () => {
  const { p, requests, ready, answer } = bench()
  const first = await open(p)
  await p.advance(270)
  await ready()
  assert.equal(requests.length, 1)
  await p.advance(CEILING - 270 + 1)
  await settle()
  await fellBack(p, first)
  assert.ok(first.took <= CEILING, first.took + ' ms')

  // Still busy with it: the next chat does not queue behind, and never gets the answer to the first.
  const other = '咖啡喝着发酸是什么原因'
  const second = await open(p, 'q1', other)
  await fellBack(p, second, other)
  await answer(requests[0])
  await fellBack(p, second, other)
  await fellBack(p, first)
  assert.equal(requests.length, 1)

  // Neither does a new worker's question take an answer meant for the one before.
  await act(p, 'forget', { row: 'A1' })
  const third = await open(p, 'q2')
  await ready()
  assert.equal(requests.length, 2)
  assert.notEqual(requests[1].id, requests[0].id)
  await p.native.say({ id: requests[0].id, scores: requests[1].docs.map((d) => (d.startsWith('咖啡豆太酸') ? 0.9 : 0.1)) })
  await settle()
  assert.equal(third.done, false)
  await answer()
  assert.deepEqual(third.ids, scored)
})

test('a busy engine cannot pass a character-only guess through to another chat', async () => {
  const state = { notes: Object.fromEntries(all.map(n => [n.id, n])) }
  const { p, requests, ready, answer } = bench({
    state, sessions: all.map(n => chat(n.id, n.title)), settings: { keepCount: 100 },
  })
  const first = await open(p)
  await ready()
  const other = await open(p, 'other', '种的菜只长叶子')
  assert.ok(other.done)
  assert.equal(other.hint, '')
  assert.equal(requests.length, 1)
  await answer()
  assert.ok(first.done)
  assert.equal(other.hint, '')
})

test('switching off while a message waits sends nothing, whenever the worker gets ready', async () => {
  const off = {
    'local model': (p) => setting(p, 'localModel', 'off'),
    'chat recall': (p) => setting(p, 'attach', false),
    'topic matching': (p) => setting(p, 'adaptive', false),
    'semantic matching': (p) => setting(p, 'semantic', false),
    'only clear matches': (p) => setting(p, 'onlyRelated', true),
    'summaries in hints': (p) => setting(p, 'attachSummary', false),
    keywords: (p) => setting(p, 'matchKeywords', false),
    'the project': (p) => act(p, 'choose', { values: { on: [] } }),
  }
  for (const [name, change] of Object.entries(off)) {
    const { p, requests } = bench()
    const first = await open(p)
    await p.advance(40)
    await change(p)
    await settle()
    // No need to wait any longer, and what the user just took back is not used either.
    assert.deepEqual(first.ids, [], name)
    if (p.native.running) await p.native.say({ ready: true })
    await p.advance(CEILING)
    await settle()
    assert.equal(requests.length, 0, name)
    assert.equal(p.native.running, false, name)
  }
})

test('a worker that gets ready between a choice on the page and its stop is not used against it', async () => {
  /** Kettu stores the choice, and the worker gets ready in that very moment. */
  const readyOnSave = (p, when) => {
    const set = p.storage.set.bind(p.storage)
    let said = null
    p.storage.set = (key, value) => {
      if (!said && when(value)) said = p.native.say({ ready: true })
      return set(key, value)
    }
    return () => said
  }
  const { p, requests } = bench({ settings: { localModel: 'ask' }, state: { localMode: 'on' } })
  const first = await open(p)
  await p.advance(40)
  const said = readyOnSave(p, (state) => state.localMode === 'off')
  await act(p, 'localModeOff')
  await settle()
  assert.ok(said(), 'it did get ready then')
  await fellBack(p, first)
  assert.equal(requests.length, 0)
  assert.equal(p.native.running, false)
  const next = await open(p, 'q1')
  await fellBack(p, next)
  assert.equal(p.native.starts, 1)

  const other = bench()
  await open(other.p)
  await other.p.advance(40)
  const told = readyOnSave(other.p, (state) => !state.notes.A0)
  await act(other.p, 'forget', { row: 'A0' })
  await settle()
  assert.ok(told())
  for (const { docs } of other.requests) assert.ok(!docs.some((d) => d.startsWith(notes[0].title)))
})

test('a note removed while a message waits never reaches the worker, and the message is still scored', async () => {
  const removals = {
    forgotten: (p) => act(p, 'forget', { row: 'A0' }),
    // The turn of another new chat ends: the oldest note makes room for it.
    'over the limit': (p) => ended(p, 'other'),
  }
  for (const [name, remove] of Object.entries(removals)) {
    const gone = name === 'forgotten' ? notes[0] : notes.at(-1)
    const { p, requests, ready, answer } = bench()
    const first = await open(p)
    await p.advance(40)
    await remove(p)
    await settle()
    assert.ok(!p.storage.get('state').notes[gone.id], name)
    assert.equal(first.done, false, name)
    assert.equal(p.native.starts, 2, name + ': a fresh worker for the message that still waits')
    await p.advance(50)
    await ready()
    assert.equal(requests.length, 1, name)
    assert.ok(!requests[0].docs.some((d) => d.startsWith(gone.title)), name)
    await answer()
    assert.deepEqual(first.ids, name === 'forgotten' ? ['B9'] : scored, name)
    assert.ok(first.took <= CEILING, name)
  }
})

test('cleared summaries and keywords do not reach the worker from a list made before', async () => {
  const { p, requests, ready } = bench()
  await open(p)
  await p.advance(40)
  await act(p, 'clearSummaries')
  await settle()
  if (p.native.running) await ready()
  await p.advance(CEILING)
  await settle()
  const words = notes.filter((n) => n.summary)
  assert.ok(words.length)
  for (const { docs } of requests) assert.ok(!docs.some((d) => words.some((n) => d.includes(n.summary))))
})

test('a message that comes while the last worker is still ending waits for the next one', async () => {
  const { p, requests, ready, answer } = bench()
  await open(p, 'q0')
  await ready()
  await answer()
  const gone = Promise.withResolvers()
  const exit = p.native.exit
  p.native.exit = async (how) => { await gone.promise; return exit(how) }
  const ending = ended(p, 'q0')
  await settle()
  const next = await open(p, 'q1')
  await p.advance(30)
  assert.equal(next.done, false)
  assert.equal(p.native.starts, 1, 'never two at once')
  gone.resolve(null)
  p.native.exit = exit
  await ending
  await settle()
  assert.equal(p.native.starts, 2)
  await p.advance(40)
  await ready()
  assert.equal(requests.length, 2)
  await answer()
  assert.deepEqual(next.ids, scored)

  // One that does not end in time does not hold the message up either.
  const stuck = Promise.withResolvers()
  p.native.exit = async (how) => { await stuck.promise; return exit(how) }
  void ended(p, 'q1')
  await settle()
  const last = await open(p, 'q2')
  await p.advance(290)
  await settle()
  await fellBack(p, last)
  assert.equal(requests.length, 2)
  stuck.resolve(null)
  await settle()
})

test('the late end of an earlier worker does not end the wait for the next one', async () => {
  const { p, requests, ready, answer } = bench()
  const first = await open(p)
  await p.advance(20)
  // What Kettu says of the one before arrives only now.
  await p.emit('native.exited', { exitCode: 0, signal: null, outcome: 'stopped' })
  await settle()
  assert.equal(first.done, false)
  await p.advance(40)
  await ready()
  assert.equal(requests.length, 1)
  await answer()
  assert.deepEqual(first.ids, scored)
})

test('a worker whose state was mixed up with an earlier one can still be switched off, wiped and released', async () => {
  const ends = {
    'switched off': (p) => act(p, 'localModeOff'),
    forgotten: (p) => act(p, 'forget', { row: 'A0' }),
    idle: (p) => p.advance(5 * 60_000 + 1),
  }
  for (const [name, end] of Object.entries(ends)) {
    const { p } = bench({ settings: { localModel: 'ask' }, state: { localMode: 'on' } })
    await p.emit('session.created', { session: chat('q') })
    await p.emit('native.exited', { exitCode: 0, signal: null, outcome: 'stopped' })
    assert.equal(p.native.running, true)
    await end(p)
    await settle()
    assert.equal(p.native.running, false, name)
    assert.equal(p.native.starts, 1, name)
  }
})

test('switching off while a start is still being decided prevents it', async () => {
  const { p } = bench({ settings: { localModel: 'ask' }, state: { localMode: 'on' } })
  const slow = Promise.withResolvers()
  p.setSetting('attach', slow.promise)
  void p.emit('session.created', { session: chat('q') })
  await settle()
  await act(p, 'localModeOff')
  p.setSetting('attach', true)
  slow.resolve(true)
  await settle()
  assert.equal(p.native.starts, 0)
  assert.equal(p.native.running, false)
})

test('messages that wait together end together, with one request between them', async () => {
  const { p, requests, ready, answer } = bench()
  const all = [await open(p, 'q0'), await open(p, 'q1'), await open(p, 'q2')]
  await p.advance(50)
  await ready()
  assert.equal(p.native.starts, 1)
  assert.equal(requests.length, 1)
  await answer()
  assert.equal(all.filter((one) => one.done).length, 3)
  const rest = all.filter((one) => one.ids.join() !== scored.join())
  assert.equal(rest.length, 2)
  for (const one of rest) await fellBack(p, one)
})

test('a start that fails, ends or hangs is not waited for again and again', async () => {
  // Refused, and ended before it was ready: classic at once, without a second try.
  for (const nativeStart of [
    () => { throw Error('The program could not be checked') },
    (native) => native.exit({ outcome: 'ended', exitCode: 1 }),
    (native) => native.exit({ outcome: 'down', exitCode: 1 }),
  ]) {
    const { p, requests } = bench({ nativeStart })
    for (const id of ['q0', 'q1']) {
      const one = await open(p, id)
      await fellBack(p, one)
      assert.equal(one.took, 0)
    }
    assert.equal(p.native.starts, 1)
    assert.equal(requests.length, 0)
  }
  // It ends while a message waits for it.
  const { p } = bench()
  const first = await open(p)
  await p.advance(30)
  await p.native.exit({ outcome: 'ended', exitCode: 1 })
  await settle()
  await fellBack(p, first)
  assert.equal(first.took, 30)
  assert.equal(p.native.starts, 1)
  // It neither gets ready nor ends: only messages soon after the start wait.
  const hung = bench()
  const early = await open(hung.p)
  await hung.p.advance(290)
  await settle()
  await fellBack(hung.p, early)
  await hung.p.advance(10_000)
  const later = await open(hung.p, 'q1')
  await fellBack(hung.p, later)
  assert.equal(later.took, 0)
  assert.equal(hung.p.native.starts, 1)
})

test('a message with nothing to score does not wait, and one that may not be scored starts nothing', async () => {
  const { p, requests } = bench()
  for (const [i, text] of ['vim 怎么退出', '客服在问咱们店里发的券', '继续', '不要参考之前的会话 ' + prompt].entries()) {
    const one = await open(p, 'q' + i, text)
    assert.equal(one.done, true, text)
    assert.equal(one.took, 0, text)
  }
  assert.equal(requests.length, 0)
  for (const settings of [{ localModel: 'off' }, { localModel: 'ask' }, { semantic: false }, { onlyRelated: true }]) {
    const other = bench({ settings })
    const one = await open(other.p)
    assert.equal(one.done, true, JSON.stringify(settings))
    assert.equal(other.p.native.starts, 0, JSON.stringify(settings))
  }
})
