// See docs/EVALUATION.zh-CN.md for the offline protocol and optional human review.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'
import { NOW, corpus, rows as paraphrases } from './recall-data.mjs'
import { suites } from './eval/scenarios.mjs'
import { compare, compareEnhanced, gates, metrics, scoreTurn } from './eval/score.mjs'
import { preferences, printPreferences } from './eval/preferences.mjs'
import { blindSelection, printBlindSelection } from './eval/blind.mjs'
import { reviewForm, scoreReview } from './eval/review.mjs'
import { mixed } from './eval/mixed.mjs'
import { puzzles } from './eval/long-precision.mjs'
import { drift, leader, printQuality } from './eval/quality.mjs'

// Keep timestamp text in exported review prompts identical across developer machines.
process.env.TZ = 'UTC'
const { values, positionals } = parseArgs({
  allowPositionals: true, options: {
    context: { type: 'string' }, preferences: { type: 'boolean' }, blind: { type: 'boolean' },
    check: { type: 'boolean' }, errors: { type: 'boolean' },
    json: { type: 'boolean' }, snapshot: { type: 'boolean' },
    review: { type: 'boolean' }, ratings: { type: 'string' },
    enhanced: { type: 'boolean' }, engine: { type: 'string' }, quality: { type: 'boolean' }, record: { type: 'boolean' },
  },
})
const standalone = [values.snapshot, values.review, values.ratings].filter(Boolean)
const calibration = [values.preferences, values.blind].filter(Boolean)
assert.ok((values.context === undefined || (['dev', 'holdout'].includes(values.context) &&
  !(values.quality || values.check || standalone.length || calibration.length))) &&
  positionals.length <= 1 && [values.errors, values.json, ...standalone].filter(Boolean).length <= 1 &&
  !(values.check && standalone.length) && calibration.length <= 1 &&
  !(calibration.length && (values.check || standalone.length || values.errors || values.enhanced)) &&
  !(values.enhanced && (values.review || values.ratings || !positionals.length)) && !(values.engine && !values.enhanced) &&
  !(values.record && !(values.quality && values.enhanced)) && !(values.quality && (values.check || values.errors || values.json || standalone.length || calibration.length)),
  'Usage: node dev/eval.mjs [plugin folder] [--enhanced] --context dev|holdout [--json | --errors]\n' +
  '       node dev/eval.mjs <native plugin folder> --enhanced [--engine archive] [--quality [--record] | [--check] [--errors | --json | --snapshot]]\n' +
  '       node dev/eval.mjs [plugin folder] [--quality | --blind [--json] | --preferences [--json] | --check [--errors | --json] | --snapshot | --review | --ratings file]')
const folder = path.resolve(positionals[0] ?? path.join(import.meta.dirname, '../plugin'))
const base = { projectKey: 'shop', origin: 'user', state: 'ready', lastTurn: null }
// The optional engine only takes part with --enhanced. Everything else measures the classic matching.
const engine = values.enhanced ? await (await import('./eval/engine.mjs')).openEngine(folder, values.engine) : null
const mode = engine ? { settings: { localModel: 'on' }, options: engine.hooks } : { settings: {}, options: {} }
const ended = endedAt => ({ endedAt, outcome: 'completed', durationMs: 1000, changedFiles: null })

// As in Kettu, a new chat starts the worker before its first message. Without this the first message
// would be answered by the classic matching, and the evaluation would measure that instead.
async function warm(plugin, session) {
  if (!engine) return
  await plugin.emit('session.created', { session })
  assert.ok(plugin.native.running, 'The plugin did not start its engine')
}

