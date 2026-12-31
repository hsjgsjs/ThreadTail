// When a chat may give its summary along with its title, in either mode. The scores marked as real were taken from
// the bundled model once, so these cases hold without starting it. Fictional restaurant notes.
import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { loadPluginFromSource } from '../vendor/plugin-api/testing.mjs'
import { localPlugin } from '../dev/package-engine.mjs'

const NOW = Date.UTC(2026, 11, 26), HOUR = 3_600_000
const source = localPlugin({ platform: 'linux', arch: 'arm64' })
const note = (id, title, summary, i = 0, more = {}) => ({
  id, title, summary, words: '', project: 'shop', at: NOW - (i + 1) * 3 * HOUR, turn: 1, dirty: false, tries: 0, ...more,
})
const NOTES = `冷库温度波动|门封条老化漏冷，更换后稳定在零下十八度，压缩机仍偏响。
送餐路线规划|按小区合并订单，高峰每车不超过八单，平均少跑两公里。
食材过期预警|入库时登记批次和到期日，提前三天在大屏变黄。
员工排班换班|两人互换须店长确认，系统自动检查连续工时不超十小时。
门店监控掉线|交换机供电不足，换了大功率型号，八路摄像头全部恢复。
外卖差评回复|先道歉再给补偿券，涉及食品安全的转给店长处理。
厨房排烟不畅|油网三个月没清洗，风机皮带也松了，清理后恢复。
储值卡余额不符|充值赠送的金额没有同步到旧系统，已补记三百二十笔。
菜单价格更新|总部改价后分店平板要手动刷新，准备改成自动下发。
叫号系统漏号|网络断开时取号只存在本机，恢复后没有上传，已加补传。
垃圾清运改期|环卫公司改成单日来，厨余桶需提前一晚放到后门。
新店消防验收|喷淋头间距不合格，整改了四处，等待复查。
收银机打不出小票|热敏纸装反了，另外两台是驱动掉线，重装后正常。
蛋糕预订漏单|电话订单记在纸上没录入，要求当场录并发确认短信。
洗碗机水温低|加热管结垢，除垢后回到八十五度，建议每月清理。
供应商对账流程|每月五号前发对账单，差异超百元要附送货单照片。
团购券核销失败|平台换了接口签名，更新密钥后可用，旧券需手动补录。
咖啡机压力不足|水泵老化，压力只有六巴，换泵后回到九巴。
停车位预留|包间客人可提前报车牌，保留到开餐后半小时。
员工健康证到期|有六人下月过期，已统一预约体检，并在系统里加提醒。
空调冷凝水滴落|排水管坡度不够，垫高内机一侧后不再滴水。
储物柜密码重置|客人忘记密码时凭手机号后四位由前台重开，已记录日志。
音乐播放版权|改用有授权的商用曲库，年费按门店面积计算。
早班备料清单|按前一周同日销量估算，雨天下调两成，由领班确认。`.split('\n').map((line, i) => note('m' + i, ...line.split('|'), i))
const numbers = (text) => text.split(' ').map((x) => Number(x) / 1000)

/** The question behind most cases below: 叫号系统漏号 (m9) in other words, with its real scores. */
const ASKED = '断网那会儿取的号，网好了以后就没了'
const REAL = numbers('455 392 463 449 597 452 548 508 474 754 397 502 538 491 439 432 586 370 461 402 414 542 373 428')
const TOLD = NOTES[9].summary

const session = (id, title = null, more = {}) => ({ id, title, projectKey: 'shop', origin: 'user', state: 'ready', lastTurn: null, ...more })

