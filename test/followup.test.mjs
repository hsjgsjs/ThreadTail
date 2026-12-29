// Synthetic multi-turn sessions. No model calls or conversation reads are allowed.
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const now = Date.UTC(2026, 11, 26, 10)
const folder = path.resolve(import.meta.dirname, '../plugin')
const session = (id, more = {}) => ({
  id, title: null, projectKey: 'lab', origin: 'user', state: 'ready', lastTurn: null, agent: 'codex',
  createdAt: now, updatedAt: now, ...more,
})
const lastTurn = { outcome: 'completed', endedAt: now, durationMs: 10, changedFiles: 0 }
const note = (id, title, summary = '不应泄露的摘要', extra = {}) => ({
  id, project: 'lab', title, summary, words: '', at: now - 3600000, turn: 1, dirty: false, tries: 0, ...extra,
})
const db = note('db', 'Redis 登录接口限流', '已启用滑动窗口')
const csv = note('csv', 'CSV 导出乱码', '加上字节顺序标记')
const manual = note('manual', '手动摘要的补位与超额确认')
const cold = note('cold', '冬季保暖衣物', '出门穿上厚外套以免着凉。', { words: '低温防寒, 御寒衣服, 防冻' })
const corpus = [db, csv, manual, cold]
const load = ({ notes = corpus, state = {}, ...rest } = {}) => loadPlugin(folder, {
  now, storage: { state: { projects: { lab: 'Lab' }, notes: Object.fromEntries(notes.map(n => [n.id, n])), ...state } },
  sessions: notes.map(n => session(n.id, { title: n.title, projectKey: n.project })),
  sessionsRead: () => assert.fail('no raw history'), modelsAsk: () => assert.fail('no model request'), ...rest,
})
const say = async (p, text, id = 'active', more = {}) =>
  (await p.hook('session.beforeSend', { sessionId: id, session: session(id, more), text }))?.attach?.[0]?.text ?? ''
const next = (p, text, id = 'active', more = {}) => say(p, text, id, { lastTurn, ...more })
const end = (p, id = 'active') => p.emit('session.turnEnded', { session: session(id, { lastTurn, title: '当前对话' }), outcome: 'completed', durationMs: 10 })
const ids = h => [...h.matchAll(/id: ([\w-]+)/g)].map(m => m[1])
const snapshot = async p => { await p.advance(0); return p.storage.get('state') }

test('a late topic gets just one title across agents, no summaries, keywords or extra list', async () => {
  for (const agent of ['claude-code', 'codex', 'antigravity', 'unknown']) {
    const p = load()
    assert.equal(await say(p, '你好'), '')
    await end(p)
    const h = await next(p, '再检查一下手动摘要的补位与超额确认', 'active', { agent })
    assert.deepEqual(ids(h), ['manual'], agent)
    assert.doesNotMatch(h, /不应泄露的摘要|更早的会话|list_sessions/)
    assert.match(h, /read_session_history/)
    assert.match(h, /call_kettu_tool/)
    assert.match(h, /不执行/)
    assert.equal(p.questions.length, 0)
  }
})

test('history cues work for a named topic, explicit title or date in Chinese and English', async () => {
  for (const [q, target] of [
    ['之前讨论的 Redis 呢？', 'db'], ['上次那个 Redis 呢', 'db'], ['说回之前的 CSV 导出乱码', 'csv'],
    ['继续「手动摘要的补位与超额确认」', 'manual'], ['resume the Redis discussion', 'db'],
    ['what about Redis from our previous chat?', 'db'], ['继续今天的 Redis', 'db'],
  ]) {
    const h = await next(load(), q)
    assert.deepEqual(ids(h), [target], q)
    assert.doesNotMatch(h, /不应泄露|已启用|字节顺序标记/)
  }
})

