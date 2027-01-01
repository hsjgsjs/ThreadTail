// A hint nobody asked for has to share the subject of the question, not just its wording. All chats here are
// fictional. Each rule is checked without the engine and with one that is drawn to the wrong note.
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { loadPlugin, loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'
import { corpus } from '../dev/recall-data.mjs'
import { puzzles } from '../dev/eval/long-precision.mjs'

const NOW = Date.UTC(2026, 11, 26)
const HOUR = 3_600_000
const PLUGIN = path.join(import.meta.dirname, '../plugin')
const source = localPlugin({ platform: 'linux', arch: 'arm64' })

const note = (id, title, summary = '', extra = {}) =>
  ({ id, title, summary, words: '', project: 'shop', at: NOW - HOUR, turn: 1, dirty: false, tries: 0, ...extra })
const session = (id, title = null, extra = {}) =>
  ({ id, title, projectKey: 'shop', origin: 'user', state: 'ready', lastTurn: null, ...extra })
const tick = () => new Promise((resolve) => setImmediate(resolve))

const works = [
  note('road', '道路施工的影响', '评估道路施工对客流的影响，整理了绕行路线。'),
  note('rate', '降息对房贷的影响', '重定价后月供减少，算了每月差额。'),
  note('desk', 'Kettu 桌面版体验', '桌面版更重，内存占用高，暂用网页版。'),
  note('game', 'game7 联机掉帧', '换驱动后恢复。'),
  note('arc', 'Arc 书签同步丢失', '重新登录账号后恢复。'),
  note('mood', '抑郁量表自测结果', '得分偏高，建议尽快就医。'),
  note('split', '离婚后抚养费怎么算', '按对方收入估算，列出材料。'),
  note('steam', 'Steam 退款规则', '两周内且游玩不足两小时可以退。'),
  note('word', '日语 N2 备考', '每天三十个单词，周末做真题。'),
  note('cake', '戚风蛋糕塌陷', '蛋白打发不足。'),
]
const bare = works.map((n) => ({ ...n, summary: '' }))

/** Scores by a rule of the test. Anything else is at the level of an average note. */
const judge = (rule) => ({
  nativeStart: (native) => native.say({ ready: true }),
  nativeSend: ({ id, q, docs }, native) => native.say({ id, scores: docs.map((d) => rule(q, d) ?? 0.3) }),
})
/** As real models do: sentences of one build are alike, whatever they are about. */
const drawn = judge((q, d) => q.toLowerCase().includes(d.slice(0, 2).toLowerCase()) ? 0.75
  : ['影响', '规则', '结果', '计划', '选购', '更'].some((w) => q.includes(w) && d.includes(w)) ? 0.72 : undefined)
/** Every way to an answer without the engine's opinion. */
const WITHOUT = {
  classic: null,
  'not ready': { nativeStart() {} },
  'failed to start': { nativeStart() { throw Error('not available') } },
  'too slow': { nativeStart: (native) => native.say({ ready: true }), nativeSend() {} },
  'refused the request': { nativeStart: (native) => native.say({ ready: true }), nativeSend: (_, native) => native.say(null) },
}

async function ask(notes, text, { engine = null, settings = {}, later = false } = {}) {
  const current = session('q', null, later ? { lastTurn: { endedAt: NOW - 10_000, outcome: 'completed', durationMs: 1000, changedFiles: null } } : {})
  const options = {
    now: NOW, settings: { localModel: engine ? 'on' : 'off', ...settings }, ...engine,
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map((n) => [n.id, { ...n }])) } },
    sessions: [...notes.map((n) => session(n.id, n.title)), current],
    sessionsRead: () => { throw Error('unexpected history read') },
  }
  if (!engine) delete options.settings.localModel
  const p = engine ? loadPluginFromSource(source, options) : loadPlugin(PLUGIN, options)
  await p.emit('session.created', { session: current })
  const answer = p.hook('session.beforeSend', { sessionId: 'q', session: current, text })
  if (engine) {
    // A worker that does not reply is given up by the clock.
    for (let i = 0; i < 10; i++) await tick()
    await p.advance(400)
  }
  const hint = (await answer)?.attach?.[0]?.text ?? ''
  assert.equal(p.questions.length, 0)
  return { hint, ids: [...hint.matchAll(/id: (\w+)/g)].map((m) => m[1]), sent: engine ? p.native.sent : [] }
}
const idsOf = async (...args) => (await ask(...args)).ids

test('a pointer backed only by hidden words needs a top-three score, including ties', async () => {
  const hidden = note('extra', '行李寄存管理', '柜门改用电子锁。', { words: '怎么查看件数, 储物柜占用' })
  const query = '有没有软件可以查看显存占用'
  const engine = score => judge((_, d) => d.startsWith(hidden.title) ? score
    : works.slice(0, 3).some(n => d.startsWith(n.title)) ? 0.6 : 0.4)
  const notes = [hidden, ...works]
  assert.deepEqual(await idsOf(notes, query), ['extra'])
  assert.deepEqual(await idsOf(notes, query, { engine: engine(0.6) }), ['extra'])
  assert.deepEqual(await idsOf(notes, query, { engine: engine(0.55) }), [])
  // The same words, now with evidence in a visible field.
  const visible = [{ ...hidden, summary: '可在前台查看件数。' }, ...works]
  assert.deepEqual(await idsOf(visible, query, { engine: engine(0.55) }), ['extra'])
})

test('two weak guesses repeating one name need not both be sent', async () => {
  const notes = [note('one', 'Orca 图标设计'), note('two', 'Orca 配色调整'), ...works]
  const engine = judge((_, d) => d.includes('图标') ? 0.52 : d.includes('配色') ? 0.43 : 0.5)
  const query = 'Orca 和 Falcon 版更新了吗'
  assert.deepEqual(await idsOf(notes, query, { engine }), ['one'])
  const tied = judge((_, d) => d.includes('图标') ? 0.51 : d.includes('配色') ? 0.49 : 0.5)
  assert.deepEqual((await idsOf(notes, query, { engine: tied })).sort(), ['one', 'two'])
  const split = [note('one', 'Orca 图标设计'), note('two', 'Falcon 配色调整'), ...works]
  assert.deepEqual((await idsOf(split, query, { engine })).sort(), ['one', 'two'])
})

