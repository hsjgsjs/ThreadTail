// Synthetic contrasts. An opted-in follow-up can explain a title match, never
// introduce a topic solely on the strength of an embedding.
import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'

const plugin = localPlugin({ platform: 'linux', arch: 'arm64' })
const now = Date.UTC(2026, 11, 27, 16)
const note = (id, title, summary) => ({
  project: 'shop', id, title, summary, words: 'HIDDEN_ALIAS', turn: 1, at: now - 3600000, tries: 0, dirty: false,
})
const order = note('order', '订单导出校验', '修复订单导出漏行，待复测。')
const stock = note('stock', '库存同步延迟', '库存同步增加重试，已上线。')
const other = note('other', '节日营销', '订单导出和库存同步的旧实验。')
const query = '之前订单导出漏行和库存同步延迟分别解决了吗'
const ids = h => [...h.matchAll(/id: (\w+)/g)].map(m => m[1])
function setup({ settings, notes = [order, stock, other], links = [], reply, score = 0.78 } = {}) {
  const p = loadPluginFromSource(plugin, {
    now, settings: { localModel: 'on', followUpDetails: true, ...settings },
    storage: { state: { projects: { shop: 'shop' }, links, notes: Object.fromEntries(notes.map(n => [n.id, { ...n }])) } },
    sessions: notes.map(n => ({ id: n.id, projectKey: 'shop', title: n.title, origin: 'user', state: 'ready' })),
    sessionsRead: () => assert.fail('no history access'), modelsAsk: () => assert.fail('no model request'),
    nativeStart: native => native.say({ ready: true }),
    nativeSend: async (msg, native) => {
      if (reply) return reply(p, msg, native)
      native.say({ id: msg.id, scores: msg.docs.map(() => score) })
    },
  })
  const session = { id: 'q', projectKey: 'shop', origin: 'user', title: null, state: 'ready', lastTurn: { endedAt: now - 10000 } }
  return { p, ask: async (text = query) =>
    (await p.hook('session.beforeSend', { sessionId: session.id, session, text }))?.attach?.[0]?.text ?? '' }
}

test('detailed follow-ups are opt-in and respect the existing disclosure controls', async () => {
  const setting = plugin.manifest.extensions['sh.kettu'].settings.find(s => s.key === 'followUpDetails')
  assert.equal(setting.default, false)
  for (const settings of [{ followUpDetails: false }, { localModel: 'off' }, { summarize: false }, { attachSummary: false },
    { semantic: false }, { onlyRelated: true }, { followUp: false }, { attach: false }]) {
    const { p, ask } = setup({ settings })
    const hint = await ask()
    if (settings.followUp === false || settings.attach === false) assert.equal(hint, '')
    else assert.equal(ids(hint).length, 1)
    assert.doesNotMatch(hint, /待复测|已上线|旧实验/)
    assert.equal(p.native.sent.length, 0)
  }
})

test('two distinct tasks can get two summaries once, bounded by the hint limit', async () => {
  const { p, ask } = setup()
  const hint = await ask()
  assert.deepEqual(ids(hint).sort(), ['order', 'stock'])
  assert.ok(hint.includes(order.summary) && hint.includes(stock.summary))
  assert.doesNotMatch(hint + JSON.stringify(p.native.sent), /HIDDEN_ALIAS|旧实验/)
  assert.equal(await ask(), '')
  assert.equal(p.native.sent.length, 1)
  const limited = await setup({ settings: { maxAttach: 1 } }).ask()
  assert.equal(ids(limited).length, 1)
  assert.equal([order, stock].filter(n => limited.includes(n.summary)).length, 1)
  const seen = await setup({ links: [['q', ids(hint)[1]]] }).ask()
  assert.deepEqual(ids(seen), [ids(hint)[0]])
})

test('weak scores, dirty notes and missing replies keep follow-ups title-only', async () => {
  const q = '订单导出校验又漏行了'
  for (const options of [{ score: 0.31 }, { notes: [{ ...order, dirty: true }] }, { reply() {} }]) {
    const { p, ask } = setup(options)
    const answer = ask(q)
    await new Promise(resolve => setImmediate(resolve))
    await p.advance(410)
    const hint = await answer
    assert.deepEqual(ids(hint), ['order'])
    assert.ok(!hint.includes(order.summary))
    assert.equal(p.native.sent.length, options.notes ? 0 : 1)
  }
})

test('switching off details while scoring invalidates the pending attachment', async () => {
  const { p, ask } = setup({ async reply(p, msg, native) {
    p.setSetting('followUpDetails', false)
    await p.emit('settings.changed', { key: 'followUpDetails', value: false, secret: false })
    native.say({ id: msg.id, scores: msg.docs.map(() => 0.9) })
  } })
  assert.equal(await ask(), '')
  assert.equal(p.native.sent.length, 1)
})

test('an extra high scoring note must have a separate anchor and must still be current', async () => {
  const copy = note('copy', '订单导出排查', '订单导出仍有漏行。')
  const { ask } = setup({ notes: [order, copy] })
  const single = await ask('之前订单导出漏行和导出校验分别解决了吗')
  assert.equal(ids(single).length, 1)
  const withDirty = setup({ notes: [order, { ...stock, dirty: true }] })
  const hint = await withDirty.ask()
  assert.ok(!hint.includes(stock.summary))
  assert.ok(ids(hint).length <= 1)
  assert.doesNotMatch(JSON.stringify(withDirty.p.native.sent), /已上线/)
})

test('no model score can introduce details after a refusal or with no eligible title', async () => {
  for (const text of ['[临时] ' + query, '不要参考之前的会话，' + query, '继续', '周末的天气预报怎么样？']) {
    const { p, ask } = setup()
    assert.equal(await ask(text), '')
    assert.equal(p.native.sent.length, 0)
  }
})

test('a new turn in a source during scoring invalidates its details', async () => {
  const { ask, p } = setup({ async reply(p, msg, native) {
    await p.emit('session.turnEnded', { session: {
      id: 'order', title: order.title, origin: 'user', projectKey: 'shop', lastTurn: { endedAt: now },
    }, outcome: 'completed', durationMs: 1000 })
    native.say({ id: msg.id, scores: msg.docs.map(() => 0.95) })
  } })
  assert.ok(!(await ask()).includes(order.summary))
  assert.equal(p.native.sent.length, 1)
})

test('an opt-in trade-off question with just one corroborated phrase gets at most a title', async () => {
  const device = note('device', '库房分拣机试点', '分拣机换用了新传送带，试点中。')
  const text = '分拣机能怎么优化？代价大吗？'
  const { ask, p } = setup({ notes: [device, order, stock] })
  const hint = await ask(text)
  assert.deepEqual(ids(hint), ['device'])
  assert.doesNotMatch(hint, /传送带|摘要提及/)
  assert.equal(p.native.sent.length, 1)
  assert.equal(await ask(text), '')
  for (const options of [
    { settings: { followUpDetails: false } }, { settings: { localModel: 'off' } },
    { settings: { attachSummary: false } }, { settings: { onlyRelated: true } },
    { score: 0.3 }, { notes: [{ ...device, dirty: true }] },
    { notes: [device, note('competing', '另一台分拣机', '分拣机又停了。')] },
  ]) {
    assert.equal(await setup({ notes: [device, order, stock], ...options }).ask(text), '')
  }
  const { ask: otherTask } = setup({ notes: [device, order, stock] })
  assert.equal(await otherTask('分拣机外壳怎么选颜色？'), '')
})