/** A project with the engine running. `scores` follow the notes, which are listed newest first. */
function make({ notes = NOTES, scores = REAL, settings, sessions, during } = {}) {
  const p = loadPluginFromSource(source, {
    now: NOW, settings: { localModel: 'on', keepDays: 30, keepCount: 100, ...settings },
    storage: { state: { projects: { shop: 'shop' }, notes: Object.fromEntries(notes.map((n) => [n.id, n])) } },
    sessions: sessions ?? notes.map((n) => session(n.id, n.title)),
    sessionsRead: () => assert.fail('no history access'), modelsAsk: () => assert.fail('no model request'),
    nativeStart: (native) => native.say({ ready: true }),
    nativeSend: async (msg, native) => {
      await during?.(p)
      return native.say({ id: msg.id, scores: msg.docs.map((d) => scores[notes.findIndex((n) => d.startsWith(n.title))]) })
    },
  })
  return p
}
async function ask(p, text = ASKED, more = {}) {
  if (!p.native.running) await p.emit('session.created', { session: session('query') })
  const hint = (await p.hook('session.beforeSend', { sessionId: 'query', session: session('query', null, more), text }))?.attach?.[0]?.text ?? ''
  return hint
}
const idsOf = (hint) => [...hint.matchAll(/id: ([\w-]+)/g)].map((m) => m[1])
const told = (hint, notes = NOTES) => notes.filter((n) => n.summary && hint.includes(n.summary)).map((n) => n.id)
/** Scores by note, all others like an average note. */
const level = (changes, notes = NOTES, rest = 0.4) => notes.map((n) => changes[n.id] ?? rest)
/** The chats that a question names, and those whose summary it gives. */
async function answer(text, scores, more = {}) {
  const hint = await ask(make({ scores, ...more }), text)
  // No summary, no claim: both come from the same decision.
  if (hint) assert.match(hint, told(hint, more.notes).length ? /可能直接相关/ : /未必有关/, text)
  return [idsOf(hint), told(hint, more.notes)]
}

// The decision itself, without the matching before it. Other rules may already keep a question from getting this
// far. It has to hold for whatever does.
const inner = (() => {
  const ranking = source.source
  const mark = '  function decide(pool,'
  assert.equal(ranking.split(mark).length, 2, 'decide() moved')
  const context = vm.createContext({ kettu: { on() {}, call: async () => null }, console, setTimeout() {}, clearTimeout() {} })
  vm.runInContext(ranking.replace(mark, '  globalThis.decide = decide\n' + mark) + '\n;Object.assign(globalThis, { upheld, contradicts })', context)
  return context
})()
/** Chats that decide() names, and those that may give a summary in the end. `read` is what the engine was given. */
function judge(text, scores, { notes = NOTES, read = text, chosen = [], weak = true, started = Date.now() } = {}) {
  const pool = notes.map((n) => ({ ...n, source: n }))
  const found = chosen.map((id) => pool.find((n) => n.id === id))
  const result = inner.decide(pool, scores, found, weak, new Set(), 2, false, read, started)
  const rows = Array.from(result.chosen)
  return [rows.map((n) => n.id), rows.filter((n) => !result.weak && n.summary && inner.upheld(n, text, false, pool)).map((n) => n.id)]
}

/** Classic matching, an engine without an answer, and an engine that is sure of the first note. */
const MODES = { classic: { localModel: 'off' }, silent: { localModel: 'on' }, sure: { localModel: 'on' } }
/** A question in all modes. The chat has to be named in each, with or without its summary. */
async function everyMode(text, own, summary, ids = [own[0].id]) {
  const notes = [...own, ...NOTES]
  for (const [mode, settings] of Object.entries(MODES)) {
    const p = make({ notes, settings, scores: notes.map((n) => mode === 'silent' ? NaN : n === own[0] ? 0.88 : 0.4) })
    const hint = await ask(p, text)
    assert.deepEqual([idsOf(hint), told(hint, notes)], [ids, summary ? [own[0].id] : []], `${mode}: ${text}`)
  }
}

test('a clear winner with evidence outside the model gives its summary, and only its own', async () => {
  const p = make()
  const hint = await ask(p)
  assert.equal(p.native.sent.length, 1)
  assert.deepEqual(idsOf(hint), ['m9'])
  assert.deepEqual(told(hint), ['m9'])
  assert.match(hint, /可能直接相关/)
  // The classic pass finds the same chat, and never gives a summary for so weak a match.
  const classic = await ask(make({ settings: { localModel: 'off' } }))
  assert.deepEqual([idsOf(classic), told(classic)], [['m9'], []])
})