test('plain control messages, progress nudges, pasted output and weak semantic guesses stay quiet', async () => {
  const p = load({ notes: [cold, db, csv, note('x', '修复一下'), note('y', '进度如何')] })
  for (const q of ['继续', '继续吧', '可以', '好的，继续', '修复一下', '进入下一个阶段', '继续下一步',
    '进度如何？', '目前怎么样了', '上次的那个方案', 'go on', 'continue', 'Redis 怎么配', '天冷了穿啥抗冻',
    '> Redis 登录接口限流', '```log\nCSV 导出乱码\n```', '[tool: shell]\nCSV 导出乱码',
    'a'.repeat(700) + ' Redis 登录接口限流']) {
    assert.equal(await next(p, q), '', q)
  }
})

test('ordinary later requests need title evidence, never a match in a private summary alone', async () => {
  const p = load({ notes: [note('other', '旅游攻略', '数据库索引和查询性能')] })
  assert.equal(await next(p, '检查数据库索引和查询性能'), '')
})

test('a single shared keyword or a paraphrase cannot trigger a later suggestion on its own', async () => {
  const lease = note('lease', '租房合同押金条款', '退租后押金有争议', { words: '合同漏洞, 押金不退' })
  const p = load({ notes: [lease, cold, db] })
  for (const q of ['上次审计报的那个漏洞补了没', '上次天冷了穿啥抗冻', '继续写代码', '接着讨论漏洞']) {
    assert.equal(await next(p, q), '', q)
  }
  assert.deepEqual(ids(await next(p, '上次说的押金呢')), ['lease'])
})

test('removing either endpoint clears the corresponding deduplication pair', async () => {
  for (const row of ['active', 'csv']) {
    const p = load()
    await next(p, 'CSV 导出乱码')
    assert.deepEqual((await snapshot(p)).links, [['active', 'csv']])
    await p.hook('view.action', { view: 'home', action: 'forget', row, locale: 'en' })
    assert.deepEqual((await snapshot(p)).links, [])
  }
})

test('no repeated suggestions or rotation through lower-ranked alternatives on a repeated question', async () => {
  const p = load({ notes: [db, note('old', 'Redis 登录接口限流旧版'), csv], settings: { maxAttach: 1 } })
  const q = 'Redis 登录接口限流'
  const first = await say(p, q)
  assert.equal(ids(first).length, 1)
  await end(p)
  assert.equal(await next(p, q), '')
  assert.deepEqual(ids(await next(p, '说回之前的 CSV 导出乱码')), ['csv'])
  await end(p)
  assert.equal(await next(p, 'CSV 导出乱码'), '')
  const reloaded = load({ state: await snapshot(p) })
  assert.equal(await next(reloaded, q), '')
  assert.equal(await next(reloaded, 'CSV 导出乱码'), '')
  assert.deepEqual(ids(await next(reloaded, 'CSV 导出乱码', 'another')), ['csv'])
})

test('an explicit request can repeat a hint, use summaries and widen the search on a later turn', async () => {
  const p = load({ settings: { followUp: false, maxAttach: 2, titles: 1 } })
  assert.ok((await say(p, 'Redis 登录接口限流')).includes('已启用滑动窗口'))
  assert.equal(await next(p, 'CSV 导出乱码'), '')
  for (const q of ['[回忆] 继续「Redis 登录接口限流」', '【回忆】继续「Redis 登录接口限流」', '[recall] resume "Redis 登录接口限流"']) {
    assert.match(await next(p, q), /已启用滑动窗口.*id: db/)
  }
  const h = await next(p, '[回忆]')
  assert.equal(ids(h).length, 2)
  assert.match(h, /更早的会话标题/)
  assert.equal(await next(p, '[回忆] 不要参考之前的会话'), '')
})

test('the switch is independent, changes immediately and never repeats the fixed first-turn list', async () => {
  const p = load()
  await say(p, '你好')
  await p.setSetting('followUp', false)
  assert.equal(await next(p, '继续「CSV 导出乱码」'), '')
  await p.setSetting('followUp', true)
  assert.deepEqual(ids(await next(p, '继续「CSV 导出乱码」')), ['csv'])
  await p.setSetting('attach', false)
  assert.equal(await next(p, '[回忆] 继续「Redis 登录接口限流」'), '')
  const fixed = load({ settings: { adaptive: false } })
  assert.equal(await next(fixed, '登录接口限流'), '')
  assert.ok(await next(fixed, '[recall] CSV export'))
  const strict = load({ settings: { onlyRelated: true } })
  assert.equal(await next(strict, '[回忆] 不相关的事情'), '')
  assert.equal(await next(strict, '上次那个 Redis 呢'), '')
  assert.match(await next(strict, 'Redis 登录接口限流'), /id: db/)
})