test('two independent product names alone do not diagnose a new incident', async () => {
  const notes = [note('one', 'Orca 插画工作坊'), note('two', 'Falcon 定价计划'), ...works]
  const engine = judge(() => 0.5)
  const query = 'Orca 的 Falcon 订阅页打开就报错，有人碰到过吗'
  assert.deepEqual(await idsOf(notes, query, { engine }), [])
  // Keep both independent names on a plain update request.
  assert.deepEqual((await idsOf(notes, 'Orca 和 Falcon 版更新了吗', { engine })).sort(), ['one', 'two'])
  const exact = note('both', 'Orca 的 Falcon 订阅页报错', '排查了订阅页的服务端日志。')
  assert.deepEqual(await idsOf([exact, ...notes], query, { engine }), ['both'])
})

test('a chart with invented values is independent, a request to reuse old work is not', async () => {
  const notes = [note('rate', '门店订座比例', '门店订座比例使用有效订单计算。'), ...works.slice(2)]
  for (const engine of [null, drawn]) {
    assert.deepEqual(await idsOf(notes, '做一张门店订座比例的图，先填假数据', { engine }), [])
    assert.deepEqual(await idsOf(notes, '随便造一份门店订座比例的模拟产量数据，跟以前的没关系', { engine }), [])
    assert.deepEqual(await idsOf(notes, '做一张门店订座比例的图，先用假数据，不要参考实测结果', { engine }), [])
    assert.deepEqual(await idsOf(notes, '按上次的门店订座比例做一张图，先填假数据', { engine }), ['rate'])
  }
})

test('same-version lookups keep full summaries intact without dropping conclusions', async () => {
  const lab = note('lab', 'Orca 3.5 跑分', '试了新固件，实验室满载功耗偏高，换隔热棉后降到 38 瓦。')
  const field = note('field', 'Orca 3.5 功耗测试', '升级到新固件后，现场满载功耗略有降低，复测通过。')
  const notes = [lab, field, ...works]
  const engine = judge((_, d) => d.startsWith('Orca') ? 0.77 : 0.4)
  const lookup = '查一下 Orca 3.5 的满载功耗'
  const { ids, hint } = await ask(notes, lookup, { engine })
  assert.deepEqual(ids.sort(), ['field', 'lab'])
  assert.ok(hint.includes('38 瓦') && hint.includes('复测通过'))
  assert.doesNotMatch(hint, /摘要提及：/)
  const off = await ask(notes, lookup, { engine, settings: { attachSummary: false } })
  assert.doesNotMatch(off.hint, /38 瓦|复测通过/)
})

test('self-contained calculations, placeholders and explicit independence stay quiet while history-dependent ones still recall', async () => {
  const notes = [
    note('seat', '座位图模拟订票', '按300座生成模拟订票，退票概率3%。'),
    note('toast', '吐司面团含水量下调到68%', '新面粉吸水弱，72%会塌腰，含水量改成68%。'),
    ...works.slice(2),
  ]
  for (const engine of [null, drawn]) {
    assert.deepEqual(await idsOf(notes, '300 个座位卖出 213 张票，上座率是多少？', { engine }), [])
    assert.deepEqual(await idsOf(notes, '含水量 68% 的面团，500 克面粉要加多少克水？', { engine }), [])
    assert.deepEqual(await idsOf(notes, '操作卡里的吐司含水量先留空，等我自己填', { engine, later: true }), [])
    assert.deepEqual(await idsOf(notes, '卖了 213 张票，按上次的座位数算上座率是多少？', { engine }), ['seat'])
    assert.deepEqual(await idsOf(notes, '吐司现在用的含水量是多少？我要写进操作卡', { engine }), ['toast'])
  }
})

test('numbered units and version contradictions drop the conflicting rival when a matching chat exists', async () => {
  const m3 = note('m3', '3号机杯盖飞边排查', '3号机杯盖飞边由锁模力不足引起，提高锁模力后消除。')
  const m5 = note('m5', '5号机餐盒飞边排查', '5号机餐盒飞边是排气槽积碳导致，清理后恢复。')
  const p2 = note('p2', '净化器P2滤芯寿命测试', 'P2滤芯用了1800小时。')
  const p3 = note('p3', '净化器P3滤芯寿命测试', 'P3滤芯用了2600小时。')
  const notes = [m3, m5, p2, p3, ...works.slice(4)]
  const engine = judge((q, d) =>
    (q.includes('5号机') && d.includes('5号机')) || (q.includes('P3') && d.includes('P3')) ? 0.78
      : d.includes('飞边') || d.includes('滤芯') ? 0.68 : 0.4)
  const unit = await ask(notes, '5号机餐盒的飞边最后是怎么压下去的？', { engine })
  assert.deepEqual(unit.ids, ['m5'])
  assert.ok(unit.hint.includes('排气槽积碳') && !unit.hint.includes('锁模力'))
  const ver = await ask(notes, 'P3 的滤芯能撑多少小时？', { engine })
  assert.deepEqual(ver.ids, ['p3'])
  assert.ok(ver.hint.includes('2600小时') && !ver.hint.includes('1800小时'))
  // Comparing both still keeps both with summaries.
  const both = await ask(notes, 'P2 和 P3 滤芯寿命差多少，做个对比', { engine: judge((_, d) => d.includes('滤芯') ? 0.78 : 0.4) })
  assert.deepEqual(both.ids.sort(), ['p2', 'p3'])
  assert.ok(both.hint.includes('1800小时') && both.hint.includes('2600小时'))
})

