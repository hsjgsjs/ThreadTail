// At the note limit every new chat pushes the oldest note out. A worker that can drop single texts then keeps
// running, but only as long as it confirms exactly what is left. Everything else still ends its process.
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { NOW, corpus } from '../dev/recall-data.mjs'

const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const HOUR = 3_600_000
const LIMIT = 30
const all = corpus('words')
const wanted = all.filter((n) => ['A0', 'B9'].includes(n.id))
const notes = [...wanted, ...all.filter((n) => !wanted.includes(n))].slice(0, LIMIT)
  .map((n, i) => ({ ...n, at: NOW - (i + 1) * HOUR }))
// A chat that asked the same is a literal match for the next one, so each asks something else. The stand-in
// for the model always means A0, which none of them finds by its words.
const prompts = ['服务隔几天就自己重启', '接口老是被人刷怎么办', '樱花季想出国玩怎么办手续', '阳台上的薄荷总是养不活', '想给爸妈挑一台好用的洗衣机',
  '周末去郊外露营要带哪些东西', '厨房下水道反味怎么处理', '旧沙发搬家时怎么拆开运走', '孩子写作业总是拖拖拉拉', '膝盖跑步以后有点疼怎么恢复']
const chat = (id, title = null, projectKey = 'shop') => ({ id, title, projectKey, origin: 'user', lastTurn: null })
const tick = () => new Promise((resolve) => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 12; i++) await tick() }

/** Stands in for the engine, protocol and cache included. `reply` can hold back, change or lose an answer. */
function bench({ settings = {}, state = {}, known = notes, reply = (r) => r, able = () => true } = {}) {
  let asked = 0
  const cache = new Set()
  const scoring = []
  const forgetting = []
  const listed = known.map((n) => chat(n.id, n.title, n.project))
  const send = async (message, native) => {
    let answer
    if ('forget' in message) {
      forgetting.push(message)
      answer = { id: message.id, forgot: message.forget.filter((t) => cache.delete(t)).length, cached: cache.size }
    } else {
      scoring.push({ ...message, fresh: message.docs.filter((d) => !cache.has(d)) })
      for (const d of message.docs) {
        cache.delete(d)
        cache.add(d)
        if (cache.size > 256) cache.delete([...cache][0])
      }
      answer = { id: message.id, scores: message.docs.map((d) => (d.startsWith('登录接口限流') ? 0.8 : 0.35)), ...(able() ? { cached: cache.size } : {}) }
    }
    const said = await reply(answer, message)
    if (said !== undefined) await native.say(said)
  }
  const p = loadPluginFromSource(source, {
    now: NOW,
    settings: { keepCount: LIMIT, keepDays: 30, localModel: 'on', ...settings },
    storage: { state: { projects: { shop: 'shop' }, filled: ['shop'], notes: Object.fromEntries(known.map((n) => [n.id, { ...n }])), ...state } },
    sessions: listed, sessionsList: (options) => listed.filter((s) => !options?.projectKey || s.projectKey === options.projectKey),
    nativeStart: (native) => { cache.clear(); return native.say({ ready: true }) },
    nativeSend: send,
  })
  return {
    p, scoring, forgetting,
    holds: (text) => p.native.running && [...cache].some((d) => d.includes(text)),
    held: () => (p.native.running ? [...cache] : []),
    notes: () => p.storage.get('state').notes,
    /** A new chat with its first message, as in Kettu. */
    async open(id, text = prompts[asked++ % prompts.length], projectKey = 'shop') {
      void p.emit('session.created', { session: chat(id, null, projectKey) })
      const one = { done: false }
      p.hook('session.beforeSend', { sessionId: id, session: chat(id, null, projectKey), text }).then((r) => {
        one.done = true
        one.ids = [...(r?.attach?.[0]?.text ?? '').matchAll(/id: (\w+)/g)].map((m) => m[1])
      })
      await settle()
      return one
    },
    /** Its turn ends, and it becomes a note itself. */
    async end(id, title = '新的话题 ' + id, projectKey = 'shop', ms = 1000) {
      if (!listed.some((s) => s.id === id)) listed.push(chat(id, title, projectKey))
      await p.advance(ms)
      await p.emit('session.turnEnded', { session: chat(id, title, projectKey), outcome: 'completed', durationMs: 1 })
      await settle()
    },
  }
}
const setting = async (p, key, value) => {
  p.setSetting(key, value)
  await p.emit('settings.changed', { key, secret: false, value })
  await settle()
}
const act = async (p, action, more = {}) => {
  await p.hook('view.action', { view: 'home', action, locale: 'zh-CN', ...more })
  await settle()
}

