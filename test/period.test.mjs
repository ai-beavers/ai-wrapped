import assert from 'node:assert/strict'
import test from 'node:test'
import { recapEnd } from '../dist/period.js'

test('January shows the year that just ended, every other month the current one', () => {
  for (const day of [1, 31]) {
    const end = recapEnd(new Date(2027, 0, day, 12))
    assert.deepEqual([end.getFullYear(), end.getMonth(), end.getDate(), end.getHours()], [2026, 11, 31, 23])
  }
  for (const now of [new Date(2027, 1, 1), new Date(2026, 11, 31, 20)]) assert.equal(recapEnd(now), now)
})