test('failed enhancement withholds a character-only guess, not a literal match or a classic-only answer', async () => {
  const notes = corpus('words'), text = '种的菜只长叶子'
  const check = (engine, localModel = 'on') => ask(notes, text, { engine, settings: { localModel, keepDays: 30, keepCount: 100 } })
  const classic = await check(null)
  assert.deepEqual(classic.ids, ['C8'])
  assert.equal((await check(drawn, 'off')).hint, classic.hint)
  const unsupported = { nativeStart() { throw Error('The plugin brings no program for this computer') } }
  assert.equal((await check(unsupported)).hint, classic.hint)
  const invalid = { nativeStart: n => n.say({ ready: true }), nativeSend: ({ id }, n) => n.say({ id, scores: [] }) }
  for (const [reason, engine] of Object.entries({ ...WITHOUT, invalid })) {
    if (!engine) continue
    assert.equal((await check(engine)).hint, '', reason)
    assert.match((await ask(works, '降息有啥影响吗', { engine })).hint, /月供减少/, reason)
  }
  const rejected = await check(judge(() => 0.15))
  assert.equal(rejected.sent.length, 1)
  assert.equal(rejected.hint, '')
})

test('the counting puzzles stay quiet in classic and on timeout, and explicit subjects still match', async () => {
  for (const { text, target } of puzzles.queries) {
    assert.deepEqual(await idsOf(puzzles.notes, text), target ? [target] : [], text)
    const reply = await ask(puzzles.notes, text, { engine: WITHOUT['too slow'] })
    assert.equal(reply.sent.length, 1, text)
    assert.deepEqual(reply.ids, target ? [target] : [], text)
  }
})

test('long questions need stable evidence but keep independent matches and short paraphrases', async () => {
  const notes = corpus('words')
  const settings = { keepDays: 30, keepCount: 100 }
  for (const [text, id] of [
    ['一家三口去海边住几天，沙滩和博物馆怎么安排才能让老人小孩都不觉得太累？', null],
    ['昨晚日志里看到同一个地址一分钟内试了几百次密码，我们不是已经限制过次数了吗，帮我查一下为什么没有挡住', 'A0'],
    ['日本那边的同事说页面上的日期和货币格式不对，有几处文案还是中文，帮我把漏掉的翻译都找出来', 'B5'],
    ['种的菜只长叶子', 'C8'],
    ['里面冻住了抽屉拉不开', 'C11'],
    ['吉他入门怎么练', null],
  ]) assert.deepEqual(await idsOf(notes, text, { settings }), id ? [id] : [], text)
})

test('dropping a competing guess cannot leave just one weak hidden keyword on timeout', async () => {
  const notes = corpus('words'), settings = { keepDays: 30, keepCount: 100 }
  const text = '开会时机器像要起飞一样吵'
  assert.deepEqual(await idsOf(notes, text, { settings }), ['A11', 'C9'])
  const options = { settings, engine: WITHOUT['too slow'] }
  const reply = await ask(notes, text, options)
  assert.equal(reply.sent.length, 1)
  assert.equal(reply.hint, '')
  assert.deepEqual(await idsOf(notes, '流水线隔三差五就红', options), ['A7'])
  assert.deepEqual(await idsOf(notes, '外国人说话太快跟不上', options), ['C10'])
})

// The reported cases, and others of the same build with words that no list was made from.
const UNRELATED = [
  'XYZ被证实了有啥影响吗', '票价上涨有啥影响吗', '台风改道有啥影响吗', '地铁停运会造成什么影响', '熬夜的影响大吗',
  '通胀的影响有哪些', '彩票的规则讲一下', '选举的结果怎么样了', '微信版更新了什么', 'Zed 桌面版更新了吗', 'Sora的新版更新了吗',
]

test('the kind of question alone brings up no old title, with whatever becomes of the engine', async () => {
  for (const [name, engine] of [...Object.entries(WITHOUT), ['ready', drawn]]) {
    for (const notes of [works, bare]) {
      for (const text of UNRELATED) assert.deepEqual(await idsOf(notes, text, { engine }), [], name + ': ' + text)
    }
  }
})

test('no option and no later turn lets it through either', async () => {
  for (const settings of [{ semantic: false }, { onlyRelated: true }, { attachSummary: false }, { matchKeywords: false }, { summarize: false }]) {
    for (const later of [false, true]) {
      for (const text of UNRELATED) assert.deepEqual(await idsOf(works, text, { settings, later }), [], JSON.stringify(settings) + later + text)
    }
  }
  // An aside in a long message, and "last time" without a chat that it could mean.
  const story = '我先把背景说一下，家里人这两天一直在讨论这件事，各有各的说法，谁也说服不了谁。大家都在刷新闻，群里消息不断，我也没弄清楚来龙去脉，所以想找个明白人问问，免得越想越乱。'
  for (const text of [story + story + '台风改道有啥影响吗？', '上次地震有啥影响吗', '之前的政策有啥影响吗']) {
    for (const engine of [null, drawn]) assert.deepEqual(await idsOf(bare, text, { engine }), [], text)
  }
})

test('the same question about the subject of a chat still finds it', async () => {
  for (const [text, id] of [
    ['道路施工有啥影响吗', 'road'], ['降息有啥影响吗', 'rate'], ['离婚有什么影响', 'split'], ['抑郁量表结果是什么意思', 'mood'],
    ['Steam 退款的规则是什么', 'steam'], ['戚风蛋糕又塌了', 'cake'], ['桌面版更重是什么原因', 'desk'], ['game7 更新了吗', 'game'], ['Arc 的书签又没了', 'arc'],
  ]) {
    for (const engine of [null, WITHOUT['not ready'], drawn]) {
      for (const notes of [works, bare]) {
        if (notes === bare && text.startsWith('桌面版更重')) continue
        assert.deepEqual(await idsOf(notes, text, { engine }), [id], text)
      }
    }
  }
  // A title that names the whole subject and the same side of it is a clear match.
  assert.match((await ask(works, '降息有啥影响吗')).hint, /月供减少/)
  // Another side of it gets the pointer alone.
  assert.doesNotMatch((await ask(works, '离婚有什么影响')).hint, /抚养费.*收入估算/)
})

