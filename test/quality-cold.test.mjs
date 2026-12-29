import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { PROBES, checkColdChats, notes } from '../dev/eval/cold-chats.mjs'

const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const load = options => loadPluginFromSource(source, options)
const recorded = JSON.parse(readFileSync(new URL('../dev/eval/recorded.json', import.meta.url), 'utf8')).cold
/** What the real model gave, by the question the user typed. */
const score = (_, docs, text) => docs.map(doc => {
  const i = notes.findIndex(n => doc.startsWith(n.title))
  // The titles of the new chats themselves were not there to be recorded. They are about nothing.
  assert.ok(i >= 0 || doc.startsWith('随手一聊'), 'Unknown note: ' + doc)
  return i < 0 ? 0.3 : recorded[text][i] / 1000
})

test('new chats in a row get the engine’s answer in time, also at the limit, and removed notes leave the engine', async () => {
  const { failures } = await checkColdChats(load, score)
  assert.deepEqual(failures, [])
})

test('the cold check does not take a missing, useless or unread answer for the engine’s', async () => {
  const adopted = failures => failures.filter(f => f.includes('没有采纳增强结果')).length
  // All alike: nothing to adopt.
  assert.ok(adopted((await checkColdChats(load, (_, docs) => docs.map(() => 0.4))).failures) >= 8)
  // The right notes come up without any score: a plugin that guesses does not pass.
  const guess = options => {
    const p = load({ ...options, storage: { state: { ...options.storage.state, localMode: 'off' } } })
    const hook = p.hook.bind(p)
    p.hook = async (name, payload) => {
      const target = PROBES.find(q => q.text === payload.text)?.target
      return name === 'session.beforeSend' && options.storage.state.localMode === 'on'
        ? { attach: [{ title: '', text: `id: ${target}` }] } : hook(name, payload)
    }
    return p
  }
  const { failures } = await checkColdChats(guess, score)
  assert.ok(adopted(failures) >= 8)
  assert.ok(failures.some(f => f.includes('没有送引擎打分')))
})