/** One set of single first messages, with the engine or without. */
async function ask({ notes, queries }, enhanced, timeout = false) {
  const rows = []
  const hooks = timeout ? { nativeStart: n => n.say({ ready: true }), nativeSend() {} } : enhanced ? engine.hooks : {}
  for (const q of queries) {
    const session = { ...base, id: 'q', title: null }
    const plugin = loadPlugin(folder, {
      now: NOW, settings: { keepDays: 30, keepCount: 100, localModel: enhanced ? 'on' : 'off' }, ...hooks,
      storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
      sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
      sessionsRead: () => { throw Error('unexpected history access') }, modelsAsk: () => { throw Error('unexpected model request') },
    })
    if (enhanced) await warm(plugin, session)
    const before = engine?.used.requests
    const pending = plugin.hook('session.beforeSend', { sessionId: 'q', session, text: q.text })
    if (timeout) {
      await new Promise(resolve => setImmediate(resolve))
      await plugin.advance(400)
    }
    const result = await pending
    engine?.check()
    const { ids, details } = scoreTurn({ ...q, key: q.text }, result?.attach?.[0]?.text ?? '', notes, new Set())
    const asked = timeout ? plugin.native.sent.length === 1 : enhanced && engine.used.requests > before
    rows.push({ ...q, ids, details, ...(enhanced ? { asked } : {}) })
  }
  return rows
}

async function checkPuzzles() {
  let failures = 0
  console.log('\n长题误召回 · 28 条笔记')
  const modes = [{ name: '经典', enhanced: false }]
  if (engine) modes.push({ name: '模拟超时', enhanced: true, timeout: true }, { name: '真实引擎', enhanced: true })
  for (const { name, enhanced, timeout } of modes) {
    const rows = await ask(puzzles, enhanced, timeout)
    const quiet = rows.filter(r => !r.target), wanted = rows.filter(r => r.target)
    const noisy = quiet.filter(r => r.ids.length), hits = wanted.filter(r => r.ids.length === 1 && r.ids[0] === r.target)
    console.log('  ' + name + '  误提示 ' + noisy.length + '/' + quiet.length + '，仅命中目标 ' + hits.length + '/' + wanted.length)
    for (const row of rows) {
      if ((enhanced && !row.asked) || (row.target ? !hits.includes(row) : row.ids.length) ||
          row.details.some(id => id !== row.target)) {
        failures++
        console.error('  失败', name, row.text, row.ids, row.details)
      }
    }
  }
  // The cost of filtering pure guesses, isolated from normal engine recall.
  if (engine) {
    const set = { notes: corpus('words'), queries: paraphrases.map(({ id, query }) => ({ text: query, target: id })) }
    const classic = await ask(set, false), late = await ask(set, true, true)
    const hits = rows => rows.filter(r => r.ids.includes(r.target)).length
    console.log('  换说法命中（经典 → 所有评分超时） ' + hits(classic) + ' → ' + hits(late) + '/' + late.length)
  }
  return failures
}