test('the place in the question tells an unknown noun of this kind, but phrases with a known one stay whole', async () => {
  const tea = [note('tea', '茶具摆放的讲究', '茶壶在右。'), ...works]
  assert.deepEqual(await idsOf(tea, '穿西装有什么讲究'), [])
  assert.deepEqual(await idsOf(tea, '茶具有什么讲究'), ['tea'])
  const phrases = [note('reach', '影响力评估模型', '按转发加权。'), note('draw', '效果图渲染慢', '换了渲染器。'), note('rules', '规则引擎重构', '拆成两层。'),
    note('cron', '计划任务不执行', '时区写错了。'), note('page', '设置页崩溃', '空指针已修。'), note('back', '退货流程', '七天内可退。'), ...works.slice(4)]
  for (const [text, id] of [['影响力怎么算', 'reach'], ['效果图又渲染不出来', 'draw'], ['规则引擎卡住了', 'rules'], ['计划任务又没跑', 'cron'],
    ['设置页打不开', 'page'], ['退货流程是什么', 'back']]) {
    for (const engine of [null, drawn]) assert.deepEqual(await idsOf(phrases, text, { engine }), [id], text)
  }
})

test('a scrap across two words is no word, alone or at the end of a longer match', async () => {
  // "版更" comes from 版 + 更新 here and from 版 + 更重 there.
  assert.deepEqual(await idsOf(works, '这个版更新了没'), [])
  assert.deepEqual(await idsOf(works, 'Zed 桌面版更新了吗'), [])
  assert.deepEqual(await idsOf(works, '桌面版更重吗'), ['desk'])
  // The project itself shows that 接口 is a word, so "口老" is none.
  const api = [note('chat', '客服窗口老掉线', ''), ...['限流', '文档', '权限'].map((t, i) => note('api' + i, '接口' + t, '')), ...works]
  assert.ok(!(await idsOf(api, '接口老出错')).includes('chat'))
  assert.deepEqual(await idsOf(api, '客服窗口老出错'), ['chat'])
  // With the everyday word in the note as well, the longer word counts.
  assert.deepEqual(await idsOf([note('db', '数据库备份', ''), ...works], '数据库满了'), ['db'])
})

test('time and amount bring up a chat only if the rest of the question fits', async () => {
  for (const options of [{}, { settings: { semantic: false } }, { engine: drawn }]) {
    assert.deepEqual(await idsOf(works, '怎么规划周末', options), [])
    assert.deepEqual(await idsOf(works, '跑步每天跑多远', options), [])
  }
})

test('names in a short question outrank stray characters and rule out chats without them', async () => {
  const text = 'game7的arc版更新了吗'
  const more = [...works, note('arc2', 'Arc 显卡驱动', '旧驱动不支持光追。'), note('edit', '新版排版', '版更宽了。')]
  for (const engine of [null, WITHOUT['too slow'], drawn]) {
    assert.deepEqual((await idsOf(works, text, { engine })).sort(), ['arc', 'game'])
    const ids = await idsOf(more, text, { engine })
    assert.ok(ids.includes('game') && ids.every((id) => ['game', 'arc', 'arc2'].includes(id)), ids.join())
  }
  // Even a model that is sure of itself cannot stand in for the name.
  const sure = judge((_, d) => d.startsWith('Kettu') ? 0.9 : undefined)
  for (const other of ['Zed 编辑器更新了吗', 'Vim 怎么退出', 'game8 开服了吗', 'Sora 会取代剪辑师吗']) {
    assert.deepEqual(await idsOf(works, other, { engine: sure }), [], other)
  }
  // Spelling does not matter, and a kind of thing is not a name.
  const wifi = [note('wifi', '路由器信号差', ''), note('csv', '导出 CSV 乱码', ''), ...works]
  assert.deepEqual(await idsOf(wifi, 'wifi 信号差'), ['wifi'])
  assert.deepEqual(await idsOf([note('ts', 'type-script 报错', ''), ...works], 'TypeScript 报错了'), [])
})

test('the engine compares subjects and never hears of a question without one', async () => {
  const sent = async (text) => (await ask(works, text, { engine: drawn })).sent.map((m) => m.q)
  assert.deepEqual(await sent('台风改道有啥影响吗'), ['台风改道'])
  assert.deepEqual(await sent('利率下调的影响大吗'), ['利率下调'])
  assert.deepEqual(await sent('> 旧通知全文\n台风改道会带来什么影响'), ['台风改道'])
  // Untouched where nothing is asked in that way.
  assert.deepEqual(await sent('蛋糕出炉就缩下去了怎么办'), ['蛋糕出炉就缩下去了怎么办'])
  for (const text of ['计划进展如何', '有啥影响吗', '结果怎么样了']) {
    const { ids, sent } = await ask(works, text, { engine: drawn })
    assert.deepEqual([ids, sent.length], [[], 0], text)
  }
  // Redacted as a whole before anything is cut away.
  for (const text of ['token=secretkey123 泄露有啥影响', '数据库密码：\nHunter2Secret99\n泄露会造成什么影响']) {
    assert.doesNotMatch(JSON.stringify(await sent(text)), /secretkey123|Hunter2/, text)
  }
})

test('short mixed questions with a telling name reach the engine, others stay out as before', async () => {
  const count = async (text) => (await ask(works, text, { engine: drawn })).sent.length
  for (const text of ['game7的arc版更新了吗', 'Arc 书签没了', 'game7 新版呢']) assert.equal(await count(text), 1, text)
  for (const text of ['vim 怎么退出', 'tmux 怎么退出', 'game7 呢', 'is the game7 arc version updated', '有同事提到那边的门店']) assert.equal(await count(text), 0, text)
  // It may then tell several chats about one name apart.
  const twice = [note('g1', 'game7 存档损坏', ''), note('g2', 'game7 手柄失灵', ''), ...works.slice(4)]
  const pad = judge((_, d) => d.includes('手柄') ? 0.8 : d.includes('game7') ? 0.6 : undefined)
  assert.equal((await idsOf(twice, 'game7 遥杆', { engine: pad }))[0] ?? 'g2', 'g2')
})

