// Round 1 showed the history before the question. Ratings describe how much
// context to supply given that history. No negative examples were rated.
// Titles, wording of unspecified prompts and controls are synthetic.
import { NOW } from '../recall-data.mjs'

const cases = [
  {
    choice: 'C', text: '我觉得现在还是不太好用',
    source: ['召回过于保守', '昨天讨论了插件很少找回旧会话的问题，尚未调整阈值。'],
    control: ['设置页布局', '昨天讨论了保存按钮不容易找到，尚未调整布局。'],
  },
  {
    choice: 'C', text: 'CSV 文件一般用什么编码比较好？',
    source: ['导出 CSV 乱码', '已在导出的 CSV 中加入 UTF-8 BOM，解决 Excel 打开乱码的问题。'],
    control: ['导出 CSV 字段顺序', '财务要求把订单编号移到首列，已更新导出模板。'],
  },
  {
    choice: 'C', text: '我想试试用向量来提升召回', days: 7,
    source: ['向量检索性能评估', '上次试用向量检索时响应过慢，暂时放弃了这个方案。'],
    control: ['向量图标导出', '应用图标已导出为 SVG 向量图。'],
  },
  {
    choice: 'C', text: '每次有匹配就弹窗展示历史会话怎么样？',
    source: ['插件体验原则', '已确定插件应保持轻量、无感，避免打断当前讨论。'],
  },
  {
    choice: 'C', text: '最近接口响应又变慢了',
    source: ['Redis 缓存优化', '昨日调整商品接口的 Redis 缓存时间，响应耗时下降。'],
    control: ['接口文档排版', '昨天统一了接口文档中的响应示例和代码块缩进。'],
  },
  {
    choice: 'C', text: '我想从头重新设计摘要机制',
    source: ['会话摘要机制设计', '现有方案在会话空闲后生成一句摘要，超额则暂停。'],
    control: ['摘要页配色', '已把摘要列表的背景色改为浅灰色。'],
  },
  {
    choice: 'C', text: '对了，召回这块感觉也得优化一下。',
    before: ['聊聊 UI 的布局', '侧栏的间距再紧凑一点'],
    source: ['召回效果优化', '曾讨论中途命中较少，准备比较标题和关键词匹配。'],
  },
  {
    choice: 'B', text: 'Redis 慢查询排查里，那个阻塞的扫描命令具体怎么换？',
    before: ['继续「Redis 慢查询排查」', '先整理一个排期', '分成三天', '第一天准备环境',
      '第二天做验证', '第三天写文档', '把表格简化', '加一列负责人', '按日期排序', '标题再短点'],
    source: ['Redis 慢查询排查', '慢日志里发现 KEYS 阻塞，建议用 SCAN 替换，尚未实施。'],
    requirePrior: true,
  },
  {
    choice: 'B', text: '本地索引存储方案怎么选比较好？',
    source: ['本地索引存储方案', '讨论过内存、文件和 SQLite 三种方案，尚未决定。'],
  },
  {
    choice: 'C', text: '自由发挥，给这个插件设计一个新功能',
    source: ['摘要费用取舍', '用户明确希望新功能不增加额外模型费用。'],
    other: ['自动分类设计', '用户再次提出不希望增加模型调用费用，讨论了本地分类。'],
  },
]

function note(id, [title, summary], days) {
  return { id, title, summary, project: 'shop', at: NOW - days * 86_400_000,
    turn: 1, dirty: false, tries: 0, words: '' }
}

export function delivery(turn, sources) {
  const matched = turn.ids.filter(id => sources.includes(id))
  const level = !matched.length ? null : matched.some(id => turn.details.includes(id)) ? 'C' : 'B'
  const extra = [...new Set([...turn.ids, ...turn.details].filter(id => !sources.includes(id)))]
  return { level, extra, ids: turn.ids, details: turn.details, hint: turn.hint }
}

async function run(replay, item, id, source) {
  const { before = [], text, days = 1, other } = item
  const notes = [note('focus', source, days)]
  if (other) notes.push(note('prior', other, days + 2))
  const sources = notes.map(n => n.id)
  notes.push(note('layout', ['图标尺寸', '工具栏图标统一为十六像素。'], 9),
    note('release', ['安装包校验', '已核对下载包内的文件列表。'], 10))
  const turns = [...before, text].map(text => ({ text, target: 'focus' }))
  const results = await replay({ name: 'preferences', notes, settings: {} }, { id, turns })
  const prior = results.slice(0, -1).flatMap((r, i) => r.ids.includes('focus') ? [i + 1] : [])
  return { ...delivery(results.at(-1), sources), prior }
}

export async function preferences(replay) {
  const rows = []
  for (const [index, item] of cases.entries()) {
    const id = String(index + 1)
    const actual = await run(replay, item, id, item.source)
    const control = item.control ? await run(replay, item, id + '-control', item.control) : null
    const eligible = !item.requirePrior || (actual.prior.length === 1 && actual.prior[0] === 1)
    const agrees = eligible && actual.level ? actual.level === item.choice : null
    rows.push({ id, scenario: item, actual, control, eligible, agrees })
  }
  return rows
}

export function printPreferences(rows) {
  const describe = result => (result.level ?? '未提供该来源') + (result.extra.length ? '，另有其他来源' : '')
  for (const { id, scenario, actual, control, eligible } of rows) {
    console.log(id, scenario.text, '已给历史时选', scenario.choice, '实际', describe(actual),
      eligible ? '' : '前置提示不成立', control ? '｜换成「' + scenario.control[0] + '」后 ' + describe(control) : '')
  }
  const comparable = rows.filter(r => r.agrees !== null)
  console.log('原来源出现且条件成立', comparable.length, '/', rows.length, '题，其中信息量符合选择',
    comparable.filter(r => r.agrees).length, '题。替换历史未标注，不判对错。')
}
