import assert from 'node:assert/strict'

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

// Per-turn checks prevent fixing one case from concealing a regression in another.
// Vague retrieval probes are diagnostic. A missing summary alone is not a failure:
// ambiguous matches should not be rewarded for disclosing more information.
export function gates(turns) {
  const failures = []
  for (const t of turns) {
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
  return {
    changes,
    regressions: current.failures.filter(key => !before.has(key)),
    fixed: base.failures.filter(key => !after.has(key)),
  }
}