test('likeness alone needs a second opinion in a short question, and still finds other wording', async () => {
  const pick = (title) => judge((_, d) => d.startsWith(title) ? 0.7 : undefined)
  assert.deepEqual(await idsOf(works, '显卡涨价了怎么办', { engine: pick('戚风') }), [])
  const { ids, hint } = await ask(works, '利率下调有什么影响', { engine: pick('降息') })
  assert.deepEqual(ids, ['rate'])
  assert.match(hint, /未必有关/)
  assert.doesNotMatch(hint, /月供减少/)
  // A longer question says enough by itself.
  assert.deepEqual(await idsOf(works, '烤出来的点心刚拿出来就矮了一截', { engine: pick('戚风') }), ['cake'])
})

test('asking for old chats works as before, and so do refusals', async () => {
  const one = works.filter((n) => n.id !== 'rate')
  for (const text of ['继续聊影响', '继续影响评估', '[回忆] 影响']) assert.ok((await idsOf(one, text)).includes('road'), text)
  for (const [text, id] of [['上次道路施工的影响', 'road'],
    ['说回之前的退款规则', 'steam'], ['继续「抑郁量表自测结果」', 'mood'], ['道路施工进展如何', 'road']]) {
    assert.ok((await idsOf(works, text)).includes(id), text)
  }
  for (const text of ['不要参考之前的会话，道路施工有啥影响吗', '[临时] 道路施工有啥影响吗']) {
    for (const engine of [null, drawn]) {
      const { ids, sent } = await ask(works, text, { engine })
      assert.deepEqual([ids, sent.length], [[], 0], text)
    }
  }
})

// Everyday words that no list has. Each one is in a title and its summary, and the question is from another field.
const daily = [
  note('liver', '肝功能检查结果', '转氨酶偏高，复查结果要等下周。'),
  note('job', '面试情况记录', '记录了三轮面试情况，薪资还没谈。'),
  note('ward', '外婆住院状态', '状态比昨天稳定，明早查房。'),
  note('old', '老房子水电改造安排', '安排好先拆旧线，师傅周四进场。'),
  note('ear', '助听器试戴体验', '试戴体验不错，左耳啸叫还要调。'),
  note('debt', '债务整合方案对比', '三家机构方案对比，利率低的要抵押。'),
  note('check', '员工体检预约', '集体体检改到周六，体检报告另寄。'),
  note('dark', '深色模式', '默认跟随系统，用变量实现。'),
  ...works.slice(3),
]

test('an everyday asked noun or cross-word seam brings up nothing from another field', async () => {
  for (const [why, engine] of [['classic', null], ['not ready', WITHOUT['not ready']], ['too slow', WITHOUT['too slow']]]) {
    for (const text of ['今年高考的结果什么时候出', '工体附近有什么好吃的', '那版更好听还是这版更好听']) {
      assert.deepEqual(await idsOf(daily, text, { engine }), [], why + ': ' + text)
    }
  }
})

test('the topic of a question finds its chat by one word, and classic paraphrase recall stays intact', async () => {
  for (const [text, id] of [['肝功能又不正常了', 'liver'], ['面试第三轮怎么说', 'job'], ['外婆今天好点没', 'ward'], ['助听器老叫', 'ear'],
    ['前台在问面试改到哪天', 'job']]) {
    for (const engine of [null, drawn]) assert.deepEqual(await idsOf(daily, text, { engine }), [id], text)
  }
  assert.ok((await idsOf(daily, '债务怎么还划算')).includes('debt'))
  // Preserving classic character-vector recall on paraphrases without lexical overlap.
  const paraphrases = [
    note('earphone', '降噪耳机通透模式', '开启环境声后听得到地铁广播，切换方式是长按左耳。'),
    note('heater', '电热水器容量选择', '两人连续淋浴，比较储水式六十升和八十升。'),
    ...works,
  ]
  assert.deepEqual(await idsOf(paraphrases, '戴着听歌怎么才能听见外面的人说话'), ['earphone'])
  assert.deepEqual(await idsOf(paraphrases, '两口子接着洗澡要买多大的'), ['heater'])
})

test('names in pasted code or quotes are not what a question is about', async () => {
  for (const more of ['\n```\nSafari 17 crashed\n```', '\n> 转自 Zed 群']) {
    assert.deepEqual(await idsOf(works, '蛋糕又塌了' + more), ['cake'], more)
  }
})

test('the engine weighs more candidates than are shown without it', async () => {
  const fair = judge((_, d) => d.startsWith('助听器') ? 0.56 : undefined)
  const text = '外公戴上以后左边总有尖叫声'
  assert.deepEqual(await idsOf(daily, text), [])
  assert.deepEqual(await idsOf(daily, text, { engine: WITHOUT['too slow'] }), [])
  assert.deepEqual(await idsOf(daily, text, { engine: fair }), ['ear'])
})

test('only the text that is scored gets shorter, and a shortened question earns no summary by likeness', async () => {
  // The refining step has to see the whole message, to know that a part was not compared.
  const spy = `\n;{ const inner = refineLocal; refineLocal = (query, raw, ...rest) => { console.log('SEEN ' + JSON.stringify([query, raw])); return inner(query, raw, ...rest) } }`
  for (const [text, compared] of [
    ['利率下调有什么影响', '利率下调'],
    ['利率下调有什么影响\n```\nconst limit = 3\n```', '利率下调'],
    ['> 只针对二套房\n利率下调的影响大吗', '利率下调'],
  ]) {
    const p = loadPluginFromSource({ ...source, source: source.source + spy }, {
      now: NOW, settings: { localModel: 'on' }, ...judge((_, d) => d.startsWith('降息') ? 0.9 : undefined),
      storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(works.map((n) => [n.id, { ...n }])) } },
      sessions: works.map((n) => session(n.id, n.title)),
    })
    await p.emit('session.created', { session: session('q') })
    const hint = (await p.hook('session.beforeSend', { sessionId: 'q', session: session('q'), text }))?.attach?.[0]?.text ?? ''
    const seen = p.logs.filter((l) => l.text.startsWith('SEEN ')).map((l) => JSON.parse(l.text.slice(5)))
    assert.deepEqual(seen, [[text, text]])
    assert.deepEqual(p.native.sent.map((m) => m.q), [compared])
    assert.match(hint, /id: rate/, text)
    assert.doesNotMatch(hint, /月供减少/, text)
  }
})