test('a short update can use a unique topic in both visible fields, without opening unrelated summaries', async () => {
  const own = note('own', '后厨净水器试用', '净水器换了新滤芯，等复测报告。', -1)
  const notes = [own, ...NOTES]
  const q = '净水器有什么新进展吗'
  const scores = level({ own: 0.65, m1: 0.57 }, notes)
  assert.deepEqual(await answer(q, scores, { notes }), [['own'], ['own']])
  assert.deepEqual(await answer(q, scores, { notes, settings: { attachSummary: false } }), [['own'], []])
  assert.deepEqual(await answer(q, level({ own: 0.65, m1: 0.64 }, notes), { notes }), [['own'], []])
  const rival = [...notes, note('other', '装修计划', '准备安装净水器。', 30)]
  assert.deepEqual(judge(q, [...scores, 0.4], { notes: rival, chosen: ['own'] }), [['own'], []])
  assert.deepEqual(judge('净水器租赁有什么新进展吗', scores, { notes, chosen: ['own'] }), [['own'], []])
  assert.deepEqual(judge(q, scores, { notes, chosen: ['own'], read: q + '？' }), [['own'], []])
})

test('another task on the same subject keeps the title only, however high it scores', async () => {
  // Real scores. The first three score and lead like many right answers.
  for (const [text, id, scores] of [
    ['收银机抽屉弹不开', 'm12', '472 266 373 413 477 344 516 441 375 438 388 455 683 413 414 355 457 398 299 263 443 475 337 306'],
    ['团购券过期了能不能退', 'm16', '371 418 502 385 389 541 401 462 436 456 352 389 430 396 348 439 699 309 409 531 374 343 337 422'],
    ['音乐声音开多大合适', 'm22', '326 413 292 310 309 230 273 253 299 330 263 307 341 219 328 304 262 322 383 289 226 362 567 362'],
    ['外卖好评返现合不合规', 'm5', '352 506 409 423 483 645 410 434 474 485 381 496 420 424 356 471 547 353 373 409 361 364 319 417'],
    ['洗碗机占多大地方', 'm14', '337 391 328 362 421 331 396 337 378 343 387 387 361 297 569 319 282 423 365 283 336 402 343 380'],
    ['保温柜里的饭菜越放越烫', 'm14', '515 382 526 350 437 427 519 412 454 340 461 396 439 315 578 381 376 402 363 329 457 430 338 367'],
  ]) {
    const hint = await ask(make({ scores: numbers(scores) }), text)
    assert.deepEqual([idsOf(hint), told(hint)], [[id], []], text)
    assert.match(hint, /未必有关/, text)
  }
})

test('no evidence makes up for a low score, a close second or a level field', async () => {
  // The title and two points of the summary agree with this one.
  const backed = '抽油烟的风机不转'
  assert.deepEqual(await answer(backed, level({ m6: 0.63, m3: 0.5 })), [['m6'], ['m6']])
  assert.deepEqual(await answer(backed, level({ m6: 0.59 }, NOTES, 0.3)), [['m6'], []])
  assert.deepEqual(await answer(backed, level({ m6: 0.8, m3: 0.7 })), [['m6'], []])
  assert.deepEqual(await answer(backed, level({ m6: 0.8 }, NOTES, 0.63)), [['m6'], []])
  // Here only single characters agree, so the lead has to be wider.
  const loose = '充了钱卡里没多'
  assert.deepEqual(await answer(loose, level({ m7: 0.8, m3: 0.62 })), [['m7'], ['m7']])
  assert.deepEqual(await answer(loose, level({ m7: 0.8, m3: 0.67 })), [['m7'], []])
})

test('a project with only a few notes has nothing to stand out from', async () => {
  for (const size of [1, 2, 3, 5]) {
    const notes = [NOTES[9], ...NOTES.slice(0, size - 1)]
    assert.deepEqual(await answer(ASKED, level({ m9: 0.85 }, notes, 0.3), { notes }), [['m9'], []], String(size))
  }
  const notes = [NOTES[9], ...NOTES.slice(0, 5)]
  assert.deepEqual(await answer(ASKED, level({ m9: 0.85 }, notes, 0.3), { notes }), [['m9'], ['m9']])
})

