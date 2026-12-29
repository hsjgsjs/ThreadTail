// Judges the mixed project of ./mixed.mjs by absolute rules, without a baseline: node dev/eval.mjs [folder] --quality.
// A summary tells the model of the chat what an old chat was about, so a wrong one weighs more than a missed hint.

// Classic matching has only words to go by and does not tell this one from a question about the note itself. It is
// reported as long as that is so, and with the engine it fails. The list may only get shorter: once it is answered
// well, its place here fails, so that it cannot come back unnoticed.
const KNOWN_IN_CLASSIC = new Set(['手机图片上传到云盘怎么备份'])

// Over all question sets, no wrong or ambiguous question came near this with the real model: the highest had
// 0.72. Below it, a wish for more summaries would send wrong ones.
const CLEAR_SCORE = 0.74, CLEAR_LEAD = 0.15
/** @param {any} row Whether the model itself leaves no doubt about the labelled note. */
export const decidable = ({ target, top }) => !!target && top?.id === target && top.score >= CLEAR_SCORE && top.lead >= CLEAR_LEAD

/** The note the engine puts first, and how far ahead it is. @param {{ id: string }[]} notes @param {number[]} scores */
export function leader(notes, scores) {
  const ranked = scores.map((score, i) => ({ id: notes[i].id, score })).sort((a, b) => b.score - a.score)
  return { ...ranked[0], lead: ranked[0].score - (ranked[1]?.score ?? 0) }
}

const DRIFT = 50
/** Where the recorded scores, in thousandths, are no longer those of the engine. Another processor rounds
 * differently, by how much was not measured, so this only catches another model or other notes. @param {any} recorded @param {any} real @returns {string[]} */
export function drift(recorded, real) {
  const off = []
  for (const [name, set] of Object.entries(real)) for (const [text, row] of Object.entries(set)) {
    const old = recorded[name]?.[text]
    if (old?.length !== row.length || row.some((x, i) => Math.abs(x - old[i]) > DRIFT)) off.push(`「${text}」的录制分数与引擎不符，请用 --quality --record 重新录制`)
  }
  return off
}

/**
 * @param {any[]} rows Questions with the `ids` and `details` that were delivered, and with the engine also
 *   whether it was asked (`asked`) and its own first choice (`top`).
 * @param {boolean} enhanced
 * @returns {{ failures: string[], notes: string[] }} What fails, and what is only worth knowing.
 */
export function judge(rows, enhanced) {
  const failures = [], notes = [], missed = new Map()
  for (const r of rows) {
    const say = (list, what) => list.push(`${r.kind}「${r.text}」${what}`)
    const wrong = r.details.filter(id => id !== r.target)
    if (r.rule === 'silent') {
      const fails = enhanced || wrong.length || r.ids.some(id => r.traps.includes(id))
      if (r.ids.length) say(fails ? failures : notes, `应静默，却提示了 ${r.ids.join('、')}${wrong.length ? '，还附上了摘要' : ''}`)
    } else if (wrong.length) {
      const known = !enhanced && r.rule === 'bare' && KNOWN_IN_CLASSIC.has(r.text)
      say(known ? notes : failures, (known ? '仅凭共同字词' : '') + '附上了不该给的摘要 ' + wrong.join('、'))
    }
    if (!enhanced && KNOWN_IN_CLASSIC.has(r.text) && !wrong.length) say(failures, '已不再附错摘要，请从 KNOWN_IN_CLASSIC 移除')
    if (r.rule === 'due' && !r.details.includes(r.target)) say(failures, '应附目标摘要，得到 ' + (r.ids.join('、') || '静默'))
    if (r.rule === 'found' && !r.ids.includes(r.target)) missed.set(r.kind, [...(missed.get(r.kind) ?? []), r])
    if (enhanced && r.scored && !r.asked) say(failures, '没有送引擎打分')
  }
  // One question in other words may be lost to a stricter limit. More is a loss of recall.
  for (const [kind, lost] of missed) for (const r of lost) {
    ;(lost.length > 1 ? failures : notes).push(`${kind}「${r.text}」没有找到 ${r.target}`)
  }
  if (enhanced) {
    // Only where the model leaves no doubt, and half of those are enough. Asking for all, or for weaker ones,
    // would reward summaries on thin evidence.
    const clear = rows.filter(r => r.rule === 'found' && decidable(r)), given = clear.filter(r => r.details.includes(r.target))
    const line = `高可信语义命中带对摘要 ${given.length}/${clear.length}`
    if (given.length * 2 < clear.length) failures.push(line + '，缺 ' + clear.filter(r => !given.includes(r)).map(r => r.text).join('；'))
    else notes.push(line + (given.length < clear.length ? '，缺 ' + clear.filter(r => !given.includes(r)).map(r => r.text).join('；') : ''))
  }
  return { failures, notes }
}

/** @param {any[]} rows @param {boolean} enhanced */
export function printQuality(rows, enhanced) {
  console.log('\n混合主题 · ' + (enhanced ? '增强' : '经典'))
  for (const kind of new Set(rows.map(r => r.kind))) {
    const group = rows.filter(r => r.kind === kind), count = test => group.filter(test).length
    const wanted = count(r => r.target)
    console.log(`  ${kind}  ` + (wanted ? `命中 ${count(r => r.target && r.ids.includes(r.target))}/${wanted}，附对摘要 ${count(r => r.target && r.details.includes(r.target))}`
      : `有提示 ${count(r => r.ids.length)}/${group.length}`) + `，附错摘要 ${count(r => r.details.some(id => id !== r.target))}` +
      (enhanced ? `，参加打分 ${count(r => r.asked)}/${group.length}` : ''))
  }
  const { failures, notes } = judge(rows, enhanced)
  for (const note of notes) console.log('  说明  ' + note)
  for (const failure of failures) console.error('  失败  ' + failure)
  return failures.length
}