test('an everyday noun in the middle of a question does not bring back a private title through the engine', async () => {
  const clinic = [note('clinic', '诊所预约检查结果', '体检报告的结果已收到，打算下周再去窗口取纸质版。', { words: '挂号 凭证' }), ...works.slice(2).filter((n) => n.id !== 'mood')]
  const pulled = judge((q, d) => d.startsWith('诊所') && /结果|体检|检查/.test(q) ? 0.6 : undefined)
  for (const subject of ['投标', '电影评奖', '入围抽签', '车牌摇号']) {
    for (const ask of ['结果几号公布', '结果什么时候公布', '何时有结果', '结果怎么还没出', '结果公布了没有', '有什么结果', '结果有哪些']) {
      for (const engine of [null, pulled]) assert.deepEqual(await idsOf(clinic, subject + ask, { engine }), [], subject + ask)
    }
  }
  for (const text of ['检查结果什么时候能取', '体检结果出来了吗', '诊所的检查结果几号能拿']) {
    for (const engine of [null, pulled]) assert.deepEqual(await idsOf(clinic, text, { engine }), ['clinic'], text)
  }
})

test('a drifted title matched through its summary shows only the matching summary clause', async () => {
  const drifted = [
    note('tablet', '平板刷黑苹果与BL解锁情况', '从平板刷黑苹果与BL解锁，转到GTA6非官方移植vodka-arcg3部署，止于B390着色器预编译与缓存复用问题。', {
      words: '黑苹果兼容性, GTA6非官方移植, vodka-arcg3, 着色器管线缓存',
    }),
    note('files', '查找 vodka-arcg3 原始游戏文件', '帮找 vodka-arcg3 对应版本原始文件做 shader 分析，下载后询问项目及 Arc 分支的优化原理，最终了解其翻译机制。', {
      words: 'shader 分析, Intel Arc 专属分支',
    }),
    note('decor', '周末装修采购清单', '先列了油漆和灯具，后来转去排查路由器连光猫掉线，改成桥接模式后恢复。', {
      words: '油漆 灯具 路由器 光猫',
    }),
    note('move', '挑选搬家公司与打包计划', '从两居搬到三居，有一架立式钢琴。问过两家，报价差距较大。', {
      words: '搬家 打包 钢琴',
    }),
    ...works.slice(2).filter((n) => n.id !== 'arc'),
  ]

  // Rare proper names in summaries of drifted titles: attach ONLY the matching clause, never unrelated prefixes.
  const gta = (await ask(drifted, 'gta6的arc版更新了吗')).hint
  assert.match(gta, /「平板刷黑苹果与BL解锁情况」（摘要提及：转到GTA6非官方移植vodka-arcg3部署；id: tablet）/)
  assert.doesNotMatch(gta, /从平板刷黑苹果|着色器预编译/)
  assert.match(gta, /「查找 vodka-arcg3 原始游戏文件」（摘要提及：下载后询问项目及 Arc 分支的优化原理；id: files）/)
  assert.doesNotMatch(gta, /最终了解其翻译机制/)

  // Pure-Chinese drifted title that stays weak (two short summary runs, not a 4-char phrase) gets only its matching clause.
  const router = (await ask(drifted, '路由器接光猫老断')).hint
  assert.match(router, /「周末装修采购清单」（摘要提及：后来转去排查路由器连光猫掉线；id: decor）/)
  assert.doesNotMatch(router, /先列了油漆|桥接模式/)
  const late = await ask(drifted, '路由器接光猫老断', { engine: WITHOUT['too slow'] })
  assert.equal(late.sent.length, 1)
  assert.deepEqual(late.ids, ['decor'])
  assert.doesNotMatch(late.hint, /摘要提及|油漆|路由器|掉线|桥接模式/)

  // Respect attachSummary: false (no snippet when summaries are disabled).
  const pOff = loadPluginFromSource(source, {
    now: NOW, settings: { localModel: 'off', attachSummary: false },
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(drifted.map((n) => [n.id, { ...n }])) } },
    sessions: drifted.map((n) => session(n.id, n.title)),
  })
  const offHint = (await pOff.hook('session.beforeSend', { sessionId: 'q', session: session('q'), text: 'gta6的arc版更新了吗' }))?.attach?.[0]?.text ?? ''
  assert.match(offHint, /id: tablet/)
  assert.doesNotMatch(offHint, /摘要提及|GTA6/)

  // A lone common Chinese word in a summary does NOT leak a summary clause.
  const piano = (await ask(drifted, '上次说给娃找钢琴老师，一节四十五分钟多少钱算正常')).hint
  assert.doesNotMatch(piano, /摘要提及|立式钢琴/)
})

test('a Chinese-only model does not drop the only candidate covering a second asked proper name', async () => {
  const pool = [
    note('tablet', '平板刷黑苹果与BL解锁情况', '从平板刷黑苹果与BL解锁，转到GTA6非官方移植vodka-arcg3部署，止于B390着色器预编译与缓存复用问题。', {
      words: '黑苹果兼容性, GTA6非官方移植, vodka-arcg3',
    }),
    note('files', '查找 vodka-arcg3 原始游戏文件', '帮找 vodka-arcg3 对应版本原始文件做 shader 分析，下载后询问项目及 Arc 分支的优化原理，最终了解其翻译机制。', {
      words: 'shader 分析, Intel Arc 专属分支',
    }),
    ...works.slice(2).filter((n) => n.id !== 'arc'),
  ]
  // Simulate a tech-heavy pool median (0.48): tablet is above med+0.045, files is within 0.03 of med (unlike=true).
  const skewed = judge((_, d) => d.startsWith('平板') ? 0.59 : d.startsWith('查找') ? 0.51 : 0.48)
  const { ids, hint } = await ask(pool, 'gta6的arc版更新了吗', { engine: skewed })
  assert.deepEqual(ids, ['tablet', 'files'])
  assert.match(hint, /摘要提及：转到GTA6非官方移植vodka-arcg3部署/)
  assert.match(hint, /摘要提及：下载后询问项目及 Arc 分支的优化原理/)

  // When two candidates cover the SAME single name, `unlike` still prunes the unrelated one.
  const filler = Array.from({ length: 18 }, (_, i) => note('f' + i, `杂项记录${i}`, `第${i}条无关说明`))
  const twoRedis = [
    note('r1', 'Redis 连接池超时', '活动期间连接没有归还，改为限制池上限。', { words: 'Redis 连接池' }),
    note('r2', 'Redis 排行榜重算', '零点清空榜单出现空窗，改为先写新榜再切换。', { words: 'Redis 排行榜' }),
    ...filler,
  ]
  const redisScores = judge((_, d) => d.startsWith('Redis 连接池') ? 0.72 : d.startsWith('Redis 排行榜') ? 0.49 : 0.48)
  assert.deepEqual(await idsOf(twoRedis, 'Redis 连接怎么查', { engine: redisScores }), ['r1'])
})

