import assert from 'node:assert/strict'

// A selection says which sources would help. It need not be a ranked list
// or a requirement to send them all. Keep partial coverage, exact agreement
// and unwanted disclosures separate. null means skipped, {} means silence.
export function scoreChoices({ ids, details, cues = [] }, choices) {
  if (choices == null) return null
  const wanted = Object.keys(choices)
  assert.ok(Object.values(choices).every(v => ['title', 'cue', 'summary', 'either'].includes(v)))
  assert.equal(new Set(ids).size, ids.length, 'duplicate attachment')
  assert.ok([...details, ...cues].every(id => ids.includes(id)), 'detail without source')
  assert.ok(cues.every(id => !details.includes(id)), 'source with both a cue and a summary')
  const form = id => details.includes(id) ? 'summary' : cues.includes(id) ? 'cue' : 'title'
  const hits = ids.filter(id => wanted.includes(id))
  const extra = ids.filter(id => !wanted.includes(id))
  const missing = wanted.filter(id => !ids.includes(id))
  const mismatch = hits.filter(id => choices[id] !== 'either' && choices[id] !== form(id))
  const over = [...extra, ...mismatch].filter(id => form(id) === 'summary' ||
    (form(id) === 'cue' && (extra.includes(id) || choices[id] === 'title')))
  const quiet = !wanted.length
  const exact = !missing.length && !extra.length
  return { quiet, hits, extra, missing, mismatch, over,
    cleanHit: hits.length > 0 && !extra.length, interrupted: quiet && ids.length > 0,
    exact, complete: exact && !mismatch.length }
}

// Score only the evidence delivered to the model. Never infer use from a tool name
// in the instructions, or credit a correct ID for a different source's summary.
export function scoreTurn(turn, hint, notes, seen) {
  const { key, target } = turn
  const ids = [...hint.matchAll(/\bid:\s*([\w-]+)/g)].map(m => m[1])
  const has = id => notes.some(n => n.id === id)
  assert.ok(target === null || has(target), key + ': invalid target')
  assert.ok(!hint || ids.length, key + ': unrecognized attachment format')
  assert.ok(ids.every(has), key + ': unknown source')
  const details = notes.filter(n => n.summary && hint.includes(n.summary)).map(n => n.id)
  const hit = target !== null && ids.includes(target)
  const first = hit && ids[0] === target
  const detail = hit && details.includes(target)
  const wrongDetails = details.filter(id => id !== target)
  const extra = ids.filter(id => id !== target)
  // A newly requested correct source is allowed to reappear. Count repeated
  // unwanted sources separately from interruptions by different old chats.
  const repeated = extra.filter(id => seen.has(id))
  const missedAfterHint = !!target && !hit && seen.has(target)
  for (const id of ids) seen.add(id)
  const noise = !target && !!hint
  const errors = []
  if (noise) errors.push('noise')
  if (extra.length > 1) errors.push('multipleUnrelated')
  if (target && !hit) errors.push('miss')
  if (target && !first) errors.push('notFirst')
  if (target && !detail) errors.push('noSummary')
  if (target && extra.length) errors.push('extra')
  if (repeated.length) errors.push('repeat')
  for (const id of wrongDetails) errors.push('wrongSummary/' + id)
  return { ...turn, ids, details, first, hit, detail, extra, wrongDetails, noise, repeated, missedAfterHint, errors,
    chars: Array.from(hint).length, hint }
}

const count = (items, predicate) => items.filter(predicate).length
export function metrics(turns) {
  const wanted = turns.filter(t => t.target)
  const quiet = turns.filter(t => !t.target)
  const interruptions = new Map()
  for (const t of quiet) interruptions.set(t.chat, (interruptions.get(t.chat) ?? 0) + Number(t.noise))
  const byChat = [...interruptions.values()]
  return {
    turns: turns.length, wanted: wanted.length, hits: count(wanted, t => t.hit),
    first: count(wanted, t => t.first), clean: count(wanted, t => t.hit && !t.extra.length && !t.wrongDetails.length),
    withSummary: count(wanted, t => t.detail), wrongSummary: count(turns, t => t.wrongDetails.length),
    quiet: quiet.length, noise: count(quiet, t => t.noise), repeat: count(turns, t => t.repeated.length),
    missedAfterHint: count(wanted, t => t.missedAfterHint),
    chatsWithQuietTurns: byChat.length, disturbed: count(byChat, n => n > 0), disturbedTwice: count(byChat, n => n >= 2),
    chars: turns.reduce((sum, t) => sum + t.chars, 0),
  }
}

// The first messages that name one old chat by its title or restate its problem, where its summary is due. A
// summary is asked for here only. See the note on ambiguous matches below.
const SUMMARY_DUE = new Set(['switch-after-hit', 'no-repeat', 'decision', 'stock', 'pipeline'].map(chat => `dialogue/${chat}/1`))