test('a full project keeps one worker over many new chats, and each only adds what is new', async () => {
  const b = bench()
  for (let i = 0; i < 8; i++) {
    const oldest = Object.values(b.p.storage.get('state')?.notes ?? {}).sort((x, y) => x.at - y.at)[0] ?? notes.at(-1)
    const one = await b.open('q' + i)
    assert.deepEqual(one.ids, ['A0'])
    // Only the first question brings all notes. No kept note is ever sent ahead of a question or again for it.
    assert.equal(b.scoring.length, i + 1)
    assert.equal(b.scoring[i].fresh.length, i ? 1 : LIMIT)
    assert.ok(b.holds(oldest.title))
    await b.end('q' + i)
    assert.ok(!b.notes()[oldest.id] && Object.keys(b.notes()).length === LIMIT)
    assert.equal(b.p.native.running, true)
    assert.equal(b.holds(oldest.title), false)
    assert.equal(b.forgetting.length, i + 1)
    assert.ok(b.forgetting[i].forget.every((t) => t.startsWith(oldest.title)))
  }
  assert.equal(b.p.native.starts, 1)
  assert.equal(b.p.pendingTimers(), 1)
})

test('a worker that does not say it can drop texts is never asked to, and is ended as before', async () => {
  const b = bench({ able: () => false })
  for (let i = 0; i < 3; i++) {
    assert.deepEqual((await b.open('q' + i)).ids, ['A0'])
    await b.end('q' + i)
    assert.equal(b.p.native.running, false)
  }
  assert.equal(b.p.native.starts, 3)
  assert.equal(b.forgetting.length, 0)
  // One that has not answered anything yet is not asked either.
  const early = bench({ reply: (r) => ('scores' in r ? undefined : r) })
  void early.open('q0')
  await settle()
  await early.end('other')
  assert.equal(early.forgetting.length, 0)
  assert.equal(early.p.native.running, false)
  // What one process said of itself does not hold for the next.
  let first = true
  const next = bench({ able: () => first, reply: (r) => (first ? r : undefined) })
  await next.open('q0')
  await act(next.p, 'forget', { row: 'A0' })
  first = false
  await next.open('q1')
  await next.end('q0')
  await next.end('q1')
  assert.equal(next.forgetting.length, 0)
  assert.equal(next.p.native.running, false)
})

test('more texts than the engine caches are not accounted for, so the process ends', async () => {
  const keys = ['shop', 'daily', 'lab']
  const known = keys.flatMap((project) => Array.from({ length: 90 }, (_, i) => ({
    ...notes[0], id: project + i, project, title: `${project} 第${i}件事情`, summary: '', words: '', at: NOW - (i + 1) * HOUR })))
  const projects = Object.fromEntries(keys.map((k) => [k, k]))
  const b = bench({ known, settings: { keepCount: 90 }, state: { projects, filled: keys } })
  for (const [i, key] of keys.entries()) await b.open('q' + i, undefined, key)
  assert.equal(b.held().length, 256)
  await b.end('q0')
  assert.equal(b.forgetting.length, 0)
  assert.equal(b.p.native.running, false)
})