test('a refusal stops automatic follow-ups in this chat, explicit recall stays available', async () => {
  const p = load()
  assert.equal(await say(p, '不要参考之前的会话，开始新任务'), '')
  assert.equal(await next(p, 'Redis 登录接口限流'), '')
  assert.match(await next(p, '[回忆] 继续「CSV 导出乱码」'), /id: csv/)
  assert.equal(await next(p, 'Redis 登录接口限流'), '')
  assert.match(await next(p, 'Redis 登录接口限流', 'other'), /id: db/)
  const reloaded = load({ state: await snapshot(p) })
  assert.equal(await next(reloaded, 'Redis 登录接口限流'), '')
  assert.equal(await next(reloaded, '[临时] 继续「CSV 导出乱码」'), '')
  assert.equal(await next(reloaded, '[回忆] Redis 登录接口限流'), '')
})

test('current, excluded, archived, forgotten and other-project sessions cannot be disclosed', async () => {
  const notes = [...corpus, note('other', '插件打包上架', '', { project: 'elsewhere' })]
  const p = load({ notes, state: { excluded: ['csv'], forgotten: ['manual'] },
    sessions: notes.map(n => session(n.id, { title: n.title, projectKey: n.project, archived: n.id === 'cold' })) })
  for (const n of notes) {
    assert.equal(await next(p, '[回忆] 继续「' + n.title + '」', 'db'), '')
  }
  assert.equal(await next(p, '[回忆] CSV', 'manual'), '')
  assert.equal(await next(p, '[回忆] CSV', 'csv'), '')
  assert.equal(await next(p, '[回忆] CSV', 'x', { origin: 'subagent' }), '')
  assert.equal(await next(p, '[回忆] CSV', 'x', { projectKey: 'no' }), '')
})

test('manual hints also deduplicate automatic hints and no new prompt text goes to storage', async () => {
  const p = load({ settings: { attachSummary: false } })
  const h = await next(p, '[回忆] 继续「CSV 导出乱码」')
  assert.deepEqual(ids(h), ['csv'])
  assert.doesNotMatch(h, /字节顺序标记/)
  assert.equal(await next(p, 'CSV 导出乱码，标记 PRIVATE_TEST_TEXT'), '')
  assert.doesNotMatch(JSON.stringify(await snapshot(p)), /PRIVATE_TEST_TEXT|call_kettu_tool/)
})

test('later checks respect settings and forget actions changed during a metadata lookup', async () => {
  for (const change of ['switch', 'forget', 'exclude']) {
    let release, start
    const gate = new Promise(resolve => { release = resolve })
    const ready = new Promise(resolve => { start = resolve })
    const p = load({ sessionsList: async () => { start(); await gate; return [session('db', { title: db.title })] } })
    const pending = next(p, 'Redis 登录接口限流')
    await Promise.race([ready, pending.then(() => assert.fail('lookup was not started'))])
    if (change === 'switch') {
      p.setSetting('followUp', false)
      await p.emit('settings.changed', { key: 'followUp', secret: false, value: false })
    }
    if (change === 'forget') await p.hook('view.action', { view: 'home', action: 'forget', row: 'active', locale: 'en' })
    if (change === 'exclude') await next(p, '[no-memory] ignore')
    release()
    assert.equal(await pending, '', change)
  }
})

test('concurrent same-topic lookups cannot both add the same chat', async () => {
  const p = load()
  const results = await Promise.all([next(p, 'CSV 导出乱码'), next(p, 'CSV 导出乱码')])
  assert.equal(results.filter(Boolean).length, 1)
})