async function replay({ name, notes, settings }, chat) {
  const current = { ...base, id: 'q', title: null, lastTurn: chat.later ? ended(NOW - 10_000) : null }
  let reads = 0
  const plugin = loadPlugin(folder, {
    now: NOW, settings: { ...settings, ...mode.settings }, ...mode.options,
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
    sessions: [...notes.map(({ id, title }) => ({ ...base, id, title })), current],
    sessionsRead: () => { reads++; throw Error('unexpected history access') },
    modelsAsk: () => { throw Error('unexpected model request') },
  })
  await warm(plugin, current)
  const turns = [], seen = new Set()
  for (const [i, turn] of chat.turns.entries()) {
    const key = [name, chat.id, i + 1].join('/')
    const before = engine?.used.requests
    const result = await plugin.hook('session.beforeSend', { sessionId: current.id, session: current, text: turn.text })
    engine?.check()
    const hint = (result?.attach ?? []).map(a => a.text).join('\n')
    turns.push({ ...scoreTurn({ ...turn, key, suite: name, chat: chat.id, later: !!current.lastTurn }, hint, notes, seen),
      ...(engine ? { scored: engine.used.requests > before } : {}) })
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

// Simulate worker and plugin lifetimes, but score each question with the
// packaged engine. These probes all fail with classic-only matching.
async function checkCachedChats({ notes, PROBES }) {
  const open = (storage) => loadPlugin(folder, {
    ...engine.hooks, now: NOW, settings: { localModel: 'on' },
    sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
    storage: storage ?? { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
  })
  let plugin = open()
  for (const [i, { text, target }] of PROBES.entries()) {
    if (i === 2) plugin = open(Object.fromEntries(plugin.storage))
    const id = 'probe' + i, before = engine.used.embedded
    const result = await plugin.hook('session.beforeSend', { sessionId: id, session: { ...base, id, title: null }, text })
    engine.check()
    assert.equal(engine.used.embedded, before + 1)
    assert.ok(result?.attach?.[0]?.text.includes('id: ' + target), text)
    const sent = plugin.native.sent.at(-1).embed
    if (i === 0) assert.equal(sent.length, notes.length + 1)
    else assert.deepEqual(sent, [text])
    await plugin.advance(300001)
    assert.equal(plugin.native.running, false)
  }
  console.log('  首次编码、引擎退出、插件重启均命中目标，后两次只编码问题')
}

if (values.context) {
  const report = await (await import('./eval/context.mjs')).contextReport(values.context, replay)
  if (engine) assert.ok(report.scored, 'No context question reached the engine')
  if (values.json) console.log(JSON.stringify(report, null, 2))
  else {
    const { split, hits, need, clean, complete, facts, noise, quiet, wrongDetail, scored } = report
    console.log(`语境 ${split} · 命中 ${hits}/${need}，无多带 ${clean}，来源齐全且无多带 ${complete}，事实齐全 ${facts}，误提示 ${noise}/${quiet}，错附详情 ${wrongDetail}，实际评分 ${scored}`)
    if (values.errors) for (const r of report.rows) {
      if (r.noise || (r.targets.length && !(r.complete && r.facts))) console.log(r.key, r.text,
        '预期', r.targets, '得到', r.ids, '摘要', r.details, '片段', r.cues)
    }
  }
} else if (values.quality) {
  let failed = values.record ? 0 : printQuality(await ask(mixed, false), false)
  if (!values.record) failed += await checkPuzzles()
  if (!values.record) {
    const { contextReport, contextRegressions } = await import('./eval/context.mjs')
    const report = await contextReport('dev', replay)
    const regressions = contextRegressions(report, !!engine)
    console.log(`语境开发组 · 来源齐全且无多带 ${report.complete}/${report.need}，事实齐全 ${report.facts}，误提示 ${report.noise}/${report.quiet}，错附详情 ${report.wrongDetail}`)
    for (const r of regressions) console.error('  失败', r.key, r.text, r.ids, r.details, r.cues, '增强打分', r.scored)
    failed += regressions.length
  }
  if (engine) {
    const cold = await import('./eval/cold-chats.mjs')
    // The engine's own opinion, whatever the plugin made of it.
    const measure = async ({ notes }, texts) => {
      const docs = notes.map(n => [n.title, n.summary, n.words].filter(Boolean).join(' '))
      return Object.fromEntries(await texts.reduce(async (all, q) => [...await all, [q, (await engine.score({ q, docs })).map(x => Math.round(x * 1000))]], Promise.resolve([])))
    }
    const scores = { cold: await measure(cold, cold.PROBES.map(q => q.text)), mixed: await measure(mixed, mixed.queries.map(q => q.text)) }
    if (values.record) {
      console.log('{\n' + Object.entries(scores).map(([name, set]) => `  ${JSON.stringify(name)}: {\n` +
        Object.entries(set).map(([text, row]) => `    ${JSON.stringify(text)}: ${JSON.stringify(row)}`).join(',\n') + '\n  }').join(',\n') + '\n}')
    } else {
      const rows = await ask(mixed, true)
      for (const row of rows) row.top = leader(mixed.notes, scores.mixed[row.text].map(x => x / 1000))
      failed += printQuality(rows, true)
      failed += await (await import('./eval/context-pairs.mjs')).checkContextPairs(replay, suites.find(s => s.name === 'dialogue'))
      console.log('\n冷开场 · 真实打分，模拟时钟')
      const { failures, lines } = await cold.checkColdChats(options => loadPlugin(folder, options), (q, docs) => engine.score({ q, docs }))
      engine.check()
      if (engine.used.embedded) await checkCachedChats(cold)
      // The unit tests answer with recorded scores. They are worth something only as long as those are true.
      failures.push(...drift(JSON.parse(readFileSync(new URL('./eval/recorded.json', import.meta.url), 'utf8')), scores))
      for (const line of lines) console.log('  ' + line)
      for (const failure of failures) console.error('  失败  ' + failure)
      failed += failures.length
    }
  }
  if (!values.record) console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
  if (failed) process.exitCode = 1
} else if (calibration.length) {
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
  let sets = null
  if (engine) {
    const { loadSets, tally } = await import('./eval/sets.mjs')
    const inputs = loadSets()
    snapshot.setCases = createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
    sets = []
    for (const set of inputs) sets.push({ name: set.name, classic: await ask(set, false), enhanced: await ask(set, true) })
    snapshot.scored = turns.filter(t => t.scored).map(t => t.key)
    snapshot.sets = Object.fromEntries(sets.map(s => [s.name, { classic: tally(s.classic), enhanced: tally(s.enhanced) }]))
    assert.ok(snapshot.scored.length && engine.used.pairs, 'No question reached the engine')
  }
  const baseline = name => JSON.parse(readFileSync(new URL('./eval/' + name, import.meta.url), 'utf8'))
  const diff = !values.check ? null
    : engine ? compareEnhanced(baseline('baseline-enhanced.json'), snapshot, baseline('baseline.json'))
      : compare(baseline('baseline.json'), snapshot)

  if (values.review) console.log(JSON.stringify(reviewForm(turns), null, 2))
  else if (values.ratings) console.log(JSON.stringify(scoreReview(JSON.parse(readFileSync(values.ratings, 'utf8')), turns), null, 2))
  else if (values.snapshot) console.log(JSON.stringify(snapshot, null, 2))
  else if (values.json) console.log(JSON.stringify({ summary, turns, ...(sets ? { sets } : {}), diff }, null, 2))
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
    if (sets) {
      console.log('\n真实引擎打分 ' + engine.used.requests + ' 次（embed ' + engine.used.embedded + ' 次）、' + engine.used.pairs + ' 条笔记，其中以上对话 ' + snapshot.scored.length + ' 轮')
      console.log('\n独立首句题集（经典 → 增强）')
      for (const [name, { classic: c, enhanced: e }] of Object.entries(snapshot.sets)) {
        console.log('  ' + name + '  命中 ' + c.hits + ' → ' + e.hits + '/' + c.wanted + '，仅目标 ' + c.clean + ' → ' + e.clean +
          '，只给错的 ' + c.wrong + ' → ' + e.wrong + '，误提示 ' + c.noise + ' → ' + e.noise + '/' + c.quiet +
          '，附对摘要 ' + c.rightSummary + ' → ' + e.rightSummary + (e.due ? '（应附 ' + (c.due - c.lost.length) + ' → ' + (e.due - e.lost.length) + '/' + e.due + '）' : '') +
          '，误附摘要 ' + c.wrongSummary + ' → ' + e.wrongSummary)
      }
      if (values.errors) for (const s of sets) {
        for (const r of s.enhanced.filter(r => r.target ? !r.ids.includes(r.target) : r.ids.length)) {
          console.log(s.name, r.kind, r.text, '预期', r.target ?? '静默', '得到', r.ids.join(',') || '静默')
        }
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
await engine?.close()