test('dropping texts does not keep an idle worker alive', async () => {
  const b = bench()
  await b.open('q0')
  await b.p.advance(4 * 60_000)
  await b.end('q0')
  assert.equal(b.forgetting.length, 1)
  assert.equal(b.p.native.running, true)
  await b.p.advance(60_001)
  assert.equal(b.p.native.running, false)
})

test('every removal but the daily one still ends the process', async () => {
  const cases = {
    forgotten: (b) => act(b.p, 'forget', { row: 'A0' }),
    'all cleared': (b) => act(b.p, 'clear'),
    'summaries cleared': (b) => act(b.p, 'clearSummaries'),
    'project unticked': (b) => act(b.p, 'choose', { values: { on: [] } }),
    'marked as temporary': (b) => b.end('A0', '[临时] 不记了'),
    'moved to another project': (b) => b.end('A0', '登录接口限流', 'other'),
    'lower limit': async (b) => { await setting(b.p, 'keepCount', 20); await b.end('q0') },
    // By one only, so that a single note goes with the next chat, as it would every day.
    'limit lowered by one, seen by a new chat': async (b) => { await act(b.p, 'forget', { row: 'A1' }); await b.open('q1'); await setting(b.p, 'keepCount', 29); await b.end('q1') },
    'lower limit, not announced': async (b) => { b.p.setSetting('keepCount', 20); await b.end('q0') },
    'shorter time': async (b) => { await setting(b.p, 'keepDays', 1); await b.end('q0') },
    'over the limit without a new chat': async (b) => { b.p.setSetting('keepCount', LIMIT - 1); await b.end('A0', '登录接口限流') },
    'summaries off': (b) => setting(b.p, 'attachSummary', false),
    'keywords off': (b) => setting(b.p, 'matchKeywords', false),
    'no more summaries': (b) => setting(b.p, 'summarize', false),
    'recall off': (b) => setting(b.p, 'attach', false),
    'only clear matches': (b) => setting(b.p, 'onlyRelated', true),
    'local model off': (b) => setting(b.p, 'localModel', 'off'),
  }
  for (const [name, remove] of Object.entries(cases)) {
    const b = bench({ state: { projects: { shop: 'shop', other: 'other' }, filled: ['shop', 'other'] } })
    await b.open('q0')
    assert.equal(b.held().length, LIMIT, name)
    await remove(b)
    assert.equal(b.p.native.running, false, name)
    assert.equal(b.forgetting.length, 0, name)
  }
})

test('a note that expires together with the one over the limit ends the process', async () => {
  const known = notes.map((n, i) => (i === LIMIT - 1 ? { ...n, at: NOW - 30 * 24 * HOUR + 500 } : n))
  const b = bench({ known })
  await b.open('q0')
  await b.end('q0')
  assert.equal(b.p.native.running, false)
  assert.equal(b.forgetting.length, 0)
  assert.ok(!b.notes()[notes.at(-1).id])
  // Also where another one goes over the limit in the same moment.
  const c = bench({ known })
  await c.open('q0')
  await c.p.advance(1000)
  await Promise.all(['q0', 'q1'].map((id) =>
    c.p.emit('session.turnEnded', { session: chat(id, '同时结束 ' + id), outcome: 'completed', durationMs: 1 })))
  await settle()
  assert.equal(Object.keys(c.notes()).length, LIMIT)
  assert.equal(c.p.native.running, false)
  assert.equal(c.forgetting.length, 0)
})