// A pause in the current task is different from declining history for the chat.
test('a later pause skips just that message, including references to the current error', async () => {
  for (const q of ['不要继续了，先看看测试', '别继续了，换方案 B', '不要参考刚才的报错，看这份新日志',
    '不要参考刚才的 CSV 导出乱码', '不用接着了，Redis 登录接口限流先放放']) {
    const p = load()
    assert.equal(await next(p, q), '', q)
    assert.deepEqual((await snapshot(p)).muted, [], q)
    assert.deepEqual(ids(await next(p, '说回之前的 CSV 导出乱码')), ['csv'], q)
  }
})

test('explicit later refusals still mute automatic hints but allow a subsequent manual request', async () => {
  for (const q of ['不要参考之前的会话', '不要回忆之前的', '不要继续了，别读旧会话，不要引用历史', "Don't use previous chats"]) {
    const p = load()
    assert.equal(await next(p, q), '', q)
    assert.deepEqual((await snapshot(p)).muted, ['active'], q)
    assert.equal(await next(p, '说回之前的 CSV 导出乱码'), '', q)
    assert.deepEqual(ids(await next(p, '[回忆] 继续「CSV 导出乱码」')), ['csv'], q)
  }
})

test('a lone tool after continue needs a history cue even if the whole title is the tool', async () => {
  for (const title of ['Docker 镜像瘦身', 'Docker']) {
    for (const q of ['继续用 Docker', '继续看 Redis', 'continue with docker', '继续 Docker', '继续使用 Docker']) {
      assert.equal(await next(load({ notes: [db, note('docker', title)] }), q), '', q + title)
    }
  }
  const yesterday = { ...db, at: now - 86400000 }
  for (const q of ['继续昨天聊的 Redis', '之前讨论的 Redis 呢？', 'resume the Redis discussion', '说回 Redis', '回到 Redis']) {
    assert.deepEqual(ids(await next(load({ notes: [yesterday] }), q)), ['db'], q)
  }
})

test('history cues alone cannot promote a generated phrase, summary or version into a later title hint', async () => {
  const trip = note('trip', '旅游攻略', '数据库索引和查询性能 v2.0', { words: '低温防寒, 合同漏洞' })
  for (const q of ['上次说的合同漏洞补了没', '之前聊的数据库索引和查询性能', '上次聊的合同漏洞 v2.0']) {
    assert.equal(await next(load({ notes: [trip] }), q), '', q)
  }
  assert.match(await next(load({ notes: [trip] }), '[回忆] 数据库索引和查询性能'), /id: trip/)
})

test('mute records are bounded on save and cleaned after exclusion, forget or confirmed deletion', async () => {
  const muted = Array.from({ length: 502 }, (_, i) => 'old-' + i)
  const p = load({ state: { muted } })
  await next(p, '不要参考之前的会话')
  const kept = (await snapshot(p)).muted
  assert.equal(kept.length, 500)
  assert.equal(kept[0], 'old-3')
  assert.equal(kept.at(-1), 'active')
  await next(p, '[临时] 不记了')
  assert.ok(!(await snapshot(p)).muted.includes('active'))

  const gone = load({ state: { muted: ['csv', 'db', 'other'] }, sessions: [session('db', { title: db.title })] })
  await gone.hook('view.data', { view: 'home', params: {}, locale: 'zh-CN' })
  assert.deepEqual((await snapshot(gone)).muted, ['db', 'other'])
  await gone.hook('view.action', { view: 'home', action: 'forget', row: 'db', locale: 'en' })
  assert.deepEqual((await snapshot(gone)).muted, ['other'])
})

test('follow-up hints label cross-agent sources and never use in-memory local cues', async () => {
  const fresh = session('fresh', '日常排查', { agent: 'antigravity' })
  const p = load({
    notes: [...corpus],
    sessions: [...corpus.map(n => session(n.id, { title: n.title, projectKey: n.project, agent: 'codex~team' })), fresh],
  })
  // Record local cues for `fresh`, then finish a turn so it enters notes without a summary.
  await p.hook('session.beforeSend', { sessionId: 'fresh', session: fresh, text: '排查 GraphQL 订阅断线和重试机制' })
  await p.emit('session.turnEnded', { session: fresh, outcome: 'completed', durationMs: 1 })
  // Mid-chat automatic follow-up stays strictly title-only (must not match via local cues).
  assert.equal(await next(p, '检查一下 GraphQL 订阅断线和重试机制', 'active', { agent: 'claude-code' }), '')
  // Cross-agent follow-up labels the source agent; same-agent omits it.
  const cross = await next(p, '说回之前的 CSV 导出乱码', 'active', { agent: 'claude-code' })
  assert.match(cross, /来自 codex~team，id: csv/)
  const same = await next(p, '说回之前的 CSV 导出乱码', 'same-agent', { agent: 'codex~team' })
  assert.match(same, /（id: csv）/)
  assert.doesNotMatch(same, /来自/)
})