test('one shared word is no evidence, and neither is what several notes share', async () => {
  for (const [why, text, id] of [
    ['only the subject returns', '储物柜买几格的合适', 'm21'],
    ['only the subject returns', '咖啡机旁边放什么装饰', 'm17'],
    ['one character', '冰库里的货都化了，门漏风', 'm0'],
    ['a repeated word and one point', '热敏纸打出来是空白', 'm12'],
    ['nothing in the title', '下月去体检的六个人是谁', 'm19'],
  ]) assert.deepEqual(await answer(text, level({ [id]: 0.73 })), [[id], []], why + ': ' + text)
  // 取 tells 叫号系统漏号 apart, until three other notes have it too.
  const others = ['取暖器太吵', '提取办公用品', '领取雨伞'].map((title, i) => note('c' + i, title, '还没有结论。', 30 + i))
  for (const count of [0, 1, 3]) {
    const notes = [...NOTES, ...others.slice(0, count)]
    assert.deepEqual(await answer(ASKED, [...REAL, 0.4, 0.4, 0.4], { notes }), [['m9'], count < 3 ? ['m9'] : []], String(count))
  }
})

test('what the note does not mention holds back a summary that only the engine asks for', () => {
  const notes = NOTES.map((n) => n.id === 'm9'
    ? { ...n, title: '会员名单导出丢行', summary: '用 Excel 重试时同一批写了两次，末尾几行被截掉。' } : n)
  const scores = level({ m9: 0.8 })
  for (const [text, open] of [
    ['名单尾巴上几个人被截没了', true], ['Excel 里名单尾巴上几个人被截没了', true],
    ['Safari 里名单尾巴上几个人被截没了', false], ['Excel 和 Safari 里名单尾巴上几个人被截没了', false],
    ['名单尾巴上 30 个人被截没了', false], ['导入的名单尾巴被截没了', false],
  ]) assert.deepEqual(judge(text, scores, { notes }), [['m9'], open ? ['m9'] : []], text)
  // 支付宝 is a name, not a payment.
  const refund = NOTES.map((n) => n.id === 'm9'
    ? { ...n, title: '支付宝退款到账慢', summary: '排队到次日才执行，改成实时调用并记录流水。' } : n)
  for (const [text, open] of [['钱退得慢，隔一日才记到', true], ['微信的钱退得慢，隔一日才记到', false], ['付款以后来得慢，隔一日才记到', false]]) {
    assert.deepEqual(judge(text, scores, { notes: refund }), [['m9'], open ? ['m9'] : []], text)
  }
})

test('the other direction, version, platform or product gets the title only, in every mode', async () => {
  const one = (title, summary) => [note('own', title, summary, -1)]
  const list = one('会员名单导出丢行', '断网重试时同一批写了两次，末尾几行被截掉，已改为分批校验。')
  await everyMode('会员名单导出又丢行，末尾几行被截掉', list, true)
  await everyMode('会员名单导入导出都丢行，末尾几行被截掉', list, true)
  await everyMode('会员名单导入时丢行，末尾几行被截掉', list, false)
  await everyMode('不是导出，是会员名单导入时末尾几行被截掉', list, false)
  await everyMode('会员名单导入时丢行，末尾几行被截掉\n```\n导出成功\n```', list, false)
  const upgrade = one('Flutter 升级到 3.19', '三个插件不兼容，替换了相机库，剩地图组件没改。')
  await everyMode('Flutter 升级到 3.19 后地图组件改完了吗', upgrade, true)
  await everyMode('Flutter 从 3.19 升到 3.24，地图组件要改吗', upgrade, true)
  await everyMode('Flutter 升级后地图组件还没改', upgrade, true)
  await everyMode('Flutter 升级到 3.24 后地图组件要改吗', upgrade, false)
  const push = one('安卓推送收不到', '厂商通道的证书过期，重新上传后恢复。')
  await everyMode('安卓推送又收不到，证书过期了吗', push, true)
  await everyMode('苹果推送收不到，证书过期了吗', push, false)
  const port = one('Postgres 端口冲突', '本地起不来，改用 5433 并更新了配置。')
  await everyMode('Postgres 端口又冲突，本地起不来', port, true)
  await everyMode('MySQL 端口冲突，本地起不来', port, false)
  const oil = one('烤箱火力弱', '点火针积碳，擦净后恢复。')
  await everyMode('烤箱火力又弱了，点火针要擦吗', oil, true)
  await everyMode('烤箱火力太强，点火针要擦吗', oil, false)
  await everyMode('烤箱火力太强，过一会儿火力又太弱，点火针要擦吗', oil, true)
  // Naming the whole chat counts for more than a word in its summary.
  const code = one('短信验证码延迟', '登录高峰时通道拥堵，已按失败率切换。')
  await everyMode('短信验证码延迟，注销账号时也一样', code, true)
  await everyMode('注销账号时验证码也延迟，通道拥堵吗', code, false)
})