// Per-turn checks prevent fixing one case from concealing a regression in another.
// Vague retrieval probes are diagnostic. A missing summary alone is not a failure:
// ambiguous matches should not be rewarded for disclosing more information.
export function gates(turns) {
  const failures = []
  for (const t of turns) {
    if (SUMMARY_DUE.has(t.key) && !t.detail) failures.push(t.key + '/summaryLost')
    for (const error of t.errors) {
      if (error === 'noSummary') continue
      if (t.suite === 'probe' && t.target && !error.startsWith('wrongSummary/')) continue
      failures.push(t.key + '/' + error)
    }
  }
  return failures.sort()
}

export function compare(base, current) {
  assert.equal(current.cases, base.cases, 'Scenario inputs changed. Review labels and baseline together.')
  const before = new Set(base.failures), after = new Set(current.failures)
  const changes = []
  for (const [name, suite] of Object.entries(current.totals)) {
    const previous = base.totals[name]
    for (const [label, scores] of Object.entries(suite.byGroup)) {
      for (const [metric, value] of Object.entries(scores)) {
        const old = previous.byGroup[label][metric]
        if (old !== value) changes.push({ label, metric, old, value })
      }
    }
  }
  const regressions = current.failures.filter(key => !before.has(key))
  // Classic probe matching is deterministic pure JS, so any drop in first-turn recall is a regression.
  if (!('scored' in current) && current.totals.probe?.byGroup?.['首句换说法'] && base.totals.probe?.byGroup?.['首句换说法']) {
    const probe = current.totals.probe.byGroup['首句换说法'], prev = base.totals.probe.byGroup['首句换说法']
    for (const metric of ['hits', 'first', 'clean']) {
      if (probe[metric] < prev[metric]) regressions.push('probe/' + metric + ' ' + prev[metric] + ' → ' + probe[metric])
    }
  }
  return {
    changes,
    regressions,
    fixed: base.failures.filter(key => !after.has(key)),
  }
}

// The same INT8 model rounds a little differently on another processor. Totals over many questions may
// move by this much. Single conversations, wrong summaries and literal references may not.
const SLACK = 2

/** The enhanced mode must keep its own level, add no fault to the conversations that the classic mode
 * does not have, and really use the engine wherever it did before.
 * @param {any} base @param {any} current @param {any} classic Baseline of the classic mode. */
export function compareEnhanced(base, current, classic) {
  const diff = compare(base, current)
  assert.equal(current.cases, classic.cases, 'Compare both modes on the same scenarios')
  assert.equal(current.setCases, base.setCases, 'Independent set inputs changed. Review labels and baseline together.')
  const known = new Set(classic.failures), scored = new Set(current.scored)
  const regressions = new Set(diff.regressions)
  for (const key of current.failures) if (!known.has(key)) regressions.add(key + ' (not in classic mode)')
  for (const key of base.scored) if (!scored.has(key)) regressions.add(key + '/notScored')
  const probe = current.totals.probe.byGroup['首句换说法'], before = base.totals.probe.byGroup['首句换说法']
  for (const metric of ['hits', 'first', 'clean']) {
    if (probe[metric] < before[metric] - SLACK) regressions.add('probe/' + metric + ' ' + before[metric] + ' → ' + probe[metric])
  }
  assert.deepEqual(Object.keys(current.sets), Object.keys(base.sets), 'Question sets changed. Review the enhanced baseline.')
  for (const [name, { classic: plain, enhanced: now }] of Object.entries(current.sets)) {
    const was = base.sets[name].enhanced
    const wasClassic = base.sets[name].classic
    assert.deepEqual([now.wanted, now.quiet], [was.wanted, was.quiet], name + ': questions changed')
    assert.deepEqual([plain.wanted, plain.quiet], [wasClassic.wanted, wasClassic.quiet], name + ': classic questions changed')
    const worse = (metric, limit) => { if (now[metric] > limit) regressions.add(name + '/' + metric + ' ' + was[metric] + ' → ' + now[metric]) }
    for (const metric of ['hits', 'clean']) {
      if (now[metric] < was[metric] - SLACK) regressions.add(name + '/' + metric + ' ' + was[metric] + ' → ' + now[metric])
      if (plain[metric] < wasClassic[metric]) regressions.add(name + '/classic/' + metric + ' ' + wasClassic[metric] + ' → ' + plain[metric])
    }
    // The classic control uses no INT8 scores. Preserve its gains even when
    // the enhanced reranker independently vetoes the same wrong pointer.
    for (const metric of ['noise', 'wrong', 'wrongSummary']) {
      if (plain[metric] > wasClassic[metric]) regressions.add(name + '/classic/' + metric + ' ' + wasClassic[metric] + ' → ' + plain[metric])
    }
    worse('noise', was.noise + SLACK)
    worse('wrong', was.wrong + SLACK)
    worse('wrongSummary', Math.min(was.wrongSummary, plain.wrongSummary))
    for (const [mode, { lost = [] }] of Object.entries({ classic: plain, enhanced: now })) {
      for (const text of lost) regressions.add(`${name}/${mode}/summaryLost ${text}`)
    }
  }
  return { ...diff, regressions: [...regressions] }
}
