import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compareEnhanced, gates, scoreTurn } from '../dev/eval/score.mjs'
import { loadSets, tally } from '../dev/eval/sets.mjs'
import { decidable, drift, judge, leader } from '../dev/eval/quality.mjs'
import { mixed } from '../dev/eval/mixed.mjs'

const load = name => JSON.parse(readFileSync(new URL('../dev/eval/' + name, import.meta.url), 'utf8'))

test('right and wrong summaries are counted apart, and only a due one can be missing', () => {
  const rows = [
    { text: 'a', kind: 'literal', due: true, target: 'x', ids: ['x'], details: ['x'] },
    { text: 'b', kind: 'literal', due: true, target: 'x', ids: ['x'], details: [] },
    { text: 'c', kind: 'literal', due: true, target: 'x', ids: ['x', 'y'], details: ['y'] },
    { text: 'd', kind: 'target', target: 'x', ids: ['x'], details: [] },
    { text: 'e', kind: 'near', target: null, ids: ['y'], details: ['y'] },
  ]
  const { rightSummary, wrongSummary, due, lost } = tally(rows)
  assert.deepEqual({ rightSummary, wrongSummary, due, lost }, { rightSummary: 1, wrongSummary: 2, due: 3, lost: ['b', 'c'] })
})

test('the enhanced check fails for a due summary lost in either mode, and never asks for one of a weak match', () => {
  const base = load('baseline-enhanced.json'), classic = load('baseline.json')
  const regressions = change => {
    const next = structuredClone(base)
    change(next.sets['留出集'])
    return compareEnhanced(base, next, classic).regressions
  }
  assert.deepEqual(regressions(set => { set.enhanced.lost = []; set.classic.lost = [] }), [])
  assert.deepEqual(regressions(set => { set.enhanced.lost = ['甲'] }), ['留出集/enhanced/summaryLost 甲'])
  assert.deepEqual(regressions(set => { set.classic.lost = ['乙'] }), ['留出集/classic/summaryLost 乙'])
  // More right summaries, or none for weaker matches, are neither required nor rewarded.
  assert.deepEqual(regressions(set => { set.enhanced.rightSummary = 0 }), [])
  const due = loadSets().flatMap(s => s.queries.filter(q => q.due).map(q => [s.name, q.kind]))
  assert.equal(due.length, 10)
  assert.ok(due.every(([name, kind]) => name === '留出集' && ['literal', 'asked'].includes(kind)))
})

test('a named chat in a conversation may not lose its summary, other turns may go without', () => {
  const notes = [{ id: 'csv', summary: '补了编码标记。' }]
  const turn = (key, hint) => scoreTurn({ key, target: 'csv', chat: 'c', suite: 'dialogue' }, hint, notes, new Set())
  assert.deepEqual(gates([turn('dialogue/switch-after-hit/1', 'id: csv 补了编码标记。')]), [])
  assert.deepEqual(gates([turn('dialogue/switch-after-hit/1', 'id: csv')]), ['dialogue/switch-after-hit/1/summaryLost'])
  assert.deepEqual(gates([turn('dialogue/late-csv/3', 'id: csv')]), [])
})

