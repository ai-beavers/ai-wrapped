import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { claudeSummary } from '../dist/claude-summary.js'

const day = '2026-03-01'
const summary = {
  firstSessionDate: day + 'T12:15:00.000Z', lastComputedDate: '2026-03-02',
  dailyActivity: [{ date: day }],
  dailyModelTokens: [
    { date: day, tokensByModel: { privateModel: 5 } },
    { date: '2026-03-02', tokensByModel: { privateModel: 2 } }
  ],
  modelUsage: { privateModel: { inputTokens: 4, outputTokens: 3, cacheReadInputTokens: 40, cacheCreationInputTokens: 7 } }
}
const within = time => time >= +new Date(2026,0,1) && time <= +new Date(2026,11,15,12)

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'ai-wrapped-'))
  t.after(() => rmSync(home, {recursive:true, force:true}))
  mkdirSync(join(home,'.claude'))
  const file = join(home,'.claude','stats-cache.json')
  return { file, read(data) {
    if (data) writeFileSync(file, JSON.stringify(data))
    let warnings = 0
    const result = claudeSummary(home, within, () => warnings++)
    return [result, warnings]
  }}
}

test('Claude summary reconciles both daily token conventions without exposing model names', t => {
  const { read } = fixture(t)
  const expected = { from:day, through:'2026-03-02', daily:[{day,tokens:5},{day:'2026-03-02',tokens:2}], includesCache:false,
    usage:{input:4,output:3,cacheRead:40,cacheWrite:7} }
  assert.deepEqual(read(summary), [expected,0])
  const newer = structuredClone(summary)
  newer.firstSessionDate = day
  newer.dailyModelTokens[1].tokensByModel.privateModel += 47
  assert.deepEqual(read(newer), [{...expected,includesCache:true,daily:[{day,tokens:5},{day:'2026-03-02',tokens:49}]},0])
})

test('Claude rejects mismatched, unsafe, ambiguous and out-of-range aggregates as a whole', t => {
  const { read } = fixture(t)
  for (const change of [
    {firstSessionDate:'2025-12-31'}, {firstSessionDate:'2026-02-30'},
    {lastComputedDate:'2026-12-16'}, {dailyActivity:[{date:'2025-08-03'}]},
    {dailyModelTokens:[summary.dailyModelTokens[0],{date:day,tokensByModel:{privateModel:2}}]},
    {dailyModelTokens:[{date:day,tokensByModel:{unexpected:7}}]},
    {dailyModelTokens:[{date:day,tokensByModel:{privateModel:8}}]},
    {modelUsage:undefined}, {modelUsage:{x:null}},
    ...[-1,1.5,Number.MAX_SAFE_INTEGER].map(n=>({modelUsage:{privateModel:{...summary.modelUsage.privateModel,cacheReadInputTokens:n}}}))
  ]) assert.deepEqual(read({...summary,...change}), [undefined,1])
})

test('Claude summary tolerates a missing file and skips malformed files and symlinks', t => {
  const { read, file } = fixture(t)
  assert.deepEqual(read(), [undefined,0])
  writeFileSync(file, '{')
  assert.deepEqual(read(), [undefined,1])
  writeFileSync(file + '.other', JSON.stringify(summary))
  rmSync(file)
  symlinkSync(file + '.other', file)
  assert.deepEqual(read(), [undefined,1])
})
