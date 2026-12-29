// New chats while the engine is cold, on the clock of the plugin test host. The scores come from the caller:
// recorded ones in test/quality-cold.test.mjs, the real worker in node dev/eval.mjs --enhanced --quality.
// ./cold-open.mjs checks the same in Kettu's own host with the real process.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { NOW } from '../recall-data.mjs'

/** Kettu rejects an answer after 500 ms. Leave some of it for the way there and back. */
export const LIMIT_MS = 500 - 60
const HOUR = 3_600_000

/** What a message is charged for, measured on Linux arm64 and rounded up. The worker, with two threads, is
 * ready in 12 ms, takes 2 ms for a question and 58, 195, 365 ms for 30 unseen notes of 40, 200, 350 characters.
 * The script's own first pass over as many notes takes 32 ms in Kettu's QuickJS, or 130 ms when all fields are
 * full, and 8 or 20 ms later (dev/host-check.mjs). It runs while the worker starts, and nothing is sent before
 * it is done, so the longer of the two counts. To drop a text takes the worker as long as to encode a very long
 * one, 15 ms, since it overwrites what it leaves. `chars` is how long a stored note is: 185 on average with a
 * summary and keywords, 350 at the limit of all fields. The notes here are shorter, so each is charged in
 * proportion to their average.
 * @param {number} speed 1 for this computer, 4 for one that is four times slower
 * @param {number} chars @param {number} [startMs] Until the worker is ready. */
export const work = (speed, chars, startMs = 20) => ({
  startMs: Math.max(startMs, speed * (chars > 200 ? 130 : 35)),
  queryMs: speed * (3 + (chars > 200 ? 20 : 8)),
  forgetMs: speed * 15,
  docMs: (/** @type {string} */ doc) => speed * (1 + 0.032 * chars * doc.length / average),
})

// Exactly the default 30 notes of one project, written as another benchmark.
const cases = JSON.parse(execFileSync(process.execPath, [path.join(import.meta.dirname, '../paraphrases.mjs'), '--cases'], { encoding: 'utf8' }))
export const notes = cases.notes.map((n, i) => ({ ...n, project: 'shop', words: '', at: NOW - (i + 1) * HOUR }))
export const queries = cases.queries.filter(q => q.target)
const average = notes.reduce((sum, n) => sum + n.title.length + n.summary.length + 1, 0) / notes.length

// Of the questions that classic matching leaves unanswered, three that the real model puts well ahead of all
// other notes, by 0.11 to 0.13. None is about a note that makes room at the limit.
export const PROBES = ['开会时对方总听到他自己说的话', '换新机了怎么把联系人都搬过去', '硬盘突然满了怎么找谁占的']
  .map(text => /** @type {{ text: string, target: string }} */ (queries.find(q => q.text === text)))

const session = (id, title = null) => ({ id, title, projectKey: 'shop', origin: 'user', lastTurn: null })
const turns = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }

/** @param {(options: any) => any} load Loads the native plugin into the test host.
 * @param {(q: string, docs: string[], text: string) => number[] | Promise<number[]>} score
 * @param {{ localMode?: string, cost?: ReturnType<typeof work>, silent?: boolean, drops?: 'never' | 'yes' | 'miscounts' | 'mute' }} [options]
 *   `drops`: how the engine takes a request to forget a text, as in ./ledger.mjs. An older one never does. It
 *   gives no count with its scores and answers null. The last two can, but do not, and say so wrongly or not at all. */