test('any doubt about the confirmation ends the process', async () => {
  const wrong = {
    'too few dropped': (r) => ({ ...r, forgot: r.forgot - 1 }),
    'too many dropped': (r) => ({ ...r, forgot: r.forgot + 1 }),
    'more left than known': (r) => ({ ...r, cached: r.cached + 1 }),
    'fewer left than known': (r) => ({ ...r, cached: r.cached - 1 }),
    'no count of what is left': ({ cached, ...r }) => r,
    'numbers as text': (r) => ({ ...r, forgot: String(r.forgot) }),
    'scores instead': (r) => ({ id: r.id, scores: [0.5], cached: r.cached }),
    refused: () => null,
  }
  for (const [name, change] of Object.entries(wrong)) {
    const b = bench({ reply: (r, m) => ('forget' in m ? change(r) : r) })
    await b.open('q0')
    await b.end('q0')
    assert.equal(b.forgetting.length, 1, name)
    assert.equal(b.p.native.running, false, name)
    assert.doesNotMatch(JSON.stringify((await b.p.hook('view.data', { view: 'home', params: {}, locale: 'zh-CN' })).blocks), /local-mode-failed/, name)
    // The next chat starts afresh and is scored.
    assert.deepEqual((await b.open('q1')).ids, ['A0'], name)
    assert.equal(b.p.native.starts, 2, name)
  }
  // An answer to something else is none, and neither is silence.
  for (const change of [(r) => ({ ...r, id: r.id + 1000 }), () => undefined]) {
    const b = bench({ reply: (r, m) => ('forget' in m ? change(r) : r) })
    await b.open('q0')
    await b.end('q0')
    assert.equal(b.p.native.running, true)
    await b.p.advance(999)
    assert.equal(b.p.native.running, true)
    await b.p.advance(2)
    await settle()
    assert.equal(b.p.native.running, false)
  }
  // A request that does not get through.
  const b = bench({ reply: (r, m) => { if ('forget' in m) throw Error('The program has not read what it was sent'); return r } })
  await b.open('q0')
  await b.end('q0')
  assert.equal(b.p.native.running, false)
})

test('a note that comes back after it was dropped is scored again, and dropped again', async () => {
  const last = notes.at(-1)
  const b = bench()
  await b.open('q0')
  await b.end('q0')
  assert.equal(b.holds(last.title), false)
  // The user goes on in that old chat: it is the newest note now, and another one has to go.
  await b.end(last.id, last.title)
  assert.ok(b.notes()[last.id])
  assert.equal(b.p.native.running, true)
  await b.open('q1')
  assert.ok(b.holds(last.title))
  assert.equal(b.scoring.at(-1).fresh.length, 2)
  // Pushed out once more by many new chats, it leaves the same worker again.
  for (let i = 2; b.notes()[last.id] && i < 60; i++) await b.end('n' + i)
  assert.ok(!b.notes()[last.id])
  assert.equal(b.holds(last.title), false)
  assert.equal(b.p.native.starts, 1)
})

test('texts a kept note no longer says go with the next dropped one', async () => {
  const b = bench()
  await b.open('q0')
  await b.p.emit('session.renamed', { session: chat('A0', '改过的名字') })
  await settle()
  await b.end('q0')
  assert.equal(b.p.native.running, true)
  assert.equal(b.holds('登录接口限流'), false)
  assert.equal(b.forgetting[0].forget.length, 2)
  // The same for what was noted of a chat before its next turn.
  await b.open('q1')
  const before = notes.find((n) => n.id === 'B9')
  assert.ok(b.holds(before.summary))
  await b.end('B9', before.title)
  await b.end('q1')
  assert.equal(b.holds(before.summary), false)
  assert.equal(b.p.native.starts, 1)
})

test('two notes that read the same are kept apart', async () => {
  const twin = { ...notes.at(-1), id: 'twin', at: NOW - 2 * HOUR - 1 }
  const known = [...notes.slice(0, LIMIT - 2), twin, notes.at(-1)]
  const b = bench({ known })
  await b.open('q0')
  assert.equal(b.held().length, LIMIT - 1)
  await b.end('q0')
  // One of them is gone. Whether its text stays for the other or is computed anew, the count has to agree.
  assert.equal(b.p.native.running, true)
  assert.deepEqual((await b.open('q1')).ids, ['A0'])
  assert.equal(b.p.native.starts, 1)
})