test('taking up an old chat by name keeps its summary, whatever is added', async () => {
  const list = [note('own', '会员名单导出丢行', '断网重试时同一批写了两次，末尾几行被截掉，已改为分批校验。', -1)]
  for (const text of ['继续名单丢行的事', '继续会员名单导出丢行', '接着做「会员名单导出丢行」，顺便把导入也查一下', '说回会员名单导出丢行，导入也要改']) {
    await everyMode(text, list, true)
  }
  await everyMode('继续会员名单导入', list, false)
})

test('the subject alone gives no summary, a word about the matter does', async () => {
  const own = [note('own', '客服话术整理', '退款类问题统一先致歉再给处理时限，去掉了口头禅。', -1)]
  const notes = [...own, ...NOTES]
  // Without the engine, and with the real score for the first one.
  for (const settings of [{ localModel: 'off' }, { localModel: 'on' }]) {
    const options = { notes, settings }, scores = level({ own: 0.63 }, notes)
    assert.deepEqual(await answer('客服话术培训请谁来讲', scores, options), [['own'], []])
    assert.deepEqual(await answer('客服话术里退款类先说哪句', scores, options), [['own'], ['own']])
  }
  // Nothing points elsewhere where the title is named in full, or the note has all that is said.
  const list = [note('own', '会员名单导出丢行', '断网重试时同一批写了两次，末尾几行被截掉。', -1)]
  for (const text of ['会员名单导出丢行，明天再说', '名单丢行']) await everyMode(text, list, true)
  // A sure engine settles what the words leave open.
  for (const [score, open] of [[0.82, true], [0.7, false]]) {
    assert.deepEqual(judge('客服话术顺一遍', level({ own: score }, notes), { notes, chosen: ['own'], weak: false }), [['own'], open ? ['own'] : []])
  }
  // The same words, but the engine sees little likeness, or some.
  const near = [note('own', '图片上传方向颠倒', '手机竖拍的照片显示成横的，读取拍摄方向后再旋转。', -1), ...NOTES]
  const text = '手机图片上传到云盘怎么备份'
  assert.deepEqual(judge(text, level({ own: 0.5 }, near), { notes: near, chosen: ['own'], weak: false }), [['own'], []])
  assert.deepEqual(judge(text, level({ own: 0.7 }, near), { notes: near, chosen: ['own'], weak: false }), [['own'], ['own']])
})