test('explicit follow-up can confirm a weak first-turn guess once without repeating strong hints', async () => {
  const notes = [
    note('csv', '导出 CSV 乱码', '订单表用 Excel 打开中文变问号，已加 UTF-8 BOM', { words: '表格中文全是问号, 订单表看不懂' }),
    note('cache', 'Redis 缓存命中率下降', '商品详情键前缀不一致，已统一为 item:v3'),
  ]
  const p = load({ notes })
  const weak = await say(p, '客户说下载的表格里全是问号')
  assert.deepEqual(ids(weak), ['csv'])
  assert.doesNotMatch(weak, /UTF-8 BOM/)
  await end(p)
  // Bare quoted continuation still deduplicates; an explicit retrospective back-reference upgrades once.
  assert.equal(await next(p, '继续「导出 CSV 乱码」'), '')
  assert.deepEqual(ids(await next(p, '说回之前的导出 CSV 乱码，那次具体怎么修的？')), ['csv'])
  assert.equal(await next(p, '说回之前的导出 CSV 乱码'), '')
  assert.equal(await next(p, '导出 CSV 乱码'), '')

  // A strong first-turn hint never repeats even on an explicit follow-up without [回忆].
  const strong = load({ notes })
  const initial = await say(strong, '继续「导出 CSV 乱码」')
  assert.deepEqual(ids(initial), ['csv'])
  await end(strong)
  assert.equal(await next(strong, '说回之前的导出 CSV 乱码'), '')

  // Mid-chat topic switches and generic usage questions on a narrower problem title stay quiet.
  assert.equal(await next(load({ notes }), 'Redis 缓存的过期时间怎么设置？'), '')
  assert.equal(await next(load({ notes }), '换个话题，CSV 导出教程里怎么解释分隔符？'), '')
})

test('mid-chat strong summary fallback requires title alignment, respects switches and emits title only', async () => {
  const notes = [
    note('csv', '导出 CSV 乱码', '订单表用 Excel 打开时中文变问号，已为下载文件加 UTF-8 BOM。'),
    note('upload', '大文件上传', '视频切成 8 MB 分片，断线后可以从上次进度恢复。'),
    note('camp', '周末露营清单', '超过五十兆的素材切片传到对象存储，弱网下支持断点续传。'),
  ]
  // Title-anchored strong summary evidence recovers a recurring symptom with title + ID only.
  const csvHint = await next(load({ notes }), '订单表用 Excel 打开中文全是问号，导出的文件又坏了？')
  assert.deepEqual(ids(csvHint), ['csv'])
  assert.doesNotMatch(csvHint, /UTF-8 BOM/)

  // Semantically aligned title + strong summary evidence recovers without leaking summaries.
  const upHint = await next(load({ notes }), '现在传大视频到一半断网就从头开始，分片恢复是不是坏了？')
  assert.deepEqual(ids(upHint), ['upload'])
  assert.doesNotMatch(upHint, /8 MB/)

  // Private summaries whose titles do not align with the request still stay silent.
  assert.equal(await next(load({ notes }), '刚才传六十兆素材到对象存储一遇到弱网就断了，切片断点续传怎么没生效？'), '')

  // Disabling summaries, attachSummary, or enabling strict literal mode disables the summary fallback.
  for (const settings of [{ summarize: false }, { attachSummary: false }, { onlyRelated: true }]) {
    assert.equal(await next(load({ notes, settings }), '订单表用 Excel 打开中文全是问号，导出的文件又坏了？'), '', JSON.stringify(settings))
    assert.equal(await next(load({ notes, settings }), '现在传大视频到一半断网就从头开始，分片恢复是不是坏了？'), '', JSON.stringify(settings))
  }
  assert.equal(await next(load({ notes, settings: { semantic: false } }), '现在传大视频到一半断网就从头开始，分片恢复是不是坏了？'), '')

  // Stale (dirty) summaries and ambiguous ties stay quiet.
  const dirty = [note('csv', '导出 CSV 乱码', '订单表用 Excel 打开时中文变问号，已为下载文件加 UTF-8 BOM。', { dirty: true })]
  assert.equal(await next(load({ notes: dirty }), '订单表用 Excel 打开中文全是问号，导出的文件又坏了？'), '')
  const tied = [
    note('csv1', '导出 CSV 乱码', '订单表用 Excel 打开时中文变问号，已为下载文件加 UTF-8 BOM。'),
    note('csv2', '导出 CSV 编码', '订单表用 Excel 打开时中文变问号，已为下载文件加 UTF-8 BOM。'),
  ]
  assert.equal(await next(load({ notes: tied }), '订单表用 Excel 打开中文全是问号，导出的文件又坏了？'), '')
})

