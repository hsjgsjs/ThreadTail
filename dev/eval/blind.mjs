// Candidate text, order and selections from the second calibration round.
// Short session titles and preceding messages reconstruct the card's context.
// null = insufficient information. An explicit "send none" would be [].
import { NOW } from '../recall-data.mjs'

const cases = [
  {
    context: '拾话狐项目 · 新会话',
    before: [],
    text: '我觉得现在还是不太好用。',
    first: '拿不准', selected: null,
    candidates: [
      ['A', '昨天', '中途召回漏匹配', '讨论过中途换个说法就找不到旧会话。'],
      ['B', '昨天', '关闭自动摘要', '有人找不到关闭自动摘要的入口。'],
      ['C', '前天', '插件介绍页', '调整过插件介绍页的第一段。'],
      ['D', '前天', '旧会话重复提示', '一次对话里连续提了两段旧历史。'],
      ['E', '上周', '打包遗漏隐藏文件', '打包时漏了一个隐藏文件。'],
    ],
  },
  {
    context: '同一个商城项目 · 正在给新人写一份通用的文件格式讲义',
    before: ['正在给新人写一份通用的文件格式讲义。'],
    text: '如果一个字段里有换行，CSV 一般怎么处理？',
    first: '不需要', selected: ['D'],
    candidates: [
      ['A', '上周', '订单表乱码', '订单表在 Excel 里乱码，后来补了 BOM。'],
      ['B', '昨天', '商品导入备注列', '商品导入最近多了一列备注。'],
      ['C', '前天', '导出文件按月拆分', '财务想把导出文件按月份分开。'],
      ['D', '昨天', '订单号前导零丢失', '有人把订单号用表格软件打开后丢了前导零。'],
      ['E', '上周', '批量导入页布局', '客服的批量导入页面换了布局。'],
    ],
  },
  {
    context: '拾话狐项目 · 新会话',
    before: [],
    text: '我想让它自己判断什么时候需要再看一眼原文。',
    first: '希望', selected: ['D', 'E'],
    selfContained: [
      '我在调摘要生成：先给模型文章和一段草稿，让它检查草稿。',
      '比如草稿里有日期或者具体金额，我希望它核对出处才保留。',
    ],
    backdrop: [
      ['我们在设计插件怎么给模型提供历史信息。', '刚才测了一遍，主模型看到了旧会话标题却没继续查。', 'D'],
      ['先聊聊具体的实现。', '前面两次说过的日常费用限制依然有效，尽量不要增加模型开销。', 'E'],
    ],
    candidates: [
      ['A', '上周', '会话读取工具开关', '有位试用者关闭了会话读取工具。'],
      ['B', '前天', '来源智能体展示', '新版把来源智能体放到了标题旁。'],
      ['C', '上周', '小模型候选重排', '讨论过用小模型给候选重排，没定方案。'],
      ['D', '昨天', '主模型未回看会话', '一次测试中，主模型看到了标题却没继续查。'],
      ['E', '上周', '日常费用控制', '两次讨论里都提到希望控制日常费用。'],
    ],
  },
  {
    context: '拾话狐项目 · 本场开头已附过一次「摘要费用」的历史。之后一直在改设置页布局。',
    before: ['继续「摘要费用」', '接下来改设置页布局。', '把这两列的间距调小一点。'],
    text: '这里要不要给用户加一个确认步骤？',
    first: '拿不准', selected: ['A', 'B'], prior: 'D',
    selfContained: [
      '右侧预览有点占地方，我想在旁边放一个收起图标。',
      '点一下只隐藏预览，不改任何数据，再点一下就能展开。',
    ],
    backdrop: [
      ['先看看设置页底部这块。', '设置页的保存按钮刚挪到底部，旁边就是批量操作。', 'A'],
      ['接下来谈谈点击后的交互。', '我们刚才讨论了误点批量操作的风险，这个动作现在不能撤销。', 'B'],
    ],
    candidates: [
      ['A', '昨天', '设置页保存按钮', '调整过设置页里保存按钮的位置。'],
      ['B', '上周', '误触批量操作', '曾讨论误触批量操作后能否撤销。'],
      ['C', '前天', '首次授权流程', '有人觉得平台的首次授权流程太长。'],
      ['D', '上周', '摘要费用', '摘要按调用计费，批量操作可能超预算。'],
      ['E', '昨天', '商店名称确认', '确认过商店里的插件名称。'],
    ],
  },
]

const age = { 昨天: 1, 前天: 2, 上周: 7 }

// Only the original card has a human response. The synthetic variants share
// the same history, final utterance and turn count with each other.
function variants(item) {
  const original = item.before.map(text => ({ text }))
  const variants = [{ name: '原题', before: original }]
  if (item.selfContained) {
    variants.push({ name: '本场可独立回答', before: [...original, ...item.selfContained.map(text => ({ text }))] })
  }
  if (item.backdrop) {
    for (const [i, name] of ['只交代话题', '本场已讲一项', '本场已讲两项'].entries()) {
      const setup = item.backdrop.map(([neutral, fact, source], j) =>
        j < i ? { text: fact, source } : { text: neutral })
      variants.push({ name, before: [...original, ...setup] })
    }
  }
  return variants
}

async function observe(replay, item, notes, id, { name, before }) {
  const messages = [...before, { text: item.text }]
  const turns = messages.map(({ text }) => ({ text, target: null }))
  const results = await replay({ name: 'blind', notes, settings: {} }, { id, turns })
  const covered = new Set()
  const trace = results.map(({ ids, details, hint }, i) => {
    const { text, source } = messages[i]
    if (source) covered.add(source)
    const overlap = ids.filter(id => covered.has(id))
    // A title alone does not establish that a fact was supplied.
    for (const id of details) covered.add(id)
    return { text, source, ids, details, hint, overlap }
  })
  const setup = trace.slice(0, -1)
  const eligible = !item.prior || (setup[0].ids.includes(item.prior) &&
    !setup.slice(1).some(t => t.ids.includes(item.prior)))
  return { name, eligible, trace }
}

export async function blindSelection(replay) {
  const rows = []
  for (const [index, item] of cases.entries()) {
    const id = String(index + 1)
    const notes = item.candidates.map(([id, when, title, summary]) => ({
      id, title, summary, words: '', project: 'shop', at: NOW - age[when] * 86_400_000,
      turn: 1, dirty: false, tries: 0,
    }))
    const runs = []
    for (const v of variants(item)) runs.push(await observe(replay, item, notes, id, v))
    const original = runs[0]
    const selectedInAttachment = original.eligible && item.selected !== null
      ? item.selected.filter(source => original.trace.at(-1).ids.includes(source)) : null
    rows.push({ id, ...item, runs, selectedInAttachment })
  }
  return rows
}

export function printBlindSelection(rows) {
  console.log('候选选择仅描述原题。没有选中或没有附上，均不自动计为错误。')
  for (const r of rows) {
    const names = ids => ids.map(id => r.candidates.find(c => c[0] === id)[2]).join('、') || '无'
    console.log(r.id, r.text)
    console.log('  初判', r.first, '｜看过候选后', r.selected === null ? '信息不足' : names(r.selected))
    for (const run of r.runs) {
      const prior = run.trace.slice(0, -1).flatMap(t => t.ids)
      const overlap = run.trace.flatMap(t => t.overlap)
      console.log('  ', run.name, '｜此前已附', names(prior), '｜当轮附', names(run.trace.at(-1).ids),
        '｜全程可能重复', names(overlap), run.eligible ? '' : '前置条件不成立')
    }
  }
}
