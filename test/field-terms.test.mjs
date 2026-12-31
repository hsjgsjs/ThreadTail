import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { corpus } from '../dev/recall-data.mjs'

const plugin = readFileSync(new URL('../plugin/sh.kettu/main.js', import.meta.url), 'utf8')
const { terms, fieldTerms, related } = runInNewContext(
  plugin + '\n;({terms, fieldTerms, related})', { kettu: { on() {} } },
)

test('selective Han indexing preserves every requested pair including normalization and adjacent words', () => {
  const fields = [
    '', '展会，春季', '春季展会会场', '北馆\n混响', '㍿体检', '神奇', '如何，员工体检',
    ...corpus('words').flatMap(n => [n.title, n.summary, n.words ?? '']),
  ]
  for (const [topic, extra] of [
    ['春季展会怎么安排', '北馆混响'], ['员工体检', ''], ['神奇株式会社', ''], ['新版更新', ''],
    ['天冷了穿啥抗冻', '御寒衣服'], ['什么？', ''], ['下雨下雨啦', ''],
  ]) {
    const asked = terms(topic)
    const index = fieldTerms(asked, extra)
    assert.notEqual(index, terms)
    for (const field of fields) {
      const full = new Set(terms(field)), result = new Set(index(field))
      for (const pair of [...asked, ...terms(extra)]) {
        if (pair) assert.equal(result.has(pair), full.has(pair), topic + ' / ' + field)
      }
    }
  }
})

test('lexical matching keeps the full tokenizer for identifier aliases, versions and long queries', () => {
  for (const query of ['更新 CLI', 'workers', 'app.config.js', '升级 2.1.1', '如何处理'.repeat(12)]) {
    assert.equal(fieldTerms(terms(query)), terms)
  }
  assert.equal(fieldTerms(terms('部署脚本'), 'build.ts'), terms)
})

test('a semantic tie can consult an additional common pair while rare words use the full project size', () => {
  const notes = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), at: i, title: i < 7 ? '无线话筒' : '布景', summary: i === 0 ? '电池' : '',
  }))
  const evidence = related('电池', notes, true, true, false, null, '无线')
  assert.equal(evidence.frequent('无线'), true)
  assert.equal(evidence.frequent('电池'), false)
  assert.equal(evidence.maybe.length, 1)
  assert.equal(evidence.maybe[0].id, '0')
})
