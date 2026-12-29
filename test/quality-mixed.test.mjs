// What a project with mixed subjects may tell the model of a chat. The questions are in dev/eval/mixed.mjs, the
// scores are those of the real model, recorded and checked against it by dev/eval.mjs --enhanced --quality.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { NOW } from '../dev/recall-data.mjs'
import { mixed } from '../dev/eval/mixed.mjs'
import { decidable, judge, leader } from '../dev/eval/quality.mjs'

const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const recorded = JSON.parse(readFileSync(new URL('../dev/eval/recorded.json', import.meta.url), 'utf8')).mixed
const { notes, queries } = mixed
const base = { projectKey: 'shop', origin: 'user', state: 'ready', lastTurn: null }
const of = (...kinds) => queries.filter(q => kinds.includes(q.kind))
const marks = text => recorded[text].map(x => x / 1000)

/** One first message, as a row for `judge`. @param {any} q @param {number[] | null} scores By note, none for classic matching. */
async function ask(q, scores) {
  let answered = 0
  const plugin = loadPluginFromSource(source, {
    now: NOW, settings: { localModel: scores ? 'on' : 'off' },
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
    sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
    nativeStart: native => native.say({ ready: true }),
    nativeSend({ id, docs }, native) {
      answered++
      return native.say({ id, scores: docs.map(doc => /** @type {number[]} */ (scores)[notes.findIndex(n => doc.startsWith(n.title))]) })
    },
  })
  const session = { ...base, id: 'q', title: null }
  await plugin.emit('session.created', { session })
  const hint = (await plugin.hook('session.beforeSend', { sessionId: 'q', session, text: q.text }))?.attach?.[0]?.text ?? ''
  return {
    ...q, asked: answered > 0, ...(scores ? { top: leader(notes, scores) } : {}),
    ids: [...hint.matchAll(/\bid: (\w+)/g)].map(m => m[1]),
    details: notes.filter(n => hint.includes(n.summary)).map(n => n.id),
  }
}
const all = async (questions, enhanced) => {
  const rows = []
  for (const q of questions) rows.push(await ask(q, enhanced ? marks(q.text) : null))
  assert.ok(rows.length >= 4)
  return rows
}

for (const kind of ['普通词', '跨词', '两处巧合']) {
  test(`${kind}: no unrelated chat comes up, by words alone or with the engine`, async () => {
    assert.deepEqual(judge(await all(of(kind), false), false).failures, [])
    assert.deepEqual(judge(await all(of(kind), true), true).failures, [])
  })
}

test('another matter gets no summary by words alone, a restated one keeps it', async () => {
  assert.deepEqual(judge(await all(queries.filter(q => ['bare', 'due', 'found'].includes(q.rule)), false), false).failures, [])
})

test('the engine withholds the summary for another matter with the same words, and for one of several', async () => {
  assert.deepEqual(judge(await all(of('同词异题', '错题', '歧义'), true), true).failures, [])
})

test('a restated matter keeps its summary next to the engine', async () => {
  assert.deepEqual(judge(await all(of('原词复述'), true), true).failures, [])
})

test('a short question about a technical name of a note is put to the engine', async () => {
  assert.deepEqual(judge(await all(of('专名短问'), true), true).failures, [])
})

test('a match of meaning carries its summary where the model leaves no doubt, and only there', async () => {
  const rows = await all(of('换词单义'), true)
  assert.ok(rows.filter(decidable).length >= 3)
  assert.deepEqual(judge(rows, true).failures, [])
  // The same questions with a rival right behind the target, or with no more likeness than others have.
  for (const q of of('换词单义')) {
    const scores = marks(q.text), target = notes.findIndex(n => n.id === q.target), best = scores[target]
    const second = scores.map((x, i) => [i === target ? -1 : x, i]).sort((a, b) => b[0] - a[0])[0][1]
    // Two notes that classic matching found by the words themselves are its own affair.
    const plain = await ask(q, null)
    if (plain.details.length) continue
    for (const [name, change] of /** @type {[string, (x: number, i: number) => number][]} */ ([
      ['a rival', (x, i) => i === second ? best - 0.01 : x], ['a weak score', (x, i) => i === target ? 0.56 : x],
    ])) {
      const row = await ask(q, scores.map(change))
      assert.ok(row.asked)
      assert.deepEqual([q.text, name, row.details], [q.text, name, []])
    }
  }
})

test('a technical name that no note has stays quiet', async () => {
  for (const text of ['vim 怎么退出', 'ffmpeg 转码']) {
    const q = queries.find(one => one.text === text)
    assert.deepEqual([text, (await ask(q, marks(text))).ids], [text, []])
  }
})
