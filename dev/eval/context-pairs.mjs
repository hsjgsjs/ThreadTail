// Fictional cases inspired by recurring recall errors. Each comparison gets
// a fresh harness. No user messages, machine paths, personal IDs or remote calls.
import { NOW } from '../recall-data.mjs'
import { scoreChoices } from './score.mjs'

const notes = [
  ['order', '订单导出校验', '修复订单导出漏行，待复测。'],
  ['stock', '库存同步延迟', '库存同步增加重试，已上线。'],
  ['promo', '节日营销', '订单导出和库存同步的旧实验。'],
  ['ratio', '周末到店比例', '周末到店比例用核销人数除以预约人数。'],
  ['pickup', '取餐柜升级', '取餐柜升级了扫码器，正在两家门店试用。'],
  ['tickets', '取号机硬件', '小票纸换成了热敏纸。'],
  ['old', '门店打印机断连', '更换网线后打印机不再断连。'],
  ['today', '优惠券无法领取', '领券服务已重启。'],
  ['lab', 'Orca 3.5 跑分', '试了新固件，实验室记录了满载功耗，风扇转速还需复测。'],
  ['field', 'Orca 3.5 功耗测试', '升级到新固件后，现场满载功耗略有降低，续航还需验证。'],
  ['other', 'Orca 3.6 新版', '对比包装配色，尚未实测。'],
].map(([id, title, summary], i) => ({
  id, title, summary, words: '', project: 'shop', turn: 1, dirty: false, tries: 0,
  // The evaluator's NOW is midnight UTC.
  at: NOW - (id === 'today' ? 0 : 36 + i) * 3600000,
}))

const pair = '之前订单导出漏行和库存同步延迟分别解决了吗'
const cases = [
  // [question, expected sources, expected complete summaries, options]
  ['周末到店比例是怎么算的', ['ratio'], ['ratio']],
  ['写一个展示周末到店比例的小组件，先用模拟数据', [], []],
  ['上回说的门店打印机断连，和今天优惠券无法领取有关吗', ['old'], ['old']],
  ['继续今天的优惠券无法领取', ['today'], ['today']],
  ['取餐柜有什么新的研究进展吗', ['pickup'], ['pickup']],
  ['取餐柜外壳怎么选颜色', ['pickup'], []],
  [pair, ['order', 'stock'], ['order', 'stock'], { later: true, details: true }],
  [pair, ['order', 'stock'], [], { later: true, either: true }],
  ['订单导出校验又漏行了', ['order'], ['order'], { later: true, details: true }],
  ['订单导出校验又漏行了', ['order'], [], { later: true, details: true, hide: true }],
  ['查一下 Orca 3.5 的满载功耗', ['lab', 'field'], ['lab', 'field']],
  ['做一张展示 Orca 3.5 满载功耗的图，先填假数据', [], []],
  ['做一张展示 Orca 3.5 满载功耗的图，先用假数据，不要参考实测结果', [], []],
  ['按上次 Orca 3.5 的满载功耗做一张图，先填假数据', ['lab', 'field'], ['lab', 'field']],
  ['查一下 Orca 3.5 的功耗', ['lab', 'field'], [], { crowded: true }],
  ['做一张展示 Orca 3.5 满载功耗的图，先填假数据', [], [], { crowded: true }],
]

const same = (a, b) => [...a].sort().join(',') === [...b].sort().join(',')

// Compare sets rather than treating a requested second source as noise.
export async function checkContextPairs(replay, dialogue) {
  let failures = 0
  for (const [i, [text, sources, summaries, options = {}]] of cases.entries()) {
    const { later = false, details = false, hide = false, either = false, cues = [], crowded = false } = options
    const settings = { followUpDetails: details, attachSummary: !hide }
    // When the metric is ubiquitous it no longer corroborates a summary.
    const pool = crowded ? notes.map(n => n.id === 'other' ? { ...n, summary: '对比满载功耗，尚未实测。' } : n) : notes
    const [row] = await replay({ name: 'context-pairs', notes: pool, settings }, {
      id: String(i + 1), later, turns: [{ text, target: sources[0] ?? null }],
    })
    const choices = Object.fromEntries(sources.map(id => [id, summaries.includes(id) ? 'summary' : cues.includes(id) ? 'cue' : 'title']))
    const shown = row.hint.split('\n').filter(s => s.includes('摘要提及：')).map(s => s.match(/id: ([\w-]+)/)?.[1])
    const score = scoreChoices({ ...row, cues: shown }, choices)
    const matched = either ? score.cleanHit && row.ids.length === 1 && !score.mismatch.length : score.complete
    if (!matched ||
        (later && row.scored !== (details && !hide))) {
      failures++
      console.error('  失败', row.key, text, '来源', row.ids, '摘要', row.details, '片段', shown, '增强打分', row.scored)
    }
  }
  console.log('语境对照 · 来源与摘要均符合 ' + (cases.length - failures) + '/' + cases.length)
  // The opt-in may explain an existing title, but it must not start a
  // new interruption or disclose another chat in single-target dialogues.
  let later = 0, added = 0, scored = 0
  for (const chat of dialogue.chats) {
    const baseline = await replay(dialogue, chat)
    const enabled = await replay({ ...dialogue, settings: { ...dialogue.settings, followUpDetails: true } }, chat)
    for (const [i, row] of enabled.entries()) {
      if (!row.later) continue
      later++
      if (row.scored) scored++
      if (row.detail && !baseline[i].detail) added++
      if (!same(row.ids, baseline[i].ids) || (baseline[i].detail && !row.detail) || row.wrongDetails.length) {
        failures++
        console.error('  追问偏差', row.key, '来源', baseline[i].ids, '→', row.ids, '摘要', row.details)
      }
    }
  }
  console.log('追问详情 · ' + later + ' 轮，增强打分 ' + scored + ' 轮，新增目标摘要 ' + added + ' 轮')
  return failures
}