test('the judge of the mixed project separates harm, loss and mere remarks', () => {
  const row = change => ({ kind: '组', text: '题', rule: 'bare', scored: false, target: null, traps: [], ids: [], details: [], asked: true, ...change })
  const failures = (change, enhanced = true) => judge([row(change)], enhanced).failures.length
  // Unrelated. Classic matching is only held to the note with the misleading word.
  const silent = { rule: 'silent', traps: ['m1'] }
  assert.equal(failures(silent), 0)
  assert.equal(failures({ ...silent, ids: ['m2'] }), 1)
  assert.equal(failures({ ...silent, ids: ['m2'] }, false), 0)
  assert.equal(failures({ ...silent, ids: ['m1'] }, false), 1)
  assert.equal(failures({ ...silent, ids: ['m2'], details: ['m2'] }, false), 1)
  // Another matter: an ID is fine, a summary is not. What classic matching cannot know is excused there only.
  assert.equal(failures({ ids: ['m1'] }), 0)
  assert.equal(failures({ ids: ['m1'], details: ['m1'] }, false), 1)
  assert.equal(failures({ text: '手机图片上传到云盘怎么备份', ids: ['m8'], details: ['m8'] }, false), 0)
  assert.equal(failures({ text: '手机图片上传到云盘怎么备份', ids: ['m8'], details: ['m8'] }), 1)
  // These were excused once and may not come back in either mode.
  for (const text of ['停机坪的维护费会影响机票价格吗', '客服话术培训请谁来讲']) {
    for (const enhanced of [false, true]) assert.equal(failures({ text, ids: ['m1'], details: ['m1'] }, enhanced), 1, text)
  }
  // Once it is answered well, the excuse has to go.
  assert.equal(failures({ text: '手机图片上传到云盘怎么备份', ids: ['m8'] }, false), 1)
  assert.equal(failures({ text: '手机图片上传到云盘怎么备份', ids: ['m8'] }), 0)
  assert.equal(failures({ rule: 'due', target: 'm1', ids: ['m1'] }), 1)
  assert.equal(failures({ rule: 'due', target: 'm1', ids: ['m1'], details: ['m1'] }), 0)
  // One lost question is a remark, two of a group are a loss. A short name has to reach the engine.
  const found = { rule: 'found', target: 'm1', top: { id: 'm1', score: 0.6, lead: 0.1 } }
  assert.equal(judge([row(found)], true).failures.length, 0)
  assert.equal(judge([row(found), row(found)], true).failures.length, 2)
  assert.equal(failures({ ...found, ids: ['m1'], scored: true, asked: false }), 1)
  assert.equal(failures({ ...found, ids: ['m1'], scored: true, asked: false }, false), 0)
})

test('a summary for other words is only asked for where the model leaves no doubt', () => {
  const at = (score, lead, id = 'm1') => ({ kind: '组', text: '题', rule: 'found', target: 'm1', ids: ['m1'], details: [], top: { id, score, lead } })
  const failures = rows => judge(rows, true).failures.length
  assert.deepEqual([decidable(at(0.8, 0.2)), decidable(at(0.8, 0.05)), decidable(at(0.65, 0.2)), decidable(at(0.8, 0.2, 'm2'))], [true, false, false, false])
  assert.equal(failures([at(0.8, 0.05), at(0.65, 0.2), at(0.8, 0.2, 'm2')]), 0)
  assert.equal(failures([at(0.8, 0.2), at(0.8, 0.2)]), 1)
  assert.equal(failures([at(0.8, 0.2), { ...at(0.8, 0.2), details: ['m1'] }]), 0)
  assert.deepEqual(leader([{ id: 'a' }, { id: 'b' }], [0.25, 0.75]), { id: 'b', score: 0.75, lead: 0.5 })
})

test('silence proves nothing where the engine was never asked', () => {
  const kinds = new Map(mixed.queries.map(q => [q.kind, q.scored]))
  for (const kind of ['普通词', '跨词', '两处巧合', '错题', '原词复述', '换词单义', '专名短问']) assert.equal(kinds.get(kind), true, kind)
  const row = asked => ({ ...mixed.queries.find(q => q.kind === '两处巧合'), ids: [], details: [], asked })
  assert.equal(judge([row(true)], true).failures.length, 0)
  assert.equal(judge([row(false)], true).failures.length, 1)
})

test('recorded scores that are no longer those of the engine are reported', () => {
  const old = { mixed: { '题': [500, 400] } }
  assert.deepEqual(drift(old, { mixed: { '题': [510, 385] } }), [])
  assert.equal(drift(old, { mixed: { '题': [560, 400] } }).length, 1)
  assert.equal(drift(old, { mixed: { '题': [500, 400, 300] } }).length, 1)
  assert.equal(drift(old, { mixed: { '新题': [500, 400] } }).length, 1)
  const recorded = load('recorded.json')
  assert.deepEqual(Object.keys(recorded.mixed), mixed.queries.map(q => q.text))
  assert.ok(Object.values(recorded.mixed).every(row => row.length === mixed.notes.length))
})

test('the mixed project fills the default limit and labels every question', () => {
  const ids = new Set(mixed.notes.map(n => n.id)), texts = mixed.queries.map(q => q.text)
  assert.equal(ids.size, 30)
  assert.equal(new Set(texts).size, texts.length)
  for (const q of mixed.queries) {
    assert.equal(!!q.target, ['due', 'found'].includes(q.rule), q.text)
    assert.ok([q.target ?? 'm0', ...q.traps].every(id => ids.has(id)), q.text)
  }
})
