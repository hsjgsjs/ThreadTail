// First messages of new chats while the engine is still cold, in Kettu's own QuickJS host with the real
// worker. Run by dev/check-engine.mjs, or alone with its --cold flag.
//
// The scripts, the process and its scores are real. Only the clock is simulated: every timer of the host
// and the plugin waits for it, and script and worker are charged a fixed time for their work. The outcome
// therefore depends on what the plugin does with its time, never on how fast or busy this computer is.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { NOW } from '../recall-data.mjs'
import { LIMIT_MS, notes, queries, work } from './cold-chats.mjs'
import { Ledger, audit, truthful } from './ledger.mjs'

const HOUR = 3_600_000
const real = { setTimeout, clearTimeout, setImmediate, dateNow: Date.now, performanceNow: performance.now }

class Clock {
  now = NOW
  #due = new Map()
  #last = 0
  /** @param {number} at @param {(value?: any) => void} fire @param {Promise<any>} [answer] Awaited in real time first. */
  add(at, fire, answer) {
    const id = ++this.#last
    this.#due.set(id, { id, at: Math.max(at, this.now), fire, answer })
    return id
  }
  drop(id) { this.#due.delete(id) }
  has(id) { return this.#due.has(id) }
  next() { return [...this.#due.values()].sort((a, b) => a.at - b.at || a.id - b.id)[0] }
  install() {
    const clock = this
    const timer = (fire, ms = 0, ...args) => {
      const id = clock.add(clock.now + Math.max(1, Number(ms) || 0), () => fire(...args))
      return { id, ref() { return this }, unref() { return this } }
    }
    globalThis.setTimeout = /** @type {any} */ (timer)
    globalThis.clearTimeout = /** @type {any} */ (handle => { if (handle) clock.drop(handle.id) })
    Date.now = () => clock.now
    performance.now = () => clock.now
  }
  restore() {
    globalThis.setTimeout = real.setTimeout
    globalThis.clearTimeout = real.clearTimeout
    Date.now = real.dateNow
    performance.now = real.performanceNow
  }
}

// None of these may reach the worker or a hint, although all are newer than the notes above or next to them.
const OUTSIDE = '越界'
const outside = [
  ['old', { at: NOW - 15 * 24 * HOUR }], ['surplus', { at: NOW - 40 * HOUR }], ['surplus2', { at: NOW - 41 * HOUR }],
  ['elsewhere', { project: 'cafe', at: NOW - 1000 }], ['unticked', { project: 'attic', at: NOW - 1000 }],
  ['excluded', { at: NOW - 1000 }], ['forgotten', { at: NOW - 1000 }],
].map(([id, rest]) => ({ id: 'x' + id, title: OUTSIDE + '编译依赖下载', summary: OUTSIDE + '笔记本合盖耗电和下载超时的处理。', words: '',
  project: 'shop', turn: 1, dirty: false, tries: 0, .../** @type {object} */ (rest) }))

/** @param {any} host What dev/check-engine.mjs loaded: Kettu's modules, the package and the unpacked worker. */
function newHost(host) {
  const { PluginEnvironment, NativePrograms, nativeDomain, engine, contents, script, file, cwd } = host
  const id = contents.name
  // The defaults of the package. Only the choice on the home page was made.
  const settings = Object.fromEntries(contents.settings.filter(x => x.key).map(x => [x.key, x.default]))
  assert.deepEqual([settings.keepCount, settings.localModel], [30, 'ask'], 'Review this check against the new defaults')

  /** `steady`: a project that has been at its limit for long. Then nothing is left over that goes together with
   * the first note that has to make room.
   * @param {{ localMode?: 'on' | 'off', cost: ReturnType<typeof work>, hangs?: boolean, steady?: boolean, noCues?: boolean }} options */
  return async function start({ localMode = 'on', cost, hangs = false, steady = false, noCues = false }) {
    const clock = new Clock()
    const stored = [...notes, ...outside.filter(n => !steady || n.project === 'cafe')]
    const state = {
      projects: { shop: 'shop', cafe: 'cafe' }, localMode, notes: Object.fromEntries(stored.map(n => [n.id, n])),
      seen: [], links: [], muted: [], excluded: ['xexcluded'], forgotten: ['xforgotten'], filled: ['shop', 'cafe'],
    }
    const sessions = stored.map(n => ({ id: n.id, title: n.title, origin: 'user', projectKey: n.project, lastTurn: null, state: 'ready' }))
    const storage = new Map([['state', state]])
    const problems = [], requests = [], workers = []
    let busy = 0, serial = 0, scored = 0, encoded = 0, vm, saved = /** @type {any} */ (state)

    const attach = async (_, { file: target, cwd: folder }, out) => {
      if (running().length) problems.push('同时运行了两个进程')
      const child = spawn(target, [], { cwd: folder, stdio: 'pipe', env: {} })
      const worker = { child, killed: false, waiting: [], ledger: new Ledger(), free: clock.now + cost.startMs, timers: new Set() }
      workers.push(worker)
      let leaving = false
      const leave = () => { leaving = true; child.stdin.end() }
      // The worker answers in order: first that it is ready, then one line for each request.
      const expect = (at, heard, also = (/** @type {string | null} */ _line) => {}) => {
        const answer = new Promise(resolve => worker.waiting.push(resolve))
        if (!heard) return
        const tell = line => { also(line); if (line !== null) out.stdout(line + '\n') }
        const timer = clock.add(at, tell, answer)
        worker.timers.add(timer)
        // One that is asked to leave still finishes what it was given, and Kettu passes that on.
        void answer.then(line => {
          if (!leaving || !clock.has(timer)) return
          clock.drop(timer)
          tell(line)
        })
      }
      expect(worker.free, true)
      createInterface({ input: child.stdout }).on('line', line => worker.waiting.shift()?.(line))
      child.stdin.on('error', () => {})
      child.stderr.resume()
      const ended = new Promise(resolve => child.on('close', (code, signal) => {
        for (const timer of worker.timers) clock.drop(timer)
        for (const give of worker.waiting.splice(0)) give(null)
        resolve({ code, signal })
      }))
      child.on('error', error => problems.push(String(error)))
      return {
        pid: child.pid, ended, hold() {}, async end() { leave(); await ended },
        stdin: {
          get writable() { return child.stdin.writable },
          get writableLength() { return child.stdin.writableLength },
          end: leave,
          write(line) {
            const request = JSON.parse(line)
            requests.push(request)
            // Only listens. Whatever was sent to look into it would change the very cache that is checked.
            const { fresh, gone, answer } = worker.ledger.ask(String(line).trim())
            const asks = typeof request.q === 'string' || Array.isArray(request.embed)
            if (asks) encoded += fresh.length
            worker.free = Math.max(clock.now, worker.free) + (asks ? cost.queryMs : gone.length ? cost.forgetMs : 0) +
              fresh.reduce((sum, doc) => sum + cost.docMs(doc), 0)
            expect(worker.free, !hangs, reply => { if (answer(reply === null ? null : JSON.parse(reply)) && asks) scored++ })
            child.stdin.write(line)
          },
        },
      }
    }
    const running = () => workers.filter(({ child }) => child.exitCode === null && child.signalCode === null)
    const kill = async () => { for (const worker of running()) { worker.killed = true; worker.child.kill('SIGKILL') } }

    const native = new NativePrograms({
      programs: { attach, stopped: kill, dispose: kill },
      plugins: {
        installed: () => [{ id, revision: '1', start: contents.programs.start, script: true, bar: null }],
        ready: async () => ({ file, cwd, app: false }), firstStart: () => null, ran() {},
      },
      wake: async () => {}, loaded: () => true, loading: () => false,
      async deliver(_, event, payload) { vm.event(event, payload) },
      started() {}, changed() {},
      log(_, level, text) { if (level === 'error') problems.push(text) },
    })
    const domain = nativeDomain(() => ({ native }))

    /** Until no host call is open and the promises behind it have run. Real time, but nothing here is measured in it. */
    async function quiet() {
      const since = real.dateNow()
      for (let calm = 0; calm < 3;) {
        await new Promise(resolve => real.setImmediate(resolve))
        calm = busy ? 0 : calm + 1
        if (real.dateNow() - since > 30_000) throw Error('A host call never returned')
      }
    }
    /** Moves the clock from one due timer or answer to the next. @param {() => boolean} done @param {number} [until] */
    async function advance(done, until = Infinity) {
      for (;;) {
        await quiet()
        if (done()) return
        const next = clock.next()
        if (!next || next.at > until) {
          assert.notEqual(until, Infinity, 'Nothing is left to wait for')
          clock.now = until
          return
        }
        let guard
        const value = next.answer && await Promise.race([next.answer, new Promise((_, reject) => {
          guard = real.setTimeout(() => reject(Error('The worker did not answer')), 30_000)
        })])
        real.clearTimeout(guard)
        if (!clock.has(next.id)) continue
        clock.drop(next.id)
        clock.now = next.at
        next.fire(value)
      }
    }

    clock.install()
    try {
      vm = await PluginEnvironment.create({
        engine,
        onCrash: reason => problems.push('crash: ' + reason),
        log(level, text, source) { if (level === 'error' || (level === 'warn' && source !== 'host')) problems.push(text) },
        async callHost(name, args) {
          busy++
          try {
            switch (name) {
              case 'storage.get': return storage.get(args[0]) ?? null
              case 'storage.set':
                if (args[0] === 'state') saved = args[1]
                storage.set(args[0], args[1])
                return null
              case 'storage.delete': storage.delete(args[0]); return null
              case 'views.refresh': return null
              case 'settings.get': return noCues && args[0] === 'matchKeywords' ? false : settings[args[0]]
              case 'sessions.list': return { sessions: sessions.filter(s => !args[0]?.projectKey || s.projectKey === args[0].projectKey) }
              default:
                assert.ok(domain.calls[name], 'Unexpected host call ' + name)
                await domain.calls[name].run({ pluginId: id }, args)
                return null
            }
          } finally {
            busy--
          }
        },
      }, script)
      await domain.start(Promise.resolve())
      domain.loaded(id)
      native.revive(id)
      native.sync()
    } catch (error) {
      clock.restore()
      throw error
    }

    const questions = () => requests.filter(r => typeof r.q === 'string' || Array.isArray(r.embed))
    /** A new chat and its first message, one straight after the other, as Kettu sends them. */
    function begin(text) {
      const session = { id: 'chat' + ++serial, title: null, origin: 'user', projectKey: 'shop', lastTurn: null, state: 'ready' }
      const from = clock.now, before = questions().length, known = scored, had = encoded
      const chat = { session, settled: false, sent: 0, scored: false, encoded: 0, ms: 0, late: false, hint: '', ids: /** @type {string[]} */ ([]) }
      const finish = change => { Object.assign(chat, change, { settled: true, ms: clock.now - from, sent: questions().length - before, scored: scored > known, encoded: encoded - had }) }
      vm.event('session.created', { session })
      vm.hook('session.beforeSend', { sessionId: session.id, session, text }).then(({ answers, errors }) => {
        problems.push(...errors)
        const hint = answers[0]?.attach?.[0]?.text ?? ''
        finish({ hint, ids: [...hint.matchAll(/id: (\w+)/g)].map(m => m[1]) })
      }, error => {
        if (error.code !== 'timeout') problems.push(String(error))
        finish({ late: true })
      })
      return chat
    }
    return {
      requests, questions, workers, running, problems, begin,
      pass: ms => advance(() => false, clock.now + ms),
      until: advance,
      async open(text) {
        const chat = begin(text)
        await advance(() => chat.settled)
        return chat
      },
      /** The first turn of a chat ends. It becomes a note, and at the limit the oldest one goes.
       * @returns {Promise<string[]>} The ids of the notes that went. */
      async finish(chat) {
        const before = Object.keys(saved.notes)
        const session = { ...chat.session, title: '随手一聊 ' + chat.session.id, lastTurn: { endedAt: clock.now, outcome: 'completed', durationMs: 1000 } }
        sessions.unshift(session)
        vm.event('session.turnEnded', { session, outcome: 'completed', durationMs: 1000 })
        await advance(() => false, clock.now + 1000)
        return before.filter(id => !saved.notes[id])
      },
      /** Whether a process that still runs may have one of these notes, going by what it was sent and has
       * confirmed. Whether that confirmation is true is looked into later, by replaying it: see `audits`. */
      holds: titles => running().some(({ ledger }) => [...ledger.held].some(text => titles.some(title => text.includes(title)))),
      async act(action, rest) {
        let reply
        vm.hook('view.action', { view: 'home', action, ...rest, locale: 'zh-CN' }, 'call').then(r => { reply = r }, e => { reply = { errors: [String(e)] } })
        await advance(() => !!reply)
        assert.deepEqual(reply.errors, [], action)
      },
      async close() {
        try {
          await domain.dispose()
          await Promise.all(workers.map(({ child }) => child.exitCode === null && child.signalCode === null
            ? new Promise(resolve => child.once('close', resolve)) : null))
          vm.dispose()
        } finally {
          clock.restore()
        }
      },
    }
  }
}

/** Questions whose own chat only the engine finds, so that a hit can only be its doing, `shared` ones that both
 * modes find, and `last` about the oldest note, the first to go at the limit. Both answers are taken from this package: a new limit or wording does not break the check. */
async function choose(start) {
  const free = { ...work(0, 0, 0), docMs: () => 0 }
  const asked = queries.filter(q => q.target)
  const classic = await start({ localMode: 'off', cost: free }), warm = await start({ cost: free })
  try {
    await warm.open('随便开个头，先聊两句别的')
    await warm.pass(5000)
    const picked = [], shared = [], last = asked.find(q => q.target === notes.at(-1).id)
    // The last ones make room in the checks at the limit.
    const staying = new Set(notes.slice(0, 20).map(n => n.id))
    for (const { text, target } of asked) {
      if (!staying.has(target)) continue
      const plain = await classic.open(text), full = await warm.open(text)
      // Only answers that were scored can stand for the engine.
      if (!full.scored || full.ids[0] !== target) continue
      ;(plain.ids.includes(target) ? shared : picked).push({ text, target, classic: plain.hint })
    }
    assert.ok(!JSON.stringify(warm.requests).includes(OUTSIDE), '引擎收到了范围外的笔记')
    const oldest = await warm.open(last.text)
    assert.ok(oldest.scored && oldest.ids.includes(last.target), 'The question about the oldest note is no longer answered. Choose another.')
    assert.equal(classic.workers.length, 0, 'Classic mode started the worker')
    assert.deepEqual([...classic.problems, ...warm.problems], [])
    assert.ok(picked.length >= 3 && picked.length + shared.length >= 8, 'Too few questions tell the two modes apart. Choose others.')
    return { probes: picked, shared, last }
  } finally {
    await classic.close()
    await warm.close()
  }
}

/**
 * @param {any} host
 * @returns {Promise<string[]>} What failed, nothing if all is well.
 */
export async function coldOpen(host) {
  const start = newHost(host)
  const { probes, shared, last } = await choose(start)
  const title = id => notes.find(n => n.id === id)?.title
  const failures = []
  /** @type {{ name: string, ledger: Ledger }[]} */
  const audits = []
  console.log(`\n冷开场：默认设置，${notes.length} 条笔记，新会话创建后立即发首句（可区分两种模式的题 ${probes.length} 道）`)

  /** @param {string} name @param {any} plugin @param {any[]} chats */
  function common(name, plugin, chats) {
    const wrong = text => failures.push(name + '：' + text)
    for (const [i, c] of chats.entries()) {
      if (c.late || c.ms > LIMIT_MS) wrong(`第 ${i + 1} 场用了 ${c.ms} ms，超过 ${LIMIT_MS} ms`)
      // Without the engine's answer the classic one goes out unchanged. A mix of both is a fault.
      if (!c.adopted && !c.late && c.hint !== c.probe.classic) wrong(`第 ${i + 1} 场既不是增强结果，也不是经典结果：${c.ids}`)
    }
    if (plugin.requests.some(({ docs = [], q = '', embed = [] }) => docs.length > notes.length || embed.length > notes.length + 1 || JSON.stringify([q, docs, embed]).includes(OUTSIDE))) {
      wrong('引擎收到了范围外的笔记')
    }
    if (chats.some(c => c.hint.includes(OUTSIDE))) wrong('线索里有范围外的笔记')
    for (const text of plugin.problems) wrong(text)
    followUp(name, plugin, wrong)
    return wrong
  }
  /** What the engine counted has to fit what it was sent, and what it said to have dropped is looked into. */
  function followUp(name, plugin, wrong) {
    for (const { ledger } of plugin.workers) {
      for (const fault of ledger.faults) wrong(fault)
      if (ledger.dropped.size) audits.push({ name, ledger })
    }
  }
  async function series(name, plugin, count, gap, full, steady) {
    const chats = [], gone = new Set()
    for (let i = 0; i < count; i++) {
      // Never one twice. The second chat would rightly find the first one, which asked the same.
      const probe = [...probes, ...shared][i]
      const known = plugin.questions().length
      const chat = await plugin.open(probe.text)
      chats.push(Object.assign(chat, { probe, adopted: chat.scored && chat.ids[0] === probe.target }))
      const outgoing = plugin.questions().slice(known)
      if (i && steady && outgoing.some(r => r.embed?.slice(1).some(t => !t.startsWith('随手一聊 chat')))) {
        failures.push(name + '：重复编码了仍有效的正式笔记')
      }
      const sent = JSON.stringify(outgoing)
      for (const id of gone) if (sent.includes(title(id)) || chat.ids.includes(id)) failures.push(`${name}：已淘汰的 ${id} 又被使用`)
      if (full) {
        await plugin.pass(20_000)
        const left = (await plugin.finish(chat)).filter(title)
        if (steady ? left.length !== 1 : !left.length) failures.push(`${name}：应淘汰一条最旧的笔记，实际 ${left.length} 条`)
        for (const id of left) gone.add(id)
        // Either way is safe: the process has ended, or it confirmed that it dropped the note.
        for (const id of left) if (plugin.holds([title(id)])) failures.push(`${name}：淘汰 ${id} 后，运行中的进程仍保留它`)
      }
      if (gap) await plugin.pass(gap)
    }
    return chats
  }

  // `adopt`: the chats that must get the engine's answer. `send`: those that must at least have asked it, so
  // that the notes are ready for the next one. The rest may fall back to the classic answer.
  const HUMAN = 2000
  // `full`: each chat ends before the next one, so the project stays at its limit and loses its oldest note
  // every time. An engine that can drop a single text has to be kept then: one process for all chats, nothing
  // but the note of the last chat to encode, and every later chat answered in time, whatever the notes or the
  // computer. One that cannot has to end instead. Then every chat finds it cold, and only `adopt` is due.
  for (const { name, cost, gap = HUMAN, send, adopt, hangs, full, steady, noCues, count = 3 } of [
    { name: '宿主校验 180 ms，首轮可降级', cost: work(1, 212, 180), send: [1, 2, 3], adopt: [2, 3] },
    { name: '常见笔记，三场紧接', cost: work(1, 185), gap: 0, send: [1, 2, 3], adopt: [1, 2, 3] },
    { name: '常见笔记，间隔两秒', cost: work(1, 185), send: [1, 2, 3], adopt: [1, 2, 3] },
    { name: '字段写满，间隔两秒', cost: work(1, 350), send: [1, 2, 3], adopt: [2, 3] },
    { name: '四倍慢的电脑，间隔两秒', cost: work(4, 185, 80), send: [1, 2, 3], adopt: [2, 3] },
    { name: '满额，仅正式字段', cost: work(1, 185), noCues: true, full: true, steady: true, count: 8, send: [1, 2, 3, 4, 5, 6, 7, 8], adopt: [1, 2, 3, 4, 5, 6, 7, 8] },
    { name: '满额，连续八场各淘汰一条', cost: work(1, 185), full: true, steady: true, count: 8, send: [1, 2, 3, 4, 5, 6, 7, 8], adopt: [1, 2, 3, 4, 5, 6, 7, 8] },
    { name: '满额且字段写满，每场淘汰一条', cost: work(1, 350), full: true, steady: true, send: [1, 2, 3], adopt: [] },
    { name: '满额且四倍慢，每场淘汰一条', cost: work(4, 185, 80), full: true, steady: true, send: [1, 2, 3], adopt: [] },
    // Leftovers of other limits go with the first one. The plugin may then well end the engine altogether.
    { name: '初次整理，一次清掉多条', cost: work(1, 185), full: true, send: [1, 2, 3], adopt: [1, 2, 3] },
    { name: '引擎一秒半才就绪', cost: work(1, 185, 1500), send: [2, 3], adopt: [2, 3] },
    { name: '引擎不再回答', cost: work(1, 185), send: [1], adopt: [], hangs: true },
  ]) {
    const plugin = await start({ cost, hangs, steady, noCues })
    try {
      assert.equal(plugin.workers.length, 0, 'The worker must not run before the first chat')
      const chats = await series(name, plugin, count, gap, full, steady)
      const wrong = common(name, plugin, chats)
      console.log('  ' + name + '  ' + chats.map((c, i) =>
        `${i + 1} ${c.adopted ? '采纳' : '经典'}${c.sent ? '' : '（未送引擎）'} ${Math.round(c.ms)} ms`).join('，') + `，启动 ${plugin.workers.length} 次`)
      for (const i of send) if (!chats[i - 1].sent) wrong(`第 ${i} 场没有送引擎打分`)
      for (const i of adopt) if (!chats[i - 1].adopted) wrong(`第 ${i} 场没有采纳增强结果`)
      if (full && steady && (plugin.requests.some(r => r.embed) || plugin.workers.some(w => w.ledger.able))) {
        if (plugin.workers.length !== 1) wrong(`引擎能按条清除，却启动了 ${plugin.workers.length} 次`)
        for (const [i, c] of chats.entries()) if (i) {
          if (!c.adopted) wrong(`第 ${i + 1} 场没有采纳增强结果，引擎本应是热的`)
          // A title plus ephemeral cues is deliberately encoded afresh.
          // Count only this fixture's new chats with actual trailing cue text.
          const ephemeral = noCues ? 0 : (plugin.questions()[i]?.embed?.slice(1)
            .filter(t => /^随手一聊 chat\d+ .+/.test(t)).length ?? 0)
          if (c.encoded > 1 + ephemeral) wrong(`第 ${i + 1} 场重新编码了 ${c.encoded} 条，应只有上一场的新笔记`)
        }
      }
      if (hangs) {
        if (chats.some(c => c.adopted)) wrong('没有回答却显示了增强结果')
        await plugin.pass(15_000)
        if (plugin.running().length) wrong('失去响应的进程没有结束')
      } else {
        // Nothing is left running once the chats are over.
        await plugin.pass(6 * 60_000)
        if (plugin.running().length || plugin.workers.some(w => w.killed)) wrong('空闲后进程没有自行退出')
      }
    } finally {
      await plugin.close()
    }
  }

  // The user takes something back while the worker still computes. Neither its answer nor the classic one,
  // which was worked out before, may bring it up again. `keeps`: the notes stay, only the engine goes. Where
  // notes go, the engine may stay if it confirmed that it dropped them.
  const [first, second, third] = probes
  for (const { name, action, rest, keeps, one, ask, steady } of [
    { name: '打分途中切回经典', action: 'localModeOff', keeps: true, ask: second },
    ...[second, shared[0]].flatMap(ask => [
      { name: '打分途中清除记录', action: 'clear', ask },
      { name: '打分途中取消勾选', action: 'choose', rest: { values: { on: [] } }, ask },
      { name: '打分途中移除该会话', action: 'forget', rest: { row: ask.target }, one: true, ask },
    ]),
    { name: '打分途中淘汰该会话', action: 'finish', one: true, ask: last, steady: true },
    { name: '打分途中一次清掉多条', action: 'finish', one: true, ask: last },
  ]) {
    const plugin = await start({ cost: work(1, 185), steady })
    try {
      const earlier = await plugin.open(first.text)
      await plugin.pass(HUMAN)
      const before = plugin.questions().length, known = failures.length
      const chat = plugin.begin(ask.text)
      await plugin.until(() => plugin.questions().length > before || chat.settled)
      const wrong = text => failures.push(`${name}（${ask.text}）：${text}`)
      if (chat.settled) wrong('没有送引擎打分，无法检查')
      // The other chat ends its first turn just now, or the user acts on the page.
      if (action !== 'finish') await plugin.act(action, rest)
      else if (!(await plugin.finish(earlier)).includes(ask.target)) wrong('没有淘汰最旧的笔记，无法检查')
      await plugin.until(() => chat.settled)
      if (keeps ? chat.hint !== ask.classic : one ? chat.ids.includes(ask.target) : chat.hint) {
        wrong('仍然附上了 ' + (chat.ids.join('、') || '内容'))
      }
      await plugin.pass(1000)
      if (keeps && plugin.running().length) wrong('进程仍在运行')
      if (!keeps && plugin.holds((one ? [ask.target] : notes.map(n => n.id)).map(title))) wrong('运行中的进程仍保留被移除的笔记')
      if (plugin.workers.some(w => w.killed)) wrong('进程没有自行退出，被强制结束')
      const sent = plugin.questions().length
      const next = await plugin.open((one ? ask : third).text)
      if (one) {
        const asked = plugin.questions().slice(sent)
        if (next.ids.includes(ask.target) || JSON.stringify(asked).includes(title(ask.target))) wrong('之后仍用到被移除的会话')
      } else {
        if (plugin.questions().length !== sent) wrong('之后仍把笔记送给引擎')
        if (next.hint !== (keeps ? third.classic : '')) wrong('之后的会话仍附上 ' + next.ids.join('、'))
      }
      for (const text of plugin.problems) wrong(text)
      followUp(name, plugin, wrong)
      if (failures.length === known) console.log(`  ${name}（${ask.text}）  已清理`)
    } finally {
      await plugin.close()
    }
  }
  // On processes of their own and in real time, now that all is over.
  const all = []
  for (const { name, ledger } of audits) {
    const { faults, ratios } = await audit(host.file, ledger)
    for (const fault of faults) failures.push(name + '：' + fault)
    all.push(...ratios)
  }
  if (all.length) {
    console.log(`  另起进程重放 ${all.length} 条已清除的内容，再次编码的耗时是缓存命中的 ${all.sort((a, b) => a - b)[all.length >> 1].toFixed(1)} 倍（中位）`)
    if (!truthful(all)) failures.push('引擎确认已清除，但重放时多数内容无需重新编码，确认不可信')
  }
  return [...new Set(failures)]
}