test('several names together support a summary only if they lead to one chat and something else agrees', async () => {
  const lag = note('lag', 'game7 的 arc 版卡顿', '关掉光影后帧数稳定，等下次更新再试。', -1)
  const save = note('save', 'game7 的 arc 版存档丢失', '云同步覆盖了旧档，已从本机恢复。', 30)
  await everyMode('game7 的 arc 版更新了吗', [lag], true)
  await everyMode('game7 和 arc 哪个好玩', [lag], false)
  await everyMode('game7 好玩吗', [lag], false)
  // Two chats have both names. What else is said may still tell them apart.
  const notes = [lag, save, ...NOTES]
  for (const settings of Object.values(MODES).slice(0, 2)) {
    const run = async (text) => {
      const hint = await ask(make({ notes, settings, scores: notes.map(() => NaN) }), text)
      return [idsOf(hint).sort(), told(hint, notes)]
    }
    assert.deepEqual(await run('game7 的 arc 版又出问题了'), [['lag', 'save'], []])
    assert.deepEqual(await run('game7 的 arc 版光影关了，帧数还是不稳定'), [['lag', 'save'], ['lag']])
  }
  // The engine alone cannot tell them apart either, whatever its lead.
  const alike = notes.map((n) => n === save ? { ...n, summary: '帧数稳定后关掉同步，旧档从另一台电脑导回来了，费了不少功夫。' } : n)
  const sure = level({ lag: 0.88 }, alike)
  assert.deepEqual(judge('game7 的 arc 版关掉以后帧数稳定吗', sure, { notes: alike }), [['lag'], []])
  assert.deepEqual(judge('game7 的 arc 版光影关掉以后帧数稳定吗', sure, { notes: alike }), [['lag'], ['lag']])
  // Each name leads to another chat.
  const apart = [note('own', 'game7 掉帧', '关掉光影后帧数稳定。', -1), note('tabs', 'arc 标签页丢失', '同步冲突，已恢复。', 30)]
  await everyMode('game7 里光影关了，帧数还是不稳', [apart[0]], true)
  for (const settings of Object.values(MODES).slice(0, 2)) {
    const all = [...apart, ...NOTES]
    const hint = await ask(make({ notes: all, settings, scores: all.map(() => NaN) }), 'game7 和 arc 里光影关了，帧数还是不稳')
    assert.ok(idsOf(hint).includes('own'))
    assert.deepEqual(told(hint, all), [])
  }
})

test('the classic pass keeps its veto, except where it had met only scraps and the engine leaves no doubt', async () => {
  // Two stray pairs of the summary are worth an ID, but on purpose neither a claim nor details.
  const scraps = '材料登记过了，大屏没有动静'
  assert.deepEqual(await answer(scraps, level({ m2: 0.73 })), [['m2'], []])
  assert.deepEqual(await answer(scraps, level({ m2: 0.85, m3: 0.72 })), [['m2'], []])
  assert.deepEqual(await answer(scraps, level({ m2: 0.85 })), [['m2'], ['m2']])
  // No score makes up for having met the subject only.
  assert.deepEqual(await answer('供应商年会请谁参加', level({ m15: 0.95 })), [['m15'], []])
  // It had another chat in mind.
  assert.deepEqual(await answer('储物柜那边有烟，风抽不动，油腻得很', level({ m6: 0.85 })), [['m6'], []])
  // Its character table finds the title or the summary far off, or puts another note first.
  assert.deepEqual(await answer('想和同事互相顶班，店长要不要知道', level({ m3: 0.85 })), [['m3'], []])
  const text = '风机不转，烟排不出去，油又多'
  assert.deepEqual(await answer(text, level({ m6: 0.85 })), [['m6'], ['m6']])
  const notes = [...NOTES, note('fan', '后厨风扇', '抽油烟用的，换了新电机，不转了。', 30)]
  assert.deepEqual(await answer(text, level({ m6: 0.85 }, notes), { notes }), [['m6'], []])
})

test('beside a clear winner every other chat is a title', async () => {
  const pair = [
    note('slow', 'Redis 慢查询排查', '日志里有全量扫描，阻塞了其他请求，已换成分批读取。', 24),
    note('rate', 'Redis 缓存命中率下降', '商品详情的前缀不一致，统一后回到九成。', 25),
  ]
  const notes = [...NOTES, ...pair]
  const text = 'Redis 查一次就要扫很久，别人都被塞着'
  const hint = await ask(make({ notes, scores: [...NOTES.map(() => 0.4), 0.78, 0.58] }), text)
  assert.deepEqual(idsOf(hint), ['slow', 'rate'])
  assert.deepEqual(told(hint, notes), ['slow'])
  // Without a clear winner neither of them says more than its title.
  const close = await ask(make({ notes, scores: [...NOTES.map(() => 0.4), 0.78, 0.7] }), text)
  assert.deepEqual([idsOf(close), told(close, notes)], [['slow', 'rate'], []])
})

