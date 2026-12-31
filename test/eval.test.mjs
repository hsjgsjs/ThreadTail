import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { metrics, scoreTurn, scoreChoices, gates, compare, compareEnhanced } from '../dev/eval/score.mjs'
import { openEngine } from '../dev/eval/engine.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { reviewForm, scoreReview } from '../dev/eval/review.mjs'
import { delivery, preferences } from '../dev/eval/preferences.mjs'
import { blindSelection } from '../dev/eval/blind.mjs'

const notes = [
  { id: 'x-1', summary: '方案尚未上线。' },
  { id: 'y', summary: '规则已更新。' },
]
const turn = (key, target, hint, seen = new Set()) =>
  scoreTurn({ key, target, chat: 'one', suite: 'dialogue' }, hint, notes, seen)

test('multiple acceptable sources keep clean hits separate from exact coverage and disclosure', () => {
  const choices = { a: 'either', b: 'cue', c: 'title' }
  const partial = { ids: ['b', 'a'], details: ['a'], cues: ['b'] }
  const score = scoreChoices(partial, choices)
  assert.equal(score.cleanHit, true)
  assert.deepEqual(score.missing, ['c'])
  assert.equal(score.complete, false)
  assert.equal(scoreChoices({ ...partial, ids: ['c', 'b', 'a'] }, choices).complete, true)
  const tooMuch = scoreChoices({ ids: ['c', 'b', 'a'], details: ['b'], cues: ['c'] }, choices)
  assert.equal(tooMuch.exact, true)
  assert.equal(tooMuch.complete, false)
  assert.deepEqual(tooMuch.over, ['c', 'b'])
  assert.equal(scoreChoices(partial, { a: 'either' }).cleanHit, false)
  assert.equal(scoreChoices(partial, null), null)
  assert.equal(scoreChoices(partial, {}).interrupted, true)
  assert.equal(scoreChoices({ ids: [], details: [] }, {}).complete, true)
  assert.throws(() => scoreChoices({ ids: [], details: ['a'] }, choices))
})

test('a correct ID with another source’s summary does not count as a usable detail', () => {
  const wrong = turn('1', 'x-1', '（id: y）规则已更新。 (id: x-1)')
  const right = turn('2', 'x-1', '方案尚未上线。（来自 codex，id: x-1）')
  const stats = metrics([wrong, right])
  assert.equal(stats.hits, 2)
  assert.equal(stats.first, 1)
  assert.equal(stats.clean, 1)
  assert.equal(stats.withSummary, 1)
  assert.equal(stats.wrongSummary, 1)
  assert.deepEqual(gates([wrong, right]), ['1/extra', '1/notFirst', '1/wrongSummary/y'])
  assert.throws(() => turn('3', null, 'no source marker'), /attachment format/)
  assert.throws(() => turn('4', null, 'id: missing'), /unknown source/)
  assert.throws(() => turn('5', 'bad-target', ''), /invalid target/)
})

test('different old chats can interrupt one conversation repeatedly, even with perfect ID deduplication', () => {
  const seen = new Set()
  const turns = [turn('1', null, 'id: x-1', seen), turn('2', null, 'id: y', seen)]
  assert.equal(metrics(turns).disturbedTwice, 1)
  assert.equal(metrics(turns).repeat, 0)
  turns.push(turn('3', 'x-1', 'id: x-1', seen), turn('4', null, 'id: y', seen))
  const stats = metrics(turns)
  assert.equal(stats.noise, 3)
  assert.equal(stats.repeat, 1)
  assert.equal(stats.disturbed, 1)
  assert.equal(stats.hits, 1)
  assert.deepEqual(gates(turns), ['1/noise', '2/noise', '4/noise', '4/repeat'])
  assert.equal(metrics([...turns, turn('5', 'y', '', seen)]).missedAfterHint, 1)
})

