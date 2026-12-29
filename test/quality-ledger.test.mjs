// Engines that keep their word and others that do not, as small scripts. The real one is checked the same way
// by dev/check-engine.mjs --cold.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Ledger, audit, truthful } from '../dev/eval/ledger.mjs'

const docs = ['甲', '乙', '丙']
const ask = (id, texts) => JSON.stringify({ id, q: '题', docs: texts })
const forget = (id, texts) => JSON.stringify({ id, forget: texts })
const scores = (id, n, cached) => ({ id, scores: Array(n).fill(0.5), ...(cached === undefined ? {} : { cached }) })

test('a text counts as gone only after the exact confirmation of its removal', () => {
  const open = () => {
    const ledger = new Ledger()
    const first = ledger.ask(ask(1, docs))
    assert.deepEqual(first.fresh, docs)
    assert.equal(first.answer(scores(1, 3, 3)), true)
    return ledger
  }
  for (const reply of [null, {}, { id: 2 }, { id: 2, ok: true }, { id: 9, forgot: 1, cached: 2 }, { id: 2, forgot: 0, cached: 3 }, { id: 2, forgot: 1, cached: 3 }]) {
    const ledger = open()
    assert.equal(ledger.ask(forget(2, ['甲'])).answer(reply), false)
    assert.ok(ledger.held.has('甲') && !ledger.dropped.size, JSON.stringify(reply))
  }
  const ledger = open()
  const removal = ledger.ask(forget(2, ['甲']))
  // Not before the answer.
  assert.ok(ledger.held.has('甲'))
  assert.equal(removal.answer({ id: 2, forgot: 1, cached: 2 }), true)
  assert.deepEqual([[...ledger.held], [...ledger.dropped]], [['乙', '丙'], ['甲']])
  // Others stay encoded. The one that comes back does not, and is held again.
  assert.deepEqual(ledger.ask(ask(3, docs)).fresh, ['甲'])
  assert.ok(ledger.held.has('甲') && !ledger.dropped.size)
  // Sent again before the confirmation came: the engine does hold it.
  const late = ledger.ask(forget(4, ['乙']))
  ledger.ask(ask(5, ['乙']))
  assert.equal(late.answer({ id: 4, forgot: 1, cached: 2 }), true)
  assert.ok(ledger.held.has('乙') && !ledger.dropped.has('乙'))
  assert.deepEqual(ledger.faults, [])
})

test('an engine that cannot drop texts, and one that miscounts, are told apart', () => {
  const old = new Ledger()
  assert.equal(old.able, null)
  old.ask(ask(1, docs)).answer(scores(1, 3))
  assert.equal(old.able, false)
  assert.equal(old.ask(forget(2, docs)).answer(null), false)
  assert.equal(old.held.size, 3)
  const wrong = new Ledger()
  wrong.ask(ask(1, docs)).answer(scores(1, 3, 4))
  assert.equal(wrong.able, true)
  assert.equal(wrong.faults.length, 1)
  // Neither an unknown message nor scores for something else count as an answer.
  assert.equal(new Ledger().ask('{"id":1,"warm":true}').answer({ id: 1, ok: true }), false)
  assert.equal(new Ledger().ask(ask(1, docs)).answer(scores(1, 2, 3)), false)
})

test('a replay exposes an engine that only says it forgot', { skip: process.platform === 'win32' }, async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'threadtail-ledger-'))
  const engine = keeps => {
    const file = path.join(folder, keeps)
    // Encoding takes 6 ms, looking one up nothing. `told` is what it claims, `kept` what it has.
    writeFileSync(file, `#!${process.execPath}
const told = new Set(), kept = new Set(), say = x => console.log(JSON.stringify(x))
const work = ms => { for (const end = performance.now() + ms; performance.now() < end;); }
say({ ready: true })
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, docs, forget } = JSON.parse(line)
  work(2)
  if (forget) {
    let forgot = 0
    for (const x of forget) { forgot += told.delete(x); if (${JSON.stringify(keeps)} === 'honest') kept.delete(x) }
    return say({ id, forgot, cached: ${keeps === 'plain' ? 'kept' : 'told'}.size })
  }
  for (const x of docs) { if (!kept.has(x)) work(6); kept.add(x); told.add(x) }
  say({ id, scores: docs.map(() => 0.5), cached: ${keeps === 'plain' ? 'kept' : 'told'}.size })
})
`, { mode: 0o755 })
    return file
  }
  try {
    const ledger = new Ledger()
    ledger.ask(ask(1, docs)).answer(scores(1, 3, 3))
    ledger.ask(forget(2, ['甲', '丙'])).answer({ id: 2, forgot: 2, cached: 1 })
    const [honest, liar, plain] = [await audit(engine('honest'), ledger), await audit(engine('liar'), ledger), await audit(engine('plain'), ledger)]
    assert.deepEqual([honest.faults, honest.ratios.length, truthful(honest.ratios)], [[], 4, true])
    // One that keeps its books straight is given away by the time alone.
    assert.deepEqual([liar.faults, truthful(liar.ratios)], [[], false])
    assert.match(plain.faults[0], /有 2 条仍计在缓存里/)
    assert.deepEqual(await audit('/nowhere', new Ledger()), { faults: [], ratios: [] })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
