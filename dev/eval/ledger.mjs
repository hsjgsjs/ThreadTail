// Follows what a worker holds from what goes over its line, and later puts its word to the test.
//   {"id":1,"q":"…","docs":["…"]}  →  {"id":1,"scores":[…],"cached":n}
//   {"id":2,"forget":["…"]}        →  {"id":2,"forgot":n,"cached":n}
// An engine without the second message has no `cached` either, and answers null to what it does not know.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'

const MAX_CACHED = 256

/** One for each process. It only listens: nothing is ever sent for it to the worker that is checked. */
export class Ledger {
  /** Every line the process was sent. @type {string[]} */
  lines = []
  /** Texts it may hold: sent, and not confirmed to be gone. @type {Set<string>} */
  held = new Set()
  /** Texts it confirmed to have dropped and was not sent again. @type {Set<string>} */
  dropped = new Set()
  /** Whether it can drop single texts, once its first scores have told. @type {boolean | null} */
  able = null
  /** Answers that do not fit what was sent. @type {string[]} */
  faults = []
  /** What its cache has to contain, the least recently used first. @type {Set<string>} */
  #cache = new Set()

  /** Notes a request, which the worker handles in order.
   * @param {string} line @returns {{ fresh: string[], gone: string[], answer: (reply: any) => boolean }} The texts it
   *   has to encode or drop, and what takes its reply. That tells whether the reply is a proper one. */
  ask(line) {
    const request = JSON.parse(line)
    this.lines.push(line)
    if (Array.isArray(request.embed)) {
      // cold-open issues foreground requests only. The query comes first.
      return { fresh: request.embed.slice(1), gone: [], answer: reply => {
        const valid = reply?.id === request.id && Array.isArray(reply.vecs) &&
          reply.vecs.length === request.embed.length && reply.vecs.every(v => typeof v === 'string' && v.length === 1368)
        if (!valid) this.faults.push('向量响应与请求不符')
        return valid
      } }
    }
    if (typeof request.q === 'string' && Array.isArray(request.docs)) {
      const fresh = []
      for (const text of request.docs) {
        if (!this.#cache.delete(text)) {
          fresh.push(text)
          if (this.#cache.size >= MAX_CACHED) this.#cache.delete([...this.#cache][0])
        }
        this.#cache.add(text)
        this.held.add(text)
        this.dropped.delete(text)
      }
      const cached = this.#cache.size
      return { fresh, gone: [], answer: reply => {
        if (reply?.id !== request.id || !Array.isArray(reply.scores) || reply.scores.length !== request.docs.length) return false
        this.able = 'cached' in reply
        if (this.able && reply.cached !== cached) this.faults.push(`打分后应缓存 ${cached} 条，引擎说 ${reply.cached} 条`)
        return true
      } }
    }
    if (Array.isArray(request.forget)) {
      const gone = request.forget.filter(text => this.#cache.delete(text)), cached = this.#cache.size
      return { fresh: [], gone, answer: reply => {
        // The same id is not enough. Both numbers have to be those of what was really sent.
        if (!reply || reply.id !== request.id || reply.forgot !== gone.length || reply.cached !== cached) return false
        // Not one that was sent again meanwhile.
        for (const text of gone) if (!this.#cache.has(text)) {
          this.held.delete(text)
          this.dropped.add(text)
        }
        return true
      } }
    }
    return { fresh: [], gone: [], answer: () => false }
  }
}

/** Sends a fresh process of the same engine all that the first one was sent, which brings it to the same cache.
 * Then it asks about each text that is said to be gone. One that is really gone has to be encoded again. That
 * raises the count by one, and takes a multiple of the time of a cached one.
 * @param {string} file @param {Ledger} ledger @param {string[]} gone
 * @returns {Promise<{ ratio: number, counted: boolean }[]>} */
async function replay(file, ledger, gone) {
  const child = spawn(file, [], { cwd: path.dirname(file), stdio: ['pipe', 'pipe', 'ignore'], env: {} })
  const waiting = [], guard = setTimeout(() => child.kill('SIGKILL'), 30_000)
  createInterface({ input: child.stdout }).on('line', line => waiting.shift()?.(JSON.parse(line)))
  const ended = new Promise(resolve => child.on('close', resolve))
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  const next = () => Promise.race([new Promise(resolve => waiting.push(resolve)), ended.then(() => { throw Error('The replayed engine ended') })])
  const send = line => { const reply = next(); child.stdin.write(line + '\n'); return reply }
  try {
    await next()
    let cached = 0
    for (const line of ledger.lines) cached = (await send(line))?.cached ?? cached
    const found = []
    for (const text of gone) {
      const probe = JSON.stringify({ id: 1, q: '查', docs: [text] })
      const time = async () => { const from = performance.now(), reply = await send(probe); return { ms: performance.now() - from, reply } }
      const first = await time(), later = []
      for (let i = 0; i < 3; i++) later.push((await time()).ms)
      found.push({ ratio: first.ms / later.sort((a, b) => a - b)[1], counted: first.reply?.cached === cached + 1 })
      cached = first.reply?.cached
    }
    return found
  } finally {
    clearTimeout(guard)
    child.stdin.end()
    await ended
  }
}

/** Whether the texts a worker confirmed to have dropped are really gone, by its count after a replay. `ratios` are
 * the times it took to encode them again, over those of a cached text, for `truthful`.
 * @param {string} file @param {Ledger} ledger @returns {Promise<{ faults: string[], ratios: number[] }>} */
export async function audit(file, ledger) {
  const gone = [...ledger.dropped]
  if (!gone.length) return { faults: [], ratios: [] }
  const found = [...await replay(file, ledger, gone), ...await replay(file, ledger, gone)]
  const kept = new Set(found.map((one, i) => one.counted ? -1 : i % gone.length).filter(i => i >= 0)).size
  return { faults: kept ? [`引擎确认清除了 ${gone.length} 条，重放后有 ${kept} 条仍计在缓存里`] : [], ratios: found.map(one => one.ratio) }
}

/** Whether the count can be believed at all. An engine may say what it likes, but it cannot encode a text in no
 * time. The ratio is about 3 for a text that is gone and 1 for one that is still there. On a busy computer a
 * single one means little, so this takes all of them together. @param {number[]} ratios */
export const truthful = ratios => ratios.filter(x => x < 1.6).length * 3 <= ratios.length