test('dropping while a message is being scored keeps their order and mixes up no answers', async () => {
  const waiting = []
  let slow = false
  // Titles alone, so that a note reads the same when its chat goes on later.
  const known = notes.map((n) => (n.id === 'A0' ? n : { ...n, summary: '', words: '' }))
  const b = bench({ known, reply: (r) => {
    if (!slow) return r
    waiting.push(r)
  } })
  await b.open('q0')
  await b.end('q0')
  slow = true
  const second = notes.at(-2)
  const one = await b.open('q1')
  assert.equal(one.done, false)
  // Another new chat ends its turn meanwhile. The note that has to go is part of what is being scored.
  await b.end('other', '同时进行的话题', 'shop', 10)
  assert.ok(!b.notes()[second.id])
  assert.equal(b.forgetting.length, 2)
  assert.equal(waiting.length, 2)
  // Confirmed before the scores arrive, or after: each answer only counts for its own request.
  await b.p.native.say(waiting[1])
  await settle()
  assert.equal(one.done, false)
  await b.p.native.say(waiting[0])
  await settle()
  assert.deepEqual(one.ids, ['A0'])
  assert.equal(b.holds(second.title), false)
  slow = false
  await b.p.advance(1500)
  assert.equal(b.p.native.running, true, 'both were confirmed')
  await b.open('q2')
  assert.ok(!b.scoring.at(-1).docs.some((d) => d.startsWith(second.title)))
  // Once its chat goes on, it is new to the worker, and gets the time that a new text needs.
  await b.end(second.id, second.title)
  slow = true
  const back = await b.open('q3')
  assert.deepEqual(b.scoring.at(-1).fresh, [second.title])
  await b.p.advance(200)
  assert.equal(back.done, false)
  await b.p.advance(121)
  await settle()
  assert.equal(back.done, true)
  assert.equal(b.p.native.starts, 1)
})

test('removing or switching off before the confirmation ends the process at once, and a late one changes nothing', async () => {
  for (const [name, remove] of Object.entries({
    forgotten: (b) => act(b.p, 'forget', { row: 'A0' }),
    cleared: (b) => act(b.p, 'clear'),
    'switched off': (b) => setting(b.p, 'localModel', 'off'),
  })) {
    const late = []
    const b = bench({ reply: (r, m) => { if ('forget' in m) late.push(r); else return r } })
    await b.open('q0')
    await b.end('q0')
    assert.equal(b.p.native.running, true, name)
    await remove(b)
    assert.equal(b.p.native.running, false, name)
    if (name !== 'forgotten') continue
    // The next worker is neither confirmed nor ended by what was meant for the last one.
    assert.ok(!(await b.open('q1')).ids.includes('A0'), name)
    await b.p.native.say(null)
    await b.p.native.say(late[0])
    await b.p.advance(1500)
    await settle()
    assert.equal(b.p.native.running, true, name)
    assert.equal(b.p.native.starts, 2)
  }
})

test('several chats that end together, or a worker that ends by itself, leave nothing behind', async () => {
  const b = bench()
  await b.open('q0')
  await b.p.advance(1000)
  await Promise.all(['q0', 'q1', 'q2'].map((id) =>
    b.p.emit('session.turnEnded', { session: chat(id, '同时结束 ' + id), outcome: 'completed', durationMs: 1 })))
  await settle()
  assert.equal(Object.keys(b.notes()).length, LIMIT)
  for (const n of notes.slice(-3)) assert.equal(b.holds(n.title), false, n.title)
  const c = bench({ reply: (r, m) => ('forget' in m ? undefined : r) })
  await c.open('q0')
  await c.end('q0')
  await c.p.native.exit({ outcome: 'ended', exitCode: 1 })
  await settle()
  assert.equal(c.p.pendingTimers(), 0)
  await c.p.advance(1500)
  assert.equal(c.p.native.starts, 1)
})
