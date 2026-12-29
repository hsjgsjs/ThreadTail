// How often an older session is found when it is asked about in other words.
// Uses the fixed synthetic summaries in recall-notes.json. No external model access.
//   node dev/recall.mjs A|B|C|all [plugin folder]
// A and B were used to settle the matching; C was written before and only looked at afterwards.
import { NOW, rows, APART, said, corpus as makeCorpus } from './recall-data.mjs'
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const start = { seen: [], forgotten: [], spent: { day: '', count: 0 }, projects: { shop: 'shop' }, filled: ['shop'], checked: NOW, trouble: '' }
const settings = { keepDays: 30, keepCount: 100, dailyLimit: 200 }
const session = (id, title) => ({ id, title, projectKey: 'shop', origin: 'user', lastTurn: null })
if (!['all', 'A', 'B', 'C'].includes(process.argv[2])) {
  throw new Error('Usage: node dev/recall.mjs A|B|C|all [plugin folder]')
}

const folder = path.resolve(process.argv.slice(3).find(s => !s.startsWith('--')) ?? path.resolve(import.meta.dirname, '../plugin'))
// Complementary masks simulate projects where only half of the old notes have keywords.
const parity = process.argv.includes('--even') ? 0 : process.argv.includes('--odd') ? 1 : null
const corpus = how => makeCorpus(how, parity)
const run = async (text, how) => {
  const notes = corpus(how)
  const plugin = loadPlugin(folder, { now: NOW, settings: { ...settings, onlyRelated: process.argv.includes('--strict') }, storage: { state: { ...start, notes: Object.fromEntries(notes.map((note) => [note.id, note])) } }, sessions: notes.map(({ id, title }) => session(id, title)) })
  const got = await plugin.hook('session.beforeSend', { sessionId: 'q', session: session('q', null), text })
  const hint = got?.attach[0].text ?? ''
  const ids = [...hint.matchAll(/id: (\w+)/g)].map(([, id]) => id)
  const summaries = ids.filter((id) => said[id]?.summary && hint.includes(said[id].summary))
  return { ids, summaries, chars: Array.from(hint).length }
}
const exporting = process.argv.includes('--cases')
for (const how of exporting ? ['words'] : ['titles', 'summary', 'words']) {
  const asked = rows.filter(({ set }) => process.argv[2] === 'all' || set === process.argv[2])
  const got = await Promise.all(asked.map(async (row) => ({ ...row, ...await run(row.query, how) })))
  const missed = got.filter(({ id, ids }) => !ids.includes(id))
  const apart = await Promise.all(APART.map((text) => run(text, how)))
  if (exporting) {
    const queries = [
      ...got.map(({ query: text, id: target, ids }) => ({ text, target, ids, kind: 'target' })),
      ...apart.map(({ ids }, i) => ({ text: APART[i], kind: 'fresh', ids })),
    ]
    console.log(JSON.stringify({ notes: corpus(how), queries }))
    continue
  }
  const unrelated = apart.flatMap(({ ids }) => ids).filter((id) => !id.startsWith('n'))
  const wrongDetails = apart.flatMap(({ summaries }) => summaries)
  console.log(`${how.padEnd(8)} found ${got.length - missed.length}/${got.length} | unrelated prompts: ${apart.length}, with hints: ${apart.filter(({ chars }) => chars).length}, old IDs: ${unrelated.length}, summaries: ${wrongDetails.length}, total hint chars: ${apart.reduce((n, { chars }) => n + chars, 0)}`)
  if (how === 'words') for (const { title, query, id, ids } of missed) console.log(`  missed ${title} <- ${query}\n         ${said[id].words}\n         got ${ids}`)
}