test('a shifted error cannot cancel a regression, and changed labels need review', () => {
  const base = { totals: {}, cases: 'same', failures: ['1/noise'] }
  const moved = { ...base, failures: ['2/noise'] }
  assert.deepEqual(compare(base, moved), { changes: [], regressions: ['2/noise'], fixed: ['1/noise'] })
  assert.throws(() => compare(base, { ...moved, cases: 'other' }), /Scenario inputs changed/)
  const probe = { ...turn('3', 'x-1', 'id: y 规则已更新。'), suite: 'probe' }
  assert.deepEqual(gates([probe]), ['3/wrongSummary/y'])
})

test('preference scoring separates target evidence, extra sources and unrated controls', async () => {
  const mixed = delivery(turn('1', 'x-1', 'id: x-1, id: y 规则已更新。'), ['x-1'])
  assert.equal(mixed.level, 'B')
  assert.deepEqual(mixed.extra, ['y'])
  assert.equal(delivery(turn('2', 'x-1', 'id: y 规则已更新。'), ['x-1', 'y']).level, 'C')
  const runs = new Map()
  const rows = await preferences(async ({ notes }, { id, turns }) => {
    runs.set(id, { notes, turns })
    return turns.map(() => ({ ids: [], details: [], hint: '' }))
  })
  assert.equal(rows.map(r => r.scenario.choice).join(''), 'CCCCCCCBBC')
  assert.ok(rows.every(r => r.agrees === null))
  assert.equal(rows[7].eligible, false)
  assert.equal(runs.get('8').turns.length, 11)
  assert.equal(rows.filter(r => r.control).length, 5)
  for (const row of rows.filter(r => r.control)) {
    const original = runs.get(row.id), control = runs.get(row.id + '-control')
    assert.deepEqual(original.turns, control.turns)
    assert.deepEqual(original.notes.slice(1), control.notes.slice(1))
    assert.equal(original.notes[0].at, control.notes[0].at)
    assert.notEqual(original.notes[0].title, control.notes[0].title)
    assert.ok(!('agrees' in row.control))
  }
})

test('blind selections are observations, not targets for the synthetic contexts', async () => {
  const rows = await blindSelection(async ({ notes }, { id, turns }) => {
    assert.equal(notes.length, 5)
    return turns.map((_, i) => ({
      ids: id === '4' ? (i === 0 ? ['D'] : []) : ['D', 'E'],
      details: i === 0 && id === '3' ? ['D'] : [], hint: '',
    }))
  })
  assert.deepEqual(rows.map(r => r.first), ['拿不准', '不需要', '希望', '拿不准'])
  assert.deepEqual(rows.map(r => r.selected), [null, ['D'], ['D', 'E'], ['A', 'B']])
  assert.equal(rows[0].selectedInAttachment, null)
  assert.deepEqual(rows[3].selectedInAttachment, [])
  for (const r of rows.slice(2)) {
    const controls = r.runs.slice(1)
    assert.equal(controls.length, 4)
    assert.equal(new Set(controls.map(run => run.trace.length)).size, 1)
    assert.ok(controls.every(run => run.trace.at(-1).text === r.text && run.eligible))
  }
  // A past title is not a fact. Both IDs overlap once the second fact is stated.
  assert.deepEqual(rows[2].runs[1].trace.at(-1).overlap, ['D'])
  assert.deepEqual(rows[2].runs.at(-1).trace[1].overlap, ['D', 'E'])
  const silent = await blindSelection(async (_, { turns }) =>
    turns.map(() => ({ ids: [], details: [], hint: '' })))
  assert.equal(silent[3].runs[0].eligible, false)
  assert.equal(silent[3].selectedInAttachment, null)
})