test('measurements supply operands, reporting periods and quantities may still need old records', async () => {
  const notes = [
    note('stat', '游客回访比例', '游客回访比例2022年是15%，2023年是19%。'),
    note('price', '包车计费标准', '包车计费标准按人数和出发时间计算。'), ...works,
  ]
  for (const engine of [null, drawn]) {
    for (const text of ['2022年和2023年游客回访比例各是多少？', '游客回访比例从2022到2023的增幅是多少？']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), ['stat'])
    }
    assert.deepEqual(await idsOf(notes, '包车计费标准，8人和15人分别是多少？', { engine }), ['price'])
    for (const text of ['游客回访比例从15%到19%增幅是多少？', '包车计费标准每人50元，8人共收多少钱？']) {
      const { ids, sent } = await ask(notes, text, { engine })
      assert.deepEqual(ids, [])
      if (engine) assert.deepEqual(sent, [])
    }
  }
})

test('sample values may need an agreed template, and a refusal still wins', async () => {
  const notes = [note('form', '设备巡检记录格式', '设备巡检记录格式要列出序列号。'), ...works]
  for (const engine of [null, drawn]) {
    for (const text of ['按定好的设备巡检记录格式生成一组假数据', '沿用设备巡检记录格式，序列号先留空']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), ['form'])
    }
    for (const text of ['按定好的设备巡检记录格式生成假数据，不要参考历史会话',
      '不沿用设备巡检记录格式，数据随便编', '用设备巡检记录格式写一个完全虚构的对话',
      '给我一份全新的设备巡检记录格式，自由发挥']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), [], text)
    }
  }
})

test('unit mismatches cannot survive alone, on fallback, or after a high model score', async () => {
  const halls = [note('one', '1号厅灯光控制故障', '灯光控制故障换了驱动，2号厅也要复测。'),
    note('two', '2号厅灯光控制故障', '灯光控制故障换了保险丝。')]
  const wrong = judge((q, d) => d.includes('1号厅') ? 0.95 : 0.7)
  for (const engine of [null, wrong, WITHOUT['too slow']]) {
    for (const notes of [[halls[0]], halls]) {
      assert.deepEqual(await idsOf(notes, '11号厅灯光控制故障怎么解决的', { engine }), [])
      assert.deepEqual(await idsOf(notes, '之前说过的3号厅灯光控制故障', { engine, later: true }), [])
    }
    assert.deepEqual(await idsOf(halls, '2号厅灯光控制故障怎么解决的', { engine }), ['two'])
    assert.deepEqual(await idsOf([halls[0]], '2号厅灯光控制故障怎么解决的', { engine }), [])
    assert.deepEqual(await idsOf([note('a', 'A区网络断连', '检查供电。')], 'B区网络断连如何处理', { engine }), [])
  }
  for (const q of ['1、2号厅灯光控制故障分别怎么修的', '1号厅与2号厅灯光控制故障分别怎么修的']) {
    assert.deepEqual((await idsOf(halls, q)).sort(), ['one', 'two'])
  }
  assert.deepEqual(await idsOf(halls, '继续「1号厅灯光控制故障」，看看能不能用在3号厅'), ['one'])
})

test('direct release lookups reject neighboring releases but keep a shared-name comparison', async () => {
  const notes = [note('a', 'Lime 2.1 启动耗时', '启动耗时是40毫秒。'), note('b', 'Lime 2.2 启动耗时', '启动耗时是60毫秒。')]
  for (const engine of [null, drawn]) {
    assert.deepEqual(await idsOf(notes, 'Lime 2.10 启动耗时是多少', { engine }), [])
    assert.deepEqual((await idsOf(notes, 'Lime 2.1 和 2.2 启动耗时分别是多少', { engine })).sort(), ['a', 'b'])
  }
})

test('an exact title separates otherwise identical subjects, leaving comparisons intact', async () => {
  const notes = [note('a', '春季巡演预售比例', '春季巡演预售比例为20%。'),
    note('b', '秋季巡演预售比例', '秋季巡演预售比例为40%。')]
  for (const engine of [null, drawn]) {
    assert.deepEqual(await idsOf(notes, '秋季巡演预售比例是多少', { engine }), ['b'])
    assert.deepEqual((await idsOf(notes, '春季和秋季巡演预售比例各是多少', { engine })).sort(), ['a', 'b'])
  }
})

test('a mention alone stays quiet in both modes, a reported problem still recalls', async () => {
  const notes = [note('badge', '工牌打印机卡纸', '工牌打印机卡纸后清理了滚轴。'), ...works]
  for (const engine of [null, drawn]) {
    for (const text of ['有同事提到工牌打印机', '前台在问工牌打印机。']) {
      const { hint, sent } = await ask(notes, text, { engine })
      assert.equal(hint, '')
      if (engine) assert.deepEqual(sent, [])
    }
    assert.deepEqual(await idsOf(notes, '有同事提到工牌打印机又卡纸了', { engine }), ['badge'])
  }
})

