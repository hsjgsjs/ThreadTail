import assert from 'node:assert/strict'
import { NOW } from '../recall-data.mjs'
import { scoreChoices } from './score.mjs'
import { dev, holdout } from './context-projects.mjs'

export function measureContext({ key, text, hint, ids, details, scored = false, later = false }, wanted) {
  const lines = new Map()
  for (const line of hint.split('\n')) {
    const id = line.match(/id: ([\w-]+)）$/)?.[1]
    if (id) lines.set(id, line)
  }
  assert.deepEqual([...lines.keys()], ids, key + ' attachment format')
  const cues = ids.filter(id => lines.get(id).includes('摘要提及：'))
  const targets = Object.keys(wanted)
  const score = scoreChoices({ ids, details, cues }, Object.fromEntries(targets.map(id => [id, 'either'])))
  const facts = targets.length > 0 && targets.every(id => wanted[id].every(f => lines.get(id)?.includes(f)))
  return { key, text, targets, ids, details, cues, later, scored, facts, hit: !!score.hits.length,
    clean: score.cleanHit, complete: !score.quiet && score.exact, noise: score.interrupted, wrongDetail: !!score.over.length }
}

export async function contextReport(split, replay) {
  assert.ok(['dev', 'holdout'].includes(split), 'Choose a context split')
  const projects = split === 'dev' ? dev : holdout
  const rows = []
  for (const [name, project] of Object.entries(projects)) {
    const notes = Object.entries(project.notes).map(([id, [title, summary]], i) => ({
      id, title, summary, project: 'shop', words: '', at: NOW - (i + 1) * 86_400_000, turn: 1, dirty: false, tries: 0,
    }))
    for (const [i, [text, wanted, later = false]] of project.questions.entries()) {
      for (const [id, facts] of Object.entries(wanted)) {
        assert.ok(facts.length && facts.every(f => f && project.notes[id]?.[1].includes(f)), name + '/' + id)
      }
      // A new host per question. Request opt-in details on later turns only.
      const [row] = await replay({ name, notes, settings: { followUpDetails: later } }, {
        id: i + 1, later, turns: [{ text, target: Object.keys(wanted)[0] ?? null }],
      })
      rows.push(measureContext(row, wanted))
    }
  }
  const count = field => rows.filter(r => r[field]).length
  const need = rows.filter(r => r.targets.length).length
  return { split, need, quiet: rows.length - need, hits: count('hit'), clean: count('clean'), complete: count('complete'),
    facts: count('facts'), noise: count('noise'), wrongDetail: count('wrongDetail'), scored: count('scored'), rows }
}

// Keep the original labels for reporting. The mixed opt-out ("别参考旧版报价")
// is a known miss. Silence there is tolerated. Any hint still has to pass the
// same source and fact checks. A miss elsewhere cannot be traded for this one.
export function contextRegressions({ split, rows }, enhanced) {
  assert.equal(split, 'dev')
  return rows.filter(row => {
    if (!row.targets.length) return row.noise
    if (row.key === 'expo/15/1' && !row.ids.length) return false
    if (!row.complete || row.wrongDetail) return true
    if (row.later && !enhanced) return !!(row.details.length || row.cues.length || row.scored)
    return !row.facts || (enhanced && !row.scored)
  })
}