test('a long message and a late answer never give a summary', async () => {
  assert.deepEqual(await answer(`${ASKED}，${ASKED}，真的就是没了`, REAL), [['m9'], []])
  // Later than any limit of this script, and still within the time that Kettu allows.
  const late = make({ during: (p) => { p.clock.now += 450 } })
  const hint = await ask(late)
  assert.equal(late.native.sent.length, 1)
  // This paraphrase has no accepted word in common with m9. An on-time
  // model may confirm it, but a late answer cannot validate even the title.
  assert.deepEqual(idsOf(await ask(make({ settings: { localModel: 'off' } }))), ['m9'])
  assert.equal(hint, '')
  assert.deepEqual(judge(ASKED, REAL), [['m9'], ['m9']])
  assert.deepEqual(judge(ASKED, REAL, { started: Date.now() - 450 }), [['m9'], []])
})

test('an engine that has read only a part of the message does not vouch for all of it', async () => {
  // Quotes and code are not compared. The chat is found and scored all the same.
  for (const more of ['', '\n> 另一家店的事', '\n```\n隔壁那家的记录\n```']) {
    const p = make()
    const hint = await ask(p, ASKED + more)
    assert.equal(p.native.sent.length, 1, more)
    assert.equal(p.native.sent[0].q, ASKED, more)
    assert.deepEqual([idsOf(hint), told(hint)], [['m9'], more ? [] : ['m9']], more)
  }
  // Nor is what a caller leaves out before, such as the part that only tells what is asked.
  for (const more of ['，有啥影响吗', '，会造成什么后果', '\n```\nSafari 17 crashed\n```']) {
    assert.deepEqual(judge(ASKED + more, REAL, { read: ASKED }), [['m9'], []], more)
  }
  // A match by words keeps its own evidence, and can lose it.
  const literal = { chosen: ['m9'], weak: false }
  assert.deepEqual(judge('叫号系统漏号，断网时取号没上传，有啥影响吗', REAL, { read: '叫号系统漏号，断网时取号没上传', ...literal }), [['m9'], ['m9']])
  assert.deepEqual(judge('叫号系统的声音，有啥影响吗', REAL, { read: '叫号系统的声音', ...literal }), [['m9'], []])
})

test('settings, stale notes and revoked notes still decide what may be told', async () => {
  for (const settings of [{ attachSummary: false }, { summarize: false }]) {
    const hint = await ask(make({ settings }))
    assert.ok(!hint.includes(TOLD), JSON.stringify(settings))
  }
  // Something happened in the chat since the summary, or happens right now.
  const stale = NOTES.map((n) => n.id === 'm9' ? { ...n, dirty: true } : n)
  assert.ok(!(await ask(make({ notes: stale }))).includes(TOLD))
  for (const change of [{ state: 'running' }, { lastTurn: { endedAt: NOW - 1000, outcome: 'completed', durationMs: 1, changedFiles: null } }]) {
    const sessions = NOTES.map((n) => session(n.id, n.title, n.id === 'm9' ? change : {}))
    assert.ok(!(await ask(make({ sessions }))).includes(TOLD), JSON.stringify(change))
  }
  // Withdrawn while the engine was still scoring.
  const forgets = make({ during: (p) => p.hook('view.action', { view: 'home', action: 'forget', row: 'm9', locale: 'zh-CN' }) })
  assert.doesNotMatch(await ask(forgets), /叫号系统漏号/)
  const hides = make({ during: async (p) => {
    p.setSetting('attachSummary', false)
    await p.emit('settings.changed', { key: 'attachSummary', secret: false, value: false })
  } })
  assert.ok(!(await ask(hides)).includes(TOLD))
  // A secret in an old summary is redacted before it is compared or shown.
  const secret = NOTES.map((n) => n.id === 'm9' ? { ...n, summary: n.summary + ' token=abcd1234secret' } : n)
  assert.doesNotMatch(await ask(make({ notes: secret })), /abcd1234secret/)
})

test('later messages of a chat still get a title at most', async () => {
  const p = make()
  const lastTurn = { endedAt: NOW - 1000, outcome: 'completed', durationMs: 1, changedFiles: null }
  await p.emit('session.created', { session: session('query') })
  for (const text of [ASKED, '说回之前的叫号系统漏号']) {
    const hint = await ask(p, text, { lastTurn })
    assert.ok(!hint.includes(TOLD), text)
  }
  assert.equal(p.native.sent.length, 0)
})