test('a shared object does not license a different action, even with a high semantic score', async () => {
  const notes = [note('tablet', '平板电脑连接键盘', '平板电脑配对蓝牙键盘需要打开开关。'), ...works]
  const high = judge((_, d) => d.includes('平板') ? 0.95 : 0.4)
  for (const engine of [null, high, WITHOUT['too slow']]) {
    assert.deepEqual(await idsOf(notes, '平板电脑怎么清理磁盘空间', { engine }), [])
    assert.deepEqual(await idsOf(notes, '平板电脑如何配对蓝牙键盘', { engine }), ['tablet'])
    const lone = await ask(notes.slice(0, 1), '平板电脑怎么清理磁盘空间', { engine })
    assert.doesNotMatch(lone.hint, /打开开关|摘要提及/)
  }
})

test('reports of a symptom are evidence even without summaries or a shared symptom word', async () => {
  const notes = [note('shuttle', '班车定位漂移', ''), ...bare]
  for (const engine of [null, drawn]) {
    assert.deepEqual(await idsOf(notes, '家长群里都在问班车的位置怎么乱跳', { engine }), ['shuttle'])
  }
})

test('an earlier plan that is turned down stays out, unless the message asks about it or points back elsewhere', async () => {
  const notes = [note('form', '设备巡检记录格式', '设备巡检记录格式要列出序列号。'), ...works]
  for (const engine of [null, drawn]) {
    for (const text of ['不要按之前的设备巡检记录格式，做个模拟数据', '不用之前的设备巡检记录格式，随便编一组演示数据',
      '不用之前定的设备巡检记录格式，随便编几条假数据', '别用我们上次的设备巡检记录格式，也不按之前的编号，重新设计']) {
      for (const later of [false, true]) assert.deepEqual(await idsOf(notes, text, { engine, later }), [], text)
    }
    for (const text of ['要不要用之前的设备巡检记录格式', '为什么不按上次的设备巡检记录格式', '分别按之前的设备巡检记录格式和新格式写一份',
      '继续设备巡检记录格式，但不用之前的编号', '继续设备巡检记录格式，但不用之前的编号。' + '每一项都写清楚单位。'.repeat(20),
      '设备巡检记录格式简化一下，不用之前那么复杂',
      '不用这个库，设备巡检记录格式怎么校验', '不要用 redis 做缓存，设备巡检记录格式怎么存']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), ['form'], text)
    }
  }
})

test('only a move between releases lets another release through, not any word with 从 or 到', async () => {
  const old = [note('a', 'Lime 2.1 启动耗时', '启动耗时是40毫秒。'), note('b', 'Lime 2.2 启动耗时', '启动耗时是60毫秒。')]
  const next = [note('c', 'Lime 3.0 启动耗时', '启动耗时是35毫秒。')]
  for (const engine of [null, drawn]) {
    for (const [notes, ids, texts] of [
      [old, [], ['Lime 3.0 启动到底耗时多久', '查不到 Lime 3.0 的启动耗时', 'Lime 3.0 从来没测过启动耗时', 'Lime 3.0 启动耗时能降到 1.5 秒吗']],
      [old, ['a', 'b'], ['升到 Lime 3.0 后启动耗时变长了', 'Lime 换到 3.0 以后启动耗时正常吗']],
      [next, ['c'], ['Lime 从 2.2 到 3.0 启动耗时差多少', '从 Lime 2.2 换成 3.0，启动耗时要重测吗']],
    ]) for (const text of texts) assert.deepEqual((await idsOf(notes, text, { engine })).sort(), ids, text)
  }
})

test('a list under one suffix or product name asks for each member, and its numbers are not operands', async () => {
  const settings = { maxAttach: 3 }
  const each = (names, topic) => names.map((name, i) => note('n' + i, name + topic, topic + '第' + '一二三'[i] + '次才查清。'))
  const halls = each(['1号厅', '2号厅', '3号厅'], '灯光控制故障')
  for (const engine of [null, drawn]) {
    for (const [notes, text] of [[halls, '1、2、3号厅灯光控制故障分别怎么修的'], [halls, '1号、2号和3号厅灯光控制故障次数各是多少？'],
      [each(['A区', 'B区', 'C区'], '网络断连'), 'A、B、C区网络断连分别怎么处理的'],
      [each(['Lime 2.1 ', 'Lime 2.2 ', 'Lime 2.3 '], '启动耗时'), 'Lime 2.1、2.2 和 2.3 启动耗时分别是多少？']]) {
      assert.deepEqual((await idsOf(notes, text, { engine, settings })).sort(), ['n0', 'n1', 'n2'], text)
    }
    for (const text of ['4、5、6号厅灯光控制故障分别怎么修的', '1、2、3号厅各坐50人，一共多少人？']) {
      assert.deepEqual(await idsOf(halls, text, { engine, settings }), [], text)
    }
  }
})

test('lengths of stay alone leave the price open, a price in the question does not', async () => {
  const notes = [note('rent', '会议室租用阶梯价', '会议室每天900元，超过两天按八折。'), ...works]
  for (const engine of [null, drawn]) {
    for (const text of ['会议室租3天和租5天一共多少钱？', '会议室租 3 天和 5 天分别是多少？']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), ['rent'], text)
    }
    for (const text of ['会议室每天 800，租 3 天和 5 天一共多少钱？', '会议室租两天，第一天 800，第二天 600，一共多少钱？']) {
      assert.deepEqual(await idsOf(notes, text, { engine }), [], text)
    }
  }
})

test('mock data by an agreed format finds the format, and a mock can still be the subject', async () => {
  const form = note('form', '设备巡检记录格式', '设备巡检记录格式要列出序列号。')
  const notes = [form, note('mock', 'Mock 服务端口冲突', '端口改成 4010。'), ...works]
  for (const engine of [null, drawn]) {
    for (const [text, id] of [['按之前定的设备巡检记录格式生成mock数据', 'form'], ['按上次的设备巡检记录格式 mock 几条数据', 'form'],
      ['继续上次的 mock 服务', 'mock'], ['上次的 mock', 'mock']]) assert.deepEqual(await idsOf(notes, text, { engine }), [id], text)
    // It is no product either, which would rule out a title with another one.
    const rivals = [form, note('orca', 'Orca 工单记录格式', '工单记录格式含型号和批次。')]
    assert.equal((await idsOf(rivals, '按之前定的工单记录格式写一份 mock 数据', { engine }))[0], 'orca')
  }
})
