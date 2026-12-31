import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const plugin = readFileSync(new URL('../plugin/sh.kettu/main.js', import.meta.url), 'utf8')
const { embedding, characterRow, HAN_TABLE, HAN_SKIP } = runInNewContext(
  plugin + '\n;({embedding, characterRow, HAN_TABLE, HAN_SKIP})', { kettu: { on() {} } },
)

test('the Han index covers every table row and leaves missing characters unmapped', () => {
  const rows = HAN_TABLE.split('\n')
  const present = new Set()
  for (const [index, row] of rows.entries()) {
    present.add(row[0])
    assert.equal(characterRow(row[0]), index + 1)
  }
  for (let code = 0x3400; code <= 0x9fff; code++) {
    const c = String.fromCharCode(code)
    if (!present.has(c)) assert.equal(characterRow(c), 0)
  }
  for (const c of 'a0，𠀀') assert.equal(characterRow(c), 0)
})

test('packed sums agree with individually decoded rows across the entire vocabulary', () => {
  const rows = HAN_TABLE.split('\n')
  for (const line of rows) {
    const c = line[0]
    const { sum, count, norm } = embedding(c + c + 'A')
    if (HAN_SKIP.has(c)) {
      assert.equal(count, 0)
      assert.equal(norm, 0)
      continue
    }
    const expected = new Int8Array(256)
    for (let i = 1; i < line.length; i++) {
      const value = line.charCodeAt(i) - 35
      expected[2 * i - 2] = Math.floor(value / 8) - 3
      expected[2 * i - 1] = value % 8 - 3
    }
    assert.equal(count, 1)
    assert.ok(expected.every((n, i) => sum[i] === n), c)
    assert.equal(norm, Math.sqrt(expected.reduce((total, n) => total + n * n, 0)))
  }
  const { count, sum } = embedding('故事故事')
  assert.equal(count, 2)
  const a = embedding('故'), b = embedding('事')
  assert.ok(sum.every((n, i) => n === a.sum[i] + b.sum[i]))
})