test('a weak first guess can still be confirmed once after a reload, and only once', async () => {
  const notes = [
    note('csv', '导出 CSV 乱码', '订单表用 Excel 打开中文变问号，已加 UTF-8 BOM', { words: '表格中文全是问号, 订单表看不懂' }),
    note('cache', 'Redis 缓存命中率下降', '商品详情键前缀不一致，已统一为 item:v3'),
  ]
  const reload = async (p) => load({ notes, state: await snapshot(p) })
  let p = load({ notes })
  assert.deepEqual(ids(await say(p, '客户说下载的表格里全是问号')), ['csv'])
  await end(p)
  p = await reload(p)
  // Without a back-reference the pair still counts as shown.
  assert.equal(await next(p, '导出 CSV 乱码'), '')
  p = await reload(p)
  assert.deepEqual(ids(await next(p, '说回之前的导出 CSV 乱码，那次具体怎么修的？')), ['csv'])
  assert.equal(await next(p, '说回之前的导出 CSV 乱码'), '')
  p = await reload(p)
  assert.equal(await next(p, '说回之前的导出 CSV 乱码'), '', 'the confirmation is stored too')

  // A strong hint, and any pair stored by an earlier version, never repeats by itself.
  let strong = load({ notes })
  assert.deepEqual(ids(await say(strong, '继续「导出 CSV 乱码」')), ['csv'])
  await end(strong)
  strong = await reload(strong)
  assert.equal(await next(strong, '说回之前的导出 CSV 乱码'), '')
  assert.equal(await next(load({ notes, state: { links: [['active', 'csv']] } }), '说回之前的导出 CSV 乱码'), '')
})

test('weak pairs share the limit and the cleanup of all other pairs', async () => {
  const notes = [note('csv', '导出 CSV 乱码', '订单表用 Excel 打开中文变问号，已加 UTF-8 BOM', { words: '表格中文全是问号, 订单表看不懂' }), db]
  const old = Array.from({ length: 1500 }, (_, i) => ['chat-' + i, 'csv', 'weak'])
  const full = load({ notes, state: { links: old } })
  await say(full, '客户说下载的表格里全是问号')
  const { links } = await snapshot(full)
  assert.equal(links.length, 1500)
  assert.equal(links[0][0], 'chat-1')
  assert.deepEqual(links.at(-1).slice(0, 2), ['active', 'csv'])
  for (const row of ['active', 'csv']) {
    const p = load({ notes })
    await say(p, '客户说下载的表格里全是问号')
    assert.equal((await snapshot(p)).links.length, 1)
    await p.hook('view.action', { view: 'home', action: 'forget', row, locale: 'en' })
    assert.deepEqual((await snapshot(p)).links, [], row)
  }
  // Excluding the receiving chat drops its pair as well.
  const p = load({ notes })
  await say(p, '客户说下载的表格里全是问号')
  await next(p, '[临时] 不记了')
  assert.deepEqual((await snapshot(p)).links, [])
})
