import assert from 'node:assert/strict'

const numbers = version => {
  assert.match(version, /^\d+\.\d+\.\d+$/, 'Expected a version as major.minor.patch')
  return version.split('.').map(Number)
}
export const older = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)]
  const i = x.findIndex((n, j) => n !== y[j])
  return i >= 0 && x[i] < y[i]
}
