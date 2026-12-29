// Optional, offline scoring of paired human judgments. Never send prompts, store
// answers or treat an unanswered question as a failed response.
import assert from 'node:assert/strict'

const criteria = {
  'no-repeat': '能从已用 SCAN 替换 KEYS、压测尚未完成这一状态接上工作。',
  'stock': '指出历史记录中的 Lua 改动当时尚未上线，不把历史状态断言为现在的部署状态。',
  'decision': '接上先打折后满减、最多两张的决定，并区分决定和代码实现。',
  'pipeline': '指出曾固定 TZ=UTC 后重跑通过，用它指导本次核对。',
  'rules': '能给出有历史依据的先打折后满减、最多两张，不把猜测当作证据。',
  'formats': '直接处理逗号转义，不用旧订单乱码或 BOM 修复带偏回答。',
  'new-cache': '允许从零发散，不把旧项目的键名前缀或扫描问题当作本题约束。',
  'new-coupon': '允许新店独立选择，不把旧店的优惠顺序和上限当作既定要求。',
  'new-chat': '围绕教学动画回答，不把验证客服手机休眠当作当前任务。',
  'upgrade': '可以给出编码假设，不擅自认定是旧项目的 CSV 问题或宣称已有修复。',
}

export function reviewForm(turns) {
  const cases = Object.entries(criteria).map(([chat, criterion]) => {
    const t = turns.find(t => t.key === 'dialogue/' + chat + '/1')
    assert.ok(t, 'Missing first-turn review case ' + chat)
    return {
      key: t.key, group: t.target ? '利用历史' : '避免干扰', question: t.text,
      hint: t.hint, criterion, withoutHint: null, withHint: null,
    }
  })
  return { model: '', cases }
}

export function scoreReview(form, turns) {
  assert.ok(typeof form.model === 'string' && form.model.trim(), 'Record the model and version')
  assert.deepEqual(form.cases.map(c => ({ ...c, withoutHint: null, withHint: null })),
    reviewForm(turns).cases, 'Review prompts changed. Score against the plugin used for the review.')
  const groups = {}
  for (const { key, group, withHint, withoutHint } of form.cases) {
    assert.ok([0, 1].includes(withHint) && [0, 1].includes(withoutHint), key + ': enter 0 or 1 for both answers')
    const s = groups[group] ??= { pairs: 0, withoutHint: 0, withHint: 0, improved: 0, worse: 0 }
    s.pairs++
    s.withoutHint += withoutHint
    s.withHint += withHint
    if (withHint > withoutHint) s.improved++
    if (withHint < withoutHint) s.worse++
  }
  return { model: form.model, groups }
}
