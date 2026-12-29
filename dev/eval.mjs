// See docs/EVALUATION.zh-CN.md for the offline protocol and optional human review.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'
import { NOW } from './recall-data.mjs'
import { suites } from './eval/scenarios.mjs'
import { compare, gates, metrics, scoreTurn } from './eval/score.mjs'
import { preferences, printPreferences } from './eval/preferences.mjs'
import { blindSelection, printBlindSelection } from './eval/blind.mjs'
import { reviewForm, scoreReview } from './eval/review.mjs'

// Keep timestamp text in exported review prompts identical across developer machines.
process.env.TZ = 'UTC'
const { values, positionals } = parseArgs({
  allowPositionals: true, options: {
    preferences: { type: 'boolean' }, blind: { type: 'boolean' },
    check: { type: 'boolean' }, errors: { type: 'boolean' },
    json: { type: 'boolean' }, snapshot: { type: 'boolean' },
    review: { type: 'boolean' }, ratings: { type: 'string' },
  },
})
const standalone = [values.snapshot, values.review, values.ratings].filter(Boolean)
const calibration = [values.preferences, values.blind].filter(Boolean)
assert.ok(positionals.length <= 1 && [values.errors, values.json, ...standalone].filter(Boolean).length <= 1 &&
  !(values.check && standalone.length) && calibration.length <= 1 &&
  !(calibration.length && (values.check || standalone.length || values.errors)),
  'Usage: node dev/eval.mjs [plugin folder] [--blind [--json] | --preferences [--json] | --check [--errors | --json] | --snapshot | --review | --ratings file]')
const folder = path.resolve(positionals[0] ?? path.join(import.meta.dirname, '../plugin'))
const base = { projectKey: 'shop', origin: 'user', state: 'ready', lastTurn: null }
const ended = endedAt => ({ endedAt, outcome: 'completed', durationMs: 1000, changedFiles: null })

async function replay({ name, notes, settings }, chat) {
  const current = { ...base, id: 'q', title: null, lastTurn: chat.later ? ended(NOW - 10_000) : null }
  let reads = 0
  const plugin = loadPlugin(folder, {
    now: NOW, settings,
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
    sessions: [...notes.map(({ id, title }) => ({ ...base, id, title })), current],
    sessionsRead: () => { reads++; throw Error('unexpected history access') },
    modelsAsk: () => { throw Error('unexpected model request') },
  })
  const turns = [], seen = new Set()
  for (const [i, turn] of chat.turns.entries()) {
    const key = [name, chat.id, i + 1].join('/')
    const result = await plugin.hook('session.beforeSend', { sessionId: current.id, session: current, text: turn.text })
    const hint = (result?.attach ?? []).map(a => a.text).join('\n')
    turns.push(scoreTurn({ ...turn, key, suite: name, chat: chat.id, later: !!current.lastTurn }, hint, notes, seen))
    if (i + 1 < chat.turns.length) {
      await plugin.advance(1000)
      current.title ??= turn.text.slice(0, 32)
      current.lastTurn = ended(plugin.clock.now)
      await plugin.emit('session.turnEnded', { session: current, outcome: 'completed', durationMs: 1000 })
      await plugin.advance(9000)
    }
    assert.equal(reads, 0, key + ': history access')
    assert.equal(plugin.questions.length, 0, key + ': model request')
  }
  return turns
}

if (calibration.length) {
  const rows = await (values.blind ? blindSelection : preferences)(replay)
  if (values.json) console.log(JSON.stringify(rows, null, 2))
  else if (values.blind) printBlindSelection(rows)
  else printPreferences(rows)
} else {
  const turns = []
  for (const suite of suites) {
    for (const chat of suite.chats) turns.push(...await replay(suite, chat))
  }
  assert.equal(new Set(turns.map(t => t.key)).size, turns.length, 'Duplicate scenario keys')
  const summary = Object.fromEntries(suites.map(({ name }) => {
    const subset = turns.filter(t => t.suite === name)
    const groups = Object.fromEntries([...new Set(subset.map(t => t.group))]
      .map(group => [group, metrics(subset.filter(t => t.group === group))]))
    return [name, { ...metrics(subset), groups }]
  }))
  const snapshot = {
    cases: createHash('sha256').update(JSON.stringify({ NOW, suites })).digest('hex'),
    totals: Object.fromEntries(Object.entries(summary).map(([name, { groups, ...totals }]) => [name, {
      ...totals, byGroup: Object.fromEntries(Object.entries(groups).map(([label, g]) => [label, g.wanted
        ? { wanted: g.wanted, hits: g.hits, first: g.first, clean: g.clean, withSummary: g.withSummary }
        : { quiet: g.quiet, noise: g.noise, wrongSummary: g.wrongSummary }])),
    }])),
    failures: gates(turns),
  }
  const diff = values.check
    ? compare(JSON.parse(readFileSync(new URL('./eval/baseline.json', import.meta.url), 'utf8')), snapshot)
    : null

  if (values.review) console.log(JSON.stringify(reviewForm(turns), null, 2))
  else if (values.ratings) console.log(JSON.stringify(scoreReview(JSON.parse(readFileSync(values.ratings, 'utf8')), turns), null, 2))
  else if (values.snapshot) console.log(JSON.stringify(snapshot, null, 2))
  else if (values.json) console.log(JSON.stringify({ summary, turns, diff }, null, 2))
  else {
    for (const [name, s] of Object.entries(summary)) {
      console.log('\n' + name + ' · ' + s.turns + ' 轮')
      for (const [label, m] of Object.entries(s.groups)) {
        const outcome = m.wanted
          ? '命中 ' + m.hits + '/' + m.wanted + '，首位 ' + m.first + '，仅目标 ' + m.clean + '，带目标摘要 ' + m.withSummary
          : '误提示 ' + m.noise + '/' + m.quiet
        console.log('  ' + label + '  ' + outcome + '，误附摘要 ' + m.wrongSummary)
      }
      console.log('应静默轮次误提示 ' + s.noise + '/' + s.quiet + '，误附摘要 ' + s.wrongSummary + '/' + s.turns + '，总注入 ' + s.chars + ' 字符')
      if (name === 'dialogue') {
        console.log('有误提示的对话 ' + s.disturbed + '/' + s.chatsWithQuietTurns +
          '，其中多次误提示 ' + s.disturbedTwice + '，重复无关来源 ' + s.repeat + ' 轮')
        console.log('先提示过目标、需要时却漏掉 ' + s.missedAfterHint + ' 轮')
      }
    }
    if (values.errors) {
      for (const t of turns.filter(t => t.errors.some(e => e !== 'noSummary'))) {
        console.log(t.key, t.text, '预期', t.target ?? '静默', '得到', t.ids.join(',') || '静默',
          '摘要', t.details.join(',') || '-', t.errors.join(','), t.missedAfterHint ? '曾提示目标' : '')
      }
    }
    if (diff) {
      console.log('\n相对基线，消除 ' + diff.fixed.length + ' 项，新增 ' + diff.regressions.length + ' 项')
      for (const { label, metric, old, value } of diff.changes) console.log(label, metric, old, '→', value)
      for (const item of diff.regressions) console.error('新增', item)
    }
  }
  if (diff?.regressions.length) process.exitCode = 1
}