function host(load, score, { localMode = 'on', cost = work(1, 185), silent = false, drops = 'never' } = {}) {
  let free = 0, due = [], answered = 0, encoded = 0, asking = ''
  /** What the running process has in its cache. @type {Set<string>} */
  const held = new Set()
  const p = load({
    now: NOW,
    storage: { state: { projects: { shop: 'shop' }, localMode, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
    sessions: notes.map(n => session(n.id, n.title)),
    nativeStart(native) {
      held.clear()
      free = p.clock.now + cost.startMs
      due = [{ at: free, tell: () => native.say({ ready: true }) }]
    },
    nativeSend({ id, q, docs, forget }, native) {
      free = Math.max(free, p.clock.now)
      if (Array.isArray(forget) && drops !== 'never') {
        free += forget.length ? cost.forgetMs : 0
        const known = forget.filter(text => held.has(text))
        if (drops === 'yes') for (const text of known) held.delete(text)
        const reply = { id, forgot: known.length, cached: held.size }
        if (drops !== 'mute') due.push({ at: free, tell: () => native.say(reply) })
        return
      }
      if (typeof q !== 'string' || !Array.isArray(docs)) {
        due.push({ at: free, tell: () => native.say(null) })
        return
      }
      free += cost.queryMs
      for (const doc of docs) {
        if (held.has(doc)) continue
        free += cost.docMs(doc)
        encoded++
        held.add(doc)
      }
      const scores = score(q, docs, asking), count = drops === 'never' ? {} : { cached: held.size }
      if (!silent) due.push({ at: free, tell: async () => { answered++; await native.say({ id, scores: await scores, ...count }) } })
    },
  })
  async function step(ms) {
    for (const end = p.clock.now + ms; p.clock.now < end;) {
      await p.advance(Math.min(5, end - p.clock.now))
      for (const one of due.filter(d => d.at <= p.clock.now)) {
        due.splice(due.indexOf(one), 1)
        // One that was stopped meanwhile says nothing more.
        if (p.native.running) await one.tell()
      }
      await turns()
    }
  }
  const asked = () => p.native.sent.filter(m => typeof m.q === 'string')
  let serial = 0
  return {
    p, step,
    /** The chat is created and its first message sent in the same moment, as in Kettu. */
    async open(text) {
      asking = text
      const chat = session('new' + ++serial), from = p.clock.now, before = asked().length, known = answered, had = encoded
      let reply
      void p.emit('session.created', { session: chat })
      p.hook('session.beforeSend', { sessionId: chat.id, session: chat, text }).then(r => { reply = { r } })
      await turns()
      while (!reply && p.clock.now - from < 1000) await step(5)
      const hint = reply?.r?.attach?.[0]?.text ?? ''
      return {
        hint, ids: [...hint.matchAll(/id: (\w+)/g)].map(m => m[1]), ms: p.clock.now - from,
        sent: asked().slice(before), scored: answered > known, encoded: encoded - had,
      }
    },
    /** The chat's first turn ends, and at the limit the oldest note makes room for it. Returns the titles that went. */
    async finish() {
      const stored = () => p.storage.get('state')?.notes ?? Object.fromEntries(notes.map(n => [n.id, n]))
      const before = Object.values(stored()), id = 'new' + serial
      await p.emit('session.turnEnded', { session: session(id, '随手一聊 ' + id), outcome: 'completed', durationMs: 1000 })
      await step(500)
      return before.filter(n => !stored()[n.id]).map(n => n.title)
    },
    holds: title => p.native.running && [...held].some(text => text.startsWith(title)),
  }
}

/** Three chats in a row, each created and asked in one moment.
 * @param {Parameters<typeof host>[0]} load @param {Parameters<typeof host>[1]} score
 * @returns {Promise<{ failures: string[], lines: string[] }>} */
export async function checkColdChats(load, score) {
  const failures = [], lines = []
  const classic = host(load, score, { localMode: 'off' })
  const plain = []
  for (const { text, target } of PROBES) {
    const { ids, hint } = await classic.open(text)
    // Else a hit below would say nothing about the engine.
    if (ids.includes(target)) failures.push(`经典模式也能找到「${text}」，请换题`)
    plain.push(hint)
  }
  if (classic.p.native.starts) failures.push('经典模式启动了引擎')

  // `full`: each chat ends before the next, so the project stays at its limit and loses its oldest note each time.
  // `drops: 'yes'` then has to be made use of: one process, and only the last chat's note to encode.
  for (const { name, gap = 2000, cost, full, silent, drops, send, adopt } of [
    { name: '三场紧接', gap: 0, send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '间隔两秒', send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '满额，引擎不能按条清除', full: true, send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '满额，引擎能按条清除', full: true, drops: 'yes', send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '满额且字段写满，引擎能按条清除', full: true, drops: 'yes', cost: work(1, 350), send: [0, 1, 2], adopt: [1, 2] },
    { name: '满额，引擎没清却照常应答', full: true, drops: 'miscounts', send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '满额，引擎不回应清除', full: true, drops: 'mute', send: [0, 1, 2], adopt: [0, 1, 2] },
    { name: '四倍慢的电脑', cost: work(4, 185, 80), send: [0, 1, 2], adopt: [1, 2] },
    { name: '引擎不再回答', silent: true, send: [0], adopt: [] },
  ]) {
    const chat = host(load, score, { cost, silent, drops }), gone = [], seen = []
    const wrong = text => failures.push(name + '：' + text)
    for (const [i, { text, target }] of PROBES.entries()) {
      const { ids, hint, ms, sent, scored, encoded } = await chat.open(text)
      // Adopted means that this very message was scored, not merely that the right note came up.
      const adopted = scored && ids[0] === target
      seen.push(`${i + 1} ${adopted ? '采纳' : '经典'}${sent.length ? '' : '（未送引擎）'} ${ms} ms`)
      if (ms > LIMIT_MS) wrong(`第 ${i + 1} 场用了 ${ms} ms，超过 ${LIMIT_MS} ms`)
      if (!adopted && hint !== plain[i]) wrong(`第 ${i + 1} 场既不是增强结果，也不是经典结果`)
      if (send.includes(i) && !sent.length) wrong(`第 ${i + 1} 场没有送引擎打分`)
      if (adopt.includes(i) && !adopted) wrong(`第 ${i + 1} 场没有采纳增强结果`)
      if (gone.some(old => hint.includes(old) || sent.some(m => m.docs.some(d => d.startsWith(old))))) wrong('已淘汰的笔记又被使用')
      if (full) {
        // A turn takes a while. By its end the engine has answered even what came too late for the message.
        await chat.step(3000)
        const left = await chat.finish()
        if (left.length !== 1) wrong(`应淘汰一条笔记，实际 ${left.length} 条`)
        gone.push(...left)
        // An engine that does not answer is given a moment before it has to be ended.
        if (drops === 'mute') await chat.step(1000)
        if (gone.some(chat.holds)) wrong('淘汰后，运行中的进程仍保留旧笔记')
        if (drops === 'yes' && i && encoded > 1) wrong(`第 ${i + 1} 场重新编码了 ${encoded} 条，应只有上一场的新笔记`)
      }
      if (gap) await chat.step(gap)
    }
    if (drops === 'yes' && chat.p.native.starts !== 1) wrong(`引擎能按条清除，却启动了 ${chat.p.native.starts} 次`)
    if (silent) await chat.step(15_000)
    else await chat.p.advance(6 * 60_000)
    if (chat.p.native.running) wrong(silent ? '失去响应的进程没有结束' : '空闲后进程没有退出')
    lines.push(name + '  ' + seen.join('，'))
  }
  return { failures, lines }
}