test('offline runner covers paired probes, conversations and review scoring without assuming any baseline hits', () => {
  const cli = fileURLToPath(new URL('../dev/eval.mjs', import.meta.url))
  const { turns, summary } = JSON.parse(execFileSync(process.execPath, [cli, '--json'], { encoding: 'utf8' }))
  const first = turns.filter(t => t.suite === 'probe' && !t.later)
  const later = turns.filter(t => t.suite === 'probe' && t.later)
  assert.equal(first.length, 48)
  const label = t => [t.text, t.target]
  assert.deepEqual(first.map(label), later.map(label))
  const dialogue = turns.filter(t => t.suite === 'dialogue')
  assert.ok(dialogue.some(t => t.later && t.target))
  assert.ok(dialogue.some(t => t.later && !t.target))
  assert.equal(summary.dialogue.wanted + summary.dialogue.quiet, dialogue.length)

  const form = reviewForm(turns)
  form.model = 'synthetic-test'
  assert.throws(() => scoreReview(form, turns), /enter 0 or 1/)
  for (const c of form.cases) {
    c.withHint = Number(c.group === '利用历史')
    c.withoutHint = 1 - c.withHint
  }
  const { groups } = scoreReview(form, turns)
  assert.equal(groups['利用历史'].improved, 5)
  assert.equal(groups['避免干扰'].worse, 5)
  form.cases[0].question = 'changed'
  assert.throws(() => scoreReview(form, turns), /Review prompts changed/)
})

test('the enhanced baseline is its own, and adds no fault that the classic one does not have', () => {
  const load = name => JSON.parse(readFileSync(new URL('../dev/eval/' + name, import.meta.url), 'utf8'))
  const base = load('baseline-enhanced.json'), classic = load('baseline.json')
  assert.deepEqual(compareEnhanced(base, base, classic).regressions, [])
  assert.ok(base.scored.length > 40)
  const broken = change => {
    const next = structuredClone(base)
    change(next)
    return compareEnhanced(base, next, classic).regressions
  }
  // Falling back to classic matching is a fault even if every answer happens to be right.
  assert.deepEqual(broken(c => { c.scored = c.scored.slice(1) }), [base.scored[0] + '/notScored'])
  // Neither may a new fault hide behind a baseline that was recorded with it.
  const worse = structuredClone(base)
  worse.failures.push('dialogue/context-shop/1/noise')
  assert.deepEqual(compareEnhanced(worse, worse, classic).regressions, ['dialogue/context-shop/1/noise (not in classic mode)'])
  // Rounding may move a total by two. More, or any further wrong summary, may not pass.
  const set = (c, metric, by) => { c.sets.everyday.enhanced[metric] += by }
  assert.deepEqual(broken(c => { set(c, 'hits', -2); set(c, 'noise', 2) }), [])
  assert.equal(broken(c => set(c, 'hits', -3)).length, 1)
  assert.equal(broken(c => set(c, 'noise', 3)).length, 1)
  assert.equal(broken(c => set(c, 'wrongSummary', 1)).length, 1)
  assert.equal(broken(c => { c.totals.probe.byGroup['首句换说法'].hits -= 3 }).length, 1)
  // Classic probe matching is deterministic pure JS: any drop in hits, first or clean fails compare().
  const classicDrop = structuredClone(classic)
  classicDrop.totals.probe.byGroup['首句换说法'].hits -= 1
  assert.deepEqual(compare(classic, classicDrop).regressions, ['probe/hits 31 → 30'])
  // Classic sets inside enhanced eval also cannot regress silently.
  assert.equal(broken(c => { c.sets.everyday.classic.hits -= 1 }).length, 1)
  for (const metric of ['noise', 'wrong', 'wrongSummary']) {
    const was = base.sets.everyday.classic[metric]
    assert.deepEqual(broken(c => { c.sets.everyday.classic[metric]++ }),
      [`everyday/classic/${metric} ${was} → ${was + 1}`])
  }
  assert.throws(() => broken(c => { c.sets.everyday.classic.quiet-- }), /classic questions changed/)
  assert.match(base.setCases, /^[a-f0-9]{64}$/)
  assert.throws(() => broken(c => { c.setCases = 'label change, unchanged counts' }), /Independent set inputs changed/)
  assert.throws(() => broken(c => { delete c.sets.everyday }), /Question sets changed/)
})

