// Reproducible continuation cases, using the local calendar and a synthetic mixed project.
// node dev/continuity.mjs [unpacked plugin] [--verbose]
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'
const folder = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) ?? path.join(import.meta.dirname, '../plugin'))
const local = (day, hour) => new Date(2026, 11, day, hour, 30).getTime()
const now = local(26, 10)
const base = { projectKey: 'lab', origin: 'user', state: 'ready', lastTurn: null }
const data = [
  ['last', 26, 9, '照片批量整理', '已按拍摄日期归档，重复图片待确认。'],
  ['fresh', 26, 8, 'Kettu 记忆插件 1.5', '已完成向量匹配。'],
  ['near', 25, 23, '地铁通勤路线', '讨论过两个换乘方案。'],
  ['prev', 25, 17, 'Kettu 记忆插件 1.4', '修复摘要清除问题。'],
  ['cache', 24, 14, 'Redis 慢查询排查', '慢日志里发现长命令，准备压测。'],
  ['sql', 23, 16, 'Postgres 数据迁移', '已验证旧表。'],
  ['git', 22, 9, 'Git 分支整理', '核对了待合并的分支。'],
  ['past', 19, 22, 'Kettu 记忆插件 1.3', '完成短摘要。'],
  ['piano', 18, 9, '练琴计划', '还没试过新指法。'],
  ['other', 16, 15, '导出 CSV', '解决了乱码。'],
]
const notes = data.map(([id, day, hour, title, summary]) => ({
  id, title, summary, at: local(day, hour), project: 'lab', turn: 1, dirty: false, tries: 0,
}))
const cases = [
  ['继续', 'last'], ['接着做吧', 'last'], ['继续上一个会话', 'last'], ['上次做到哪了？', 'last'],
  ['按刚才说的第二个方案来', 'last'], ['进入下一个阶段', 'last'], ['pick up where we left off', 'last'],
  ['继续 Redis', 'cache'], ['上次那个 Postgres 呢', 'sql'], ['继续聊 Git', 'git'],
  ['继续上次的练琴计划', 'piano'], ['接着做「导出 CSV」', 'other'], ['resume the Redis discussion', 'cache'],
  ['继续昨天聊的 Kettu 记忆插件', 'prev'], ['前天那个会话', 'cache'], ['接着上周的 Kettu 记忆插件', 'past'],
  ['[回忆] 2026-12-25 的 Kettu 记忆插件', 'prev'], ['继续「Kettu 记忆插件 1.4」', 'prev'],
  ['resume yesterday’s Kettu conversation', 'prev'], ['[回忆] 昨天', 'near', 'prev'],
  ['继续 Rust'], ['继续聊火星探测'], ['上次那个 Scala 呢'], ['继续按钮'], ['上次登录时间'],
  ['之前是什么意思'], ['继续用英文回答'], ['继续写首诗'], ['点击继续按钮没反应'],
  ['continue in Python'], ['接着昨天聊的 Redis'], ['[回忆] 2026-12-20'], ['继续「不存在的会话」'],
  ['[临时] 继续上次的 Git'], ['昨天的天气如何'], ['什么是上一季度'],
]
let trials = 0, correct = 0, clean = 0, silent = 0, errors = 0, wrongDetails = 0, chars = 0
const plugin = loadPlugin(folder, {
  now, storage: { state: { notes: Object.fromEntries(notes.map(n => [n.id, n])), projects: { lab: 'lab' } } },
  sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
  sessionsRead: () => { throw Error('unexpected raw history read') },
})
for (const [i, [text, ...expected]] of cases.entries()) {
  const id = 'q' + i
  const res = await plugin.hook('session.beforeSend', { sessionId: id, session: { ...base, id }, text })
  const hint = res?.attach[0].text ?? ''
  chars += Array.from(hint).length
  const ids = [...hint.matchAll(/id: (\w+)/g)].map(m => m[1])
  const wrong = notes.some(n => !expected.includes(n.id) && hint.includes(n.summary))
  if (wrong) wrongDetails++
  if (expected.length) {
    trials++
    if (expected[0] === ids[0]) correct++
    if (ids.join() === expected.join()) clean++
  } else {
    silent++
    if (hint) errors++
  }
  if (process.argv.includes('--verbose') && (ids.join() !== expected.join() || wrong)) console.log({ text, expected, ids, wrong })
}
console.log(JSON.stringify({ trials, correct, clean, silent, errors, wrongDetails, chars }))
if (correct !== trials || clean !== trials || errors || wrongDetails) process.exitCode = 1