test('a title beside a clear match stays unconfirmed, and can be asked for by name once', async () => {
  const pair = [
    note('slow', 'Redis 慢查询排查', '日志里有全量扫描，阻塞了其他请求，已换成分批读取。', 24),
    note('rate', 'Redis 缓存命中率下降', '商品详情的前缀不一致，统一后回到九成。', 25),
  ]
  const notes = [...NOTES, ...pair]
  const links = async (p) => { await p.advance(0); return p.storage.get('state').links }
  const lastTurn = { endedAt: NOW - 1000, outcome: 'completed', durationMs: 1, changedFiles: null }
  const p = make({ notes, scores: [...NOTES.map(() => 0.4), 0.78, 0.58] })
  const first = await ask(p, 'Redis 查一次就要扫很久，别人都被塞着')
  assert.deepEqual([idsOf(first), told(first, notes)], [['slow', 'rate'], ['slow']])
  assert.deepEqual(await links(p), [['query', 'slow'], ['query', 'rate', 'weak']])
  // The clear one was given in full, so naming it again adds nothing. The other one was a mere title.
  assert.equal(await ask(p, '说回之前的 Redis 慢查询排查', { lastTurn }), '')
  const again = await ask(p, '说回之前的 Redis 缓存命中率下降', { lastTurn })
  assert.deepEqual([idsOf(again), told(again, notes)], [['rate'], []])
  assert.deepEqual(await links(p), [['query', 'slow'], ['query', 'rate']])
  assert.equal(await ask(p, '说回之前的 Redis 缓存命中率下降', { lastTurn }), '')

  // The same goes for a clear match whose summary was held back, here without any engine.
  const own = [note('own', '会员名单导出丢行', '断网重试时同一批写了两次，末尾几行被截掉。', -1), ...NOTES]
  const classic = make({ notes: own, settings: { localModel: 'off' } })
  assert.deepEqual(told(await ask(classic, '会员名单导入时丢行，末尾几行被截掉'), own), [])
  assert.deepEqual(await links(classic), [['query', 'own', 'weak']])
  assert.deepEqual(idsOf(await ask(classic, '说回之前的会员名单导出丢行', { lastTurn })), ['own'])
  // A clear match with its summary is settled from the start.
  const settled = make({ notes: own, settings: { localModel: 'off' } })
  assert.deepEqual(told(await ask(settled, '会员名单导出又丢行，末尾几行被截掉'), own), ['own'])
  assert.deepEqual(await links(settled), [['query', 'own']])
  assert.equal(await ask(settled, '说回之前的会员名单导出丢行', { lastTurn }), '')
})

test('a second high score needs a distinct subject, and details require the whole pair', () => {
  const notes = [
    note('day', '中旬库房温度', '中旬均值为18度。', 0),
    note('night', '下旬库房温度', '下旬均值为16度。', 1),
    ...NOTES.slice(2),
  ]
  const scores = level({ day: 0.82, night: 0.8 }, notes)
  const pick = (question, whole = true, pool = notes, values = scores) =>
    Array.from(inner.decide(pool, values, [pool[0]], false, new Set(), 2, false, question, Date.now(), whole).chosen)
  assert.deepEqual(pick('中旬库房温度是多少').map(n => n.id), ['day'])
  const q = '中旬和下旬的库房温度相差多少'
  const both = pick(q)
  assert.deepEqual(both.map(n => n.id), ['day', 'night'])
  assert.equal(both[1].summary, notes[1].summary)
  assert.ok(inner.upheld(both[1], q, false, notes, both))
  assert.ok(!inner.upheld(both[1], q, false, notes, [both[1]]))
  assert.ok(!inner.upheld(both[1], q + '，另做一件事', false, notes, both))
  assert.ok(!pick(q, false)[1].summary)
  const hidden = notes.map(n => n.id === 'night' ? { ...n, summary: '均值为16度。', words: '下旬' } : n)
  assert.ok(!pick(q, true, hidden)[1].summary)
  assert.equal(pick(q, true, notes, level({ day: 0.82, night: 0.8, m2: 0.79 }, notes)).length, 1)
})