test('an enhanced evaluation without a working engine fails instead of measuring the classic mode', async () => {
  const cli = fileURLToPath(new URL('../dev/eval.mjs', import.meta.url)), plugin = fileURLToPath(new URL('../plugin', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  const classic = run(plugin, '--enhanced', '--check')
  assert.notEqual(classic.status, 0)
  assert.match(classic.stderr, /no native\.programs/)
  assert.match(run('--enhanced').stderr, /Usage/)
  if (process.platform !== 'linux') return
  const tmp = mkdtempSync(path.join(tmpdir(), 'threadtail-fake-'))
  try {
    const { manifest } = localPlugin({ archive: 'engine.tar.gz' })
    writeFileSync(path.join(tmp, 'plugin.json'), JSON.stringify(manifest))
    await assert.rejects(openEngine(tmp), /archive not found/)
    const engine = body => {
      const file = path.join(tmp, 'threadtail-rank')
      writeFileSync(file, `#!${process.execPath}\n${body}`)
      chmodSync(file, 0o755)
      execFileSync('tar', ['-czf', path.join(tmp, 'engine.tar.gz'), '-C', tmp, 'threadtail-rank'])
      return openEngine(tmp)
    }
    const ready = 'console.log(JSON.stringify({ ready: true }));'
    await assert.rejects(engine('process.exit(3)'), /ended early \(3\)/)
    const question = { q: '虚构的问题', docs: ['一', '二'] }
    for (const [reply, message] of [['null', /no usable scores/], ['{"id":1,"scores":[0.5]}', /no usable scores/], ['', /ended early/]]) {
      const e = await engine(`${ready} process.stdin.once('data', () => { ${reply ? `console.log('${reply}')` : 'process.exit(0)'} })`)
      await assert.rejects(e.score(question), message)
      assert.equal(e.used.requests, 0)
      await e.close()
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('context facts must occur on the right source line and unwanted excerpts count as disclosures', async () => {
  const { measureContext } = await import('../dev/eval/context.mjs')
  const wanted = { a: ['16元'], b: ['12元'] }
  const row = { ids: ['a', 'b'], details: ['a'], hint: '「甲」，16元（id: a）\n「乙」（摘要提及：12元；id: b）' }
  assert.equal(measureContext(row, wanted).facts, true)
  assert.equal(measureContext(row, { a: ['12元'], b: ['16元'] }).facts, false)
  assert.equal(measureContext(row, { a: ['16元'] }).wrongDetail, true)
  assert.equal(measureContext(row, {}).noise, true)
  assert.throws(() => measureContext({ ...row, hint: '' }, wanted))
})

test('context regressions protect the same sources and facts without treating classic titles as summaries', async () => {
  const { contextRegressions } = await import('../dev/eval/context.mjs')
  const cli = fileURLToPath(new URL('../dev/eval.mjs', import.meta.url))
  const report = JSON.parse(execFileSync(process.execPath, [cli, '--context', 'dev', '--json'], { encoding: 'utf8' }))
  assert.equal(report.need, 10)
  assert.equal(report.quiet, 10)
  assert.equal(report.scored, 0)
  assert.deepEqual(contextRegressions(report, false), [])
  assert.throws(() => contextRegressions({ ...report, split: 'holdout' }, false))

  const row = report.rows.find(r => r.later && r.complete)
  const failed = (change, enhanced = false) =>
    contextRegressions({ split: 'dev', rows: [{ ...row, ...change }] }, enhanced).length
  assert.equal(failed({ details: row.ids }), 1)
  assert.equal(failed({ cues: row.ids }), 1)
  assert.equal(failed({ complete: false }), 1)
  assert.equal(failed({ targets: [], noise: true }), 1)
  assert.equal(failed({ facts: true }, true), 1)
  assert.equal(failed({ scored: true }, true), 1)
  assert.equal(failed({ facts: true, scored: true }, true), 0)
})
