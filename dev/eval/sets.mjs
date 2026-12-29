// Single first messages from the other synthetic benchmarks, run in both modes. Totals only: these sets
// show what the enhanced mode gains and costs beyond the 36 older questions it was first measured with.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { holdout } from './holdout.mjs'

const DEV = path.resolve(import.meta.dirname, '..')
const cases = (...args) => {
  const { notes, queries } = JSON.parse(execFileSync(process.execPath, [path.join(DEV, args[0]), ...args.slice(1), '--cases'],
    { encoding: 'utf8', maxBuffer: 1 << 26 }))
  return {
    notes: notes.map(n => ({ ...n, project: 'shop' })),
    queries: queries.map(({ text, target, kind }) => ({ text, target: target ?? null, kind })),
  }
}
const bare = ({ notes, queries }) => ({ queries, notes: notes.map(n => ({ ...n, summary: '', words: '' })) })

// These name one matter by its own words and fit no other, so its summary is due. Both modes attached it to each
// when this was written. Weaker matches are not listed: a summary there is no merit. The one left out shares only
// a single word with its note.
const due = ({ notes, queries }) => ({ notes, queries: queries.map(q => ({ ...q,
  due: q.kind === 'literal' || (q.kind === 'asked' && q.text !== '前台在问短信怎么总是晚到') })) })

export function loadSets() {
  const everyday = cases('everyday.mjs'), paraphrases = cases('paraphrases.mjs'), titles = cases('title-recall.mjs')
  return Object.entries({
    'everyday': everyday, 'paraphrases': paraphrases, 'title-recall': titles,
    'everyday 仅标题': bare(everyday), 'paraphrases 仅标题': bare(paraphrases), 'title-recall 仅标题': bare(titles),
    '留出集': due(holdout), '留出集 仅标题': bare(holdout),
  }).map(([name, set]) => ({ name, ...set }))
}

/** `wrong` counts targets answered with other chats only, `noise` hints where silence was expected.
 * `rightSummary` is reported and never a goal by itself. `lost` names the due ones that went missing.
 * @param {{ text?: string, target: string | null, kind: string, due?: boolean, ids: string[], details: string[] }[]} rows */
export function tally(rows) {
  const count = test => rows.filter(test).length
  return {
    wanted: count(r => r.target), hits: count(r => r.target && r.ids.includes(r.target)),
    clean: count(r => r.target && r.ids.length === 1 && r.ids[0] === r.target),
    wrong: count(r => r.target && r.ids.length && !r.ids.includes(r.target)),
    quiet: count(r => !r.target), noise: count(r => !r.target && r.ids.length),
    wrongSummary: count(r => r.details.some(id => id !== r.target)),
    rightSummary: count(r => r.target && r.details.includes(r.target)),
    due: count(r => r.due), lost: rows.filter(r => r.due && !r.details.includes(/** @type {string} */ (r.target))).map(r => r.text),
  }
}
