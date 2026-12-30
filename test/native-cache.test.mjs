// No model files required. Make the new protocol tellable both from classic
// ranking and from a worker that recomputes all notes after every restart.
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { NOW, corpus } from '../dev/recall-data.mjs'

const plugin = localPlugin({ platform: 'linux', arch: 'arm64' })
const welcome = { ready: true, embed: true, dim: 512, fmt: 'q16', modelRevision: 'model1' }
const notes = corpus('words').slice(0, 6).map((n, i) => ({ ...n, at: NOW - (i + 1) * 3600000 }))
const prompt = '接口老是被人刷怎么办'
const chat = (id, title = null) => ({ id, origin: 'user', projectKey: 'shop', title, lastTurn: null })
const unit = index => {
  const data = Buffer.alloc(1024)
  data.writeInt16LE(32767, index * 2)
  return data.toString('base64')
}
const yes = unit(1), no = unit(511)
const response = ({ id, embed }) => ({ id, vecs: embed.map(t => t === prompt || t.startsWith(notes[0].title) ? yes : no) })
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)) }

function setup({ disk, settings, handshake = welcome, ...options } = {}) {
  const sessions = notes.map(n => chat(n.id, n.title))
  const p = loadPluginFromSource(plugin, {
    now: NOW, sessions, sessionsList: () => sessions,
    settings: { localModel: 'on', keepDays: 30, ...settings },
    storage: disk ?? { state: { projects: { shop: 'shop' }, filled: ['shop'], notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
    nativeStart: n => n.say(handshake),
    nativeSend: (msg, n) => n.say(response(msg)),
    ...options,
  })
  let serial = 0
  return {
    p, sessions, sent: p.native.sent, disk: () => Object.fromEntries(p.storage),
    async ask(text = prompt, id = 'q' + ++serial) {
      const result = await p.hook('session.beforeSend', { session: chat(id), sessionId: id, text })
      return result?.attach?.[0]?.text ?? ''
    },
    async change(key, value) {
      p.setSetting(key, value)
      await p.emit('settings.changed', { key, value })
    },
    async rename(id, title) {
      const session = sessions.find(s => s.id === id)
      session.title = title
      await p.emit('session.renamed', { session })
    },
    act: (action, extra) => p.hook('view.action', { view: 'home', locale: 'zh-CN', action, ...extra }),
    async wake() { await p.emit('background.wake', {}); await settle() },
    async save() { await p.advance(110); await settle() },
  }
}

test('cold worker and new QuickJS reuse only authorized notes, recomputing just a changed document', async () => {
  const a = setup()
  const hint = await a.ask()
  assert.match(hint, /id: A0/)
  assert.equal(a.sent[0].embed.length, notes.length + 1)
  await a.save()
  const stored = a.disk().vectors
  assert.equal(stored.items.A0.d, yes)
  assert.equal(stored.items.A1.d, no)
  assert.equal(stored.items.A0.f, 7)
  assert.equal(Object.keys(stored.items).length, notes.length)
  assert.ok(!JSON.stringify(stored).includes(prompt))
  await a.p.advance(300001)
  assert.equal(a.p.native.running, false)
  assert.equal(await a.ask(), hint)
  assert.equal(a.p.native.starts, 2)
  assert.deepEqual(a.sent[1].embed, [prompt])
  const b = setup({ disk: a.disk() })
  assert.equal(await b.ask(prompt, 'fresh'), hint)
  assert.deepEqual(b.sent[0].embed, [prompt])
  await b.rename('A1', '新标题')
  await b.ask(prompt, 'again')
  assert.equal(b.sent[1].embed.length, 2)
  assert.match(b.sent[1].embed[1], /^新标题 /)
})

test('reject incompatible metadata, invalid Base64, zero vectors, and foreign entries', async () => {
  const original = setup()
  await original.ask()
  await original.save()
  for (const [name, edit, count] of [
    ['model', v => { v.modelRevision = 'old' }, notes.length],
    ['pipeline', v => { v.preprocessVersion++ }, notes.length],
    ['format', v => { v.fmt = 'other' }, notes.length],
    ['foreign', v => { v.items.A0.project = 'other' }, 1],
    ['mask', v => { v.items.A0.f = 1 }, 1],
    ['alphabet', v => { v.items.A0.d = '?' + yes.slice(1) }, 1],
    ['padding', v => { v.items.A0.d = yes.slice(0, -3) + 'B==' }, 1],
    ['zero', v => { v.items.A0.d = Buffer.alloc(1024).toString('base64') }, 1],
  ]) {
    const disk = structuredClone(original.disk())
    edit(disk.vectors)
    const a = setup({ disk })
    await a.ask(prompt, 'new')
    assert.equal(a.sent[0].embed.length, 1 + count, name)
    await a.save()
    assert.deepEqual(a.disk().vectors, original.disk().vectors)
  }
})

test('every sensitive action clears storage, including on a fresh VM before L2 loads', async () => {
  for (const [name, remove, someRemain] of [
    ['forget', a => a.act('forget', { row: 'A0' }), true],
    ['clear', a => a.act('clear')],
    ['summary', a => a.act('clearSummaries')],
    ['project', a => a.act('choose', { values: { on: [] } })],
    ['temporary', a => a.rename('A0', '[临时] 例子'), true],
    ['off', a => a.change('localModel', 'off')],
    ...['summarize', 'matchKeywords', 'attachSummary'].map(key => [key, a => a.change(key, false)]),
  ]) {
    const a = setup()
    await a.ask()
    await a.save()
    assert.ok(a.disk().vectors.items.A0)
    const cold = setup({ disk: a.disk() })
    for (const b of [a, cold]) {
      await remove(b)
      assert.ok(!b.disk().vectors?.items.A0, name)
      if (!someRemain) assert.equal(b.disk().vectors, undefined, name)
      if (someRemain && b === a) assert.ok(b.disk().vectors.items.A1, name)
      await b.save()
      assert.ok(!b.disk().vectors?.items.A0, name)
    }
  }
})

test('temporary terms never enter storage, and the current title and field settings win', async () => {
  const a = setup()
  await a.ask('上架预检的材料还有哪些遗漏', 'new')
  const session = chat('new', '随手一聊')
  a.sessions.push(session)
  await a.p.emit('session.turnEnded', { session })
  await a.ask()
  assert.ok(a.sent.at(-1).embed.some(t => t.startsWith('随手一聊 ')))
  await a.save()
  assert.ok(!a.disk().vectors.items.new)
  await a.change('matchKeywords', false)
  await a.ask()
  await a.save()
  assert.equal(a.disk().vectors.items.A0.f, 3)
  assert.ok(!a.sent.at(-1).embed.some(t => t.includes(notes[0].words)))
  await a.change('attachSummary', false)
  await a.ask()
  await a.save()
  assert.equal(a.disk().vectors.items.A0.f, 1)
  assert.ok(a.sent.at(-1).embed.includes(notes[0].title))
})

test('wake fills in chunks and uses 30 seconds, then two minutes, without extending on a cache hit', async () => {
  const a = setup()
  await a.wake()
  assert.deepEqual(a.sent.map(r => r.embed.length), [2, 2, 2])
  assert.equal(Object.keys(a.disk().vectors.items).length, 6)
  await a.p.advance(29999)
  assert.ok(a.p.native.running)
  await a.wake()
  await a.p.advance(2)
  assert.equal(a.p.native.running, false)
  await a.wake()
  assert.equal(a.p.native.starts, 1)
  await a.rename('A1', '一次改名')
  await a.wake()
  assert.equal(a.p.native.starts, 2)
  assert.equal(a.sent.at(-1).embed.length, 1)
  await a.p.advance(119999)
  assert.ok(a.p.native.running)
  await a.p.advance(2)
  assert.equal(a.p.native.running, false)
  await a.rename('A1', '再次改名')
  await a.wake()
  await a.p.advance(30001)
  assert.equal(a.p.native.running, false)
  assert.equal(a.p.questions.length, 0)
})

test('a query waits for one in-flight background chunk, goes first and retains five minutes', async () => {
  let release
  const a = setup({ nativeSend(msg, n) {
    if (!release) { release = () => n.say(response(msg)); return }
    return n.say(response(msg))
  } })
  await a.wake()
  assert.equal(a.sent.length, 1)
  const asking = a.ask()
  await settle()
  assert.equal(a.sent.length, 1)
  await release()
  assert.match(await asking, /id: A0/)
  await settle()
  assert.equal(a.sent[1].embed[0], prompt)
  assert.equal(a.sent[1].embed.length, 5)
  assert.equal(a.sent.length, 2)
  await a.p.advance(299999)
  assert.ok(a.p.native.running)
  await a.p.advance(2)
  assert.equal(a.p.native.running, false)
})

test('late vectors after detach warm only live documents, invalid replies commit nothing', async () => {
  for (const action of ['valid', 'broken', 'renamed', 'off']) {
    let reply
    const a = setup({ nativeSend(msg) { reply = response(msg) } })
    const hook = a.ask()
    await settle()
    await a.p.advance(321)
    await hook
    if (action === 'broken') reply.vecs[2] = 'wrong'
    if (action === 'renamed') await a.rename('A1', '改名')
    if (action === 'off') await a.change('localModel', 'off')
    await a.p.emit('native.message', { message: reply })
    await a.save()
    assert.equal(!!a.disk().vectors, action === 'valid', action)
  }
})

test('old reads and delayed writes cannot restore a removed cache', async () => {
  const code = readFileSync(new URL('../native/vector-cache.js', import.meta.url), 'utf8')
  const state = { notes: { n: { id: 'n', project: 'shop', title: '字' } } }
  for (const paused of ['get', 'set']) {
    const gate = Promise.withResolvers(), entered = Promise.withResolvers()
    let disk
    const context = vm.createContext({ console, setTimeout, clearTimeout, KEEP_TOTAL: 300, current: () => true, kettu: {
      async call(name, key, value) {
        const prior = disk
        if (name === 'storage.' + paused) { entered.resolve(); await gate.promise }
        if (name === 'storage.set') disk = value
        if (name === 'storage.delete') disk = null
        return prior
      },
    } })
    const { cache, row } = vm.runInContext(code + '\n;({cache:createVectorCache(n=>n.title),row:{project:"shop",f:1,h:vectorHash("字"),data:decodeQ16("' + yes + '")}})', context)
    cache.bind('v1')
    cache.put('n', row)
    if (paused === 'get') await cache.flush()
    const target = paused === 'get' ? vm.runInContext('createVectorCache(n=>n.title)', context) : cache
    const work = paused === 'get' ? target.prime(state, 7) : target.flush()
    await entered.promise
    const cleaned = target.invalidate(() => true)
    gate.resolve()
    await Promise.all([cleaned, work])
    assert.equal(disk, null)
    assert.equal(target.get('n', 'shop', row.h, 1), null)
  }
})

test('after idle exit two new summaries share a single background restart and one IPC', async () => {
  const summary = '已经处理了登录流程的重试限制'
  const turn = { number: 2, agent: 'codex', user: '登录接口需要增加安全检查，限制恶意重试次数。'.repeat(2), assistant: summary }
  const turns = [{ ...turn, number: 1 }, turn]
  const a = setup({ turns: { A0: turns, A1: turns }, modelsAsk: () => summary + '\nKeywords: 重试次数' })
  await a.ask()
  await a.p.advance(300001)
  assert.ok(!a.p.native.running)
  for (const session of a.sessions.slice(0, 2)) {
    await a.p.emit('session.turnEnded', { session, outcome: 'completed', durationMs: 1 })
  }
  await a.p.advance(16 * 60000)
  await a.wake()
  assert.equal(a.p.questions.length, 2)
  assert.equal(a.p.native.starts, 2)
  assert.equal(a.sent.length, 2)
  assert.equal(a.sent[1].embed.length, 2)
  assert.ok(a.sent[1].embed.every(text => text.includes(summary)))
  assert.equal(Object.keys(a.disk().vectors.items).length, 6)
  await a.p.advance(30001)
  assert.ok(!a.p.native.running)
})

test('prune, migration, confirmed removal and late replies cannot retain the previous vector', async () => {
  for (const kind of ['prune', 'moved', 'deleted']) {
    const directory = notes.map(n => chat(n.id, n.title))
    if (kind === 'deleted') directory.pop()
    if (kind === 'moved') directory.at(-1).projectKey = 'elsewhere'
    const a = setup({ sessions: directory })
    await a.ask()
    await a.save()
    assert.ok(a.disk().vectors.items[notes.at(-1).id])
    if (kind === 'prune') {
      await a.change('keepCount', 5)
      await a.p.emit('session.turnEnded', { session: chat('incoming', '新会话') })
    } else {
      if (kind === 'moved') a.sessions.at(-1).projectKey = 'elsewhere'
      else a.sessions.pop()
      await a.wake()
    }
    assert.ok(!a.disk().vectors?.items[notes.at(-1).id], kind)
  }
})

test('an unsuccessful sensitive delete is visible, and the next wake retries while disabled', async () => {
  const a = setup({ settings: { localModel: 'ask' } })
  await a.act('localModeOn')
  await settle()
  assert.ok(a.disk().vectors)
  const remove = a.p.storage.delete.bind(a.p.storage)
  a.p.storage.delete = () => { throw Error('unavailable') }
  const result = await a.act('localModeOff')
  assert.match(result.error, /清理未完成/)
  assert.equal(a.p.native.running, false)
  a.p.storage.delete = remove
  await a.wake()
  assert.ok(!a.disk().vectors)
  assert.equal(a.p.native.running, false)
})

test('a restart between saving the off choice and deleting vectors resumes cleanup without starting the engine', async () => {
  const a = setup()
  await a.ask()
  await a.save()
  const disk = a.disk()
  assert.ok(disk.vectors)
  disk.state.localMode = 'off'
  const b = setup({ disk, settings: { localModel: 'ask' } })
  await b.wake()
  assert.equal(b.disk().vectors, undefined)
  assert.equal(b.p.native.starts, 0)
})

test('unavailable vector storage leaves in-memory reuse and ordinary note saves intact', async () => {
  const a = setup()
  const store = a.p.storage, set = store.set.bind(store), get = store.get.bind(store)
  set('vectors', {})
  store.get = key => {
    if (key === 'vectors') throw Error('read failed')
    return get(key)
  }
  store.set = (key, value) => {
    if (key === 'vectors') throw Error('full')
    return set(key, value)
  }
  assert.match(await a.ask(), /id: A0/)
  await a.save()
  assert.match(await a.ask(), /id: A0/)
  assert.deepEqual(a.sent[1].embed, [prompt])
  await a.rename('A1', '更新后标题')
  assert.equal(get('state').notes.A1.title, '更新后标题')
  store.set = set
  store.get = get
  await a.ask()
  await a.save()
  assert.equal(Object.keys(get('vectors').items).length, notes.length)
})

test('a legacy worker or incomplete handshake never receives embed or background requests', async () => {
  for (const handshake of [{ ready: true }, { ...welcome, dim: 384 }, { ...welcome, modelRevision: '' }]) {
    const a = setup({ handshake, nativeSend: ({ id, docs }, n) => n.say({ id, scores: docs.map(() => 0.5) }) })
    await a.ask()
    await a.wake()
    assert.ok(a.sent[0].docs)
    assert.equal(a.sent.length, 1)
    assert.equal(a.disk().vectors, undefined)
  }
})
