import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { scan } from '../dist/stats.js'

const time = minute => new Date(2026, 3, 5, 12, minute).toISOString()
const claude = (minute, agentId) => ({
  type:'assistant', sessionId:'root', agentId, timestamp:time(minute), message:{role:'assistant'}
})
const meta = (id, minute) => ({
  type:'session_meta', timestamp:time(minute), payload:{id,parent_thread_id:'main',thread_source:'subagent'}
})
const event = minute => ({type:'event_msg',timestamp:time(minute),payload:{type:'task_complete'}})

async function report(t, files) {
  const home = mkdtempSync(join(tmpdir(), 'ai-wrapped-'))
  t.after(() => rmSync(home, { recursive:true, force:true }))
  for (const [file, rows] of Object.entries(files)) {
    const path = join(home, file)
    mkdirSync(dirname(path), {recursive:true})
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n'))
  }
  const r = await scan(home, false, new Date(time(30)))
  return [r.subagents, r.timedSubagents, r.peak]
}

test('Claude measures each child from its own events and resolves touching intervals before starts', async t => {
  assert.deepEqual(await report(t, {
    '.claude/projects/p/root.jsonl': [claude(0), claude(2,'a'), claude(4,'a'), claude(4,'b'), claude(6,'b')],
    '.claude/projects/p/root/subagents/agent-a.jsonl': [claude(2,'a'), claude(4,'a')],
    '.claude/projects/p/root/subagents/agent-c.jsonl': [claude(3,'c'), claude(35,'c')]
  }), [3,2,1])
})

test('Codex and Claude overlap across apps despite duplicate child metadata and incomplete rollouts', async t => {
  assert.deepEqual(await report(t, {
    '.claude/projects/p/root.jsonl': [claude(1,'a'), claude(5,'a'), claude(7,'b'), claude(10,'b')],
    '.codex/sessions/a.jsonl': [meta('a',4),event(2),event(7)],
    '.codex/archived_sessions/a.jsonl': [meta('a',4),event(7),meta('a',9)],
    '.codex/sessions/b.jsonl': [meta('b',8),event(1),meta('b',12)],
    '.codex/sessions/c.jsonl': [meta('c',8),event(10)]
  }), [5,4,2])
})

test('one observation per child cannot establish a peak', async t => {
  assert.deepEqual(await report(t, {
    '.codex/sessions/a.jsonl': [meta('a',5),event(3),meta('a',9)],
    '.claude/projects/p/root.jsonl': [claude(4,'c')]
  }), [2,0,null])
})

test('five-minute gaps join activity but longer pauses split runs without counting a child twice', async t => {
  assert.deepEqual(await report(t, {
    '.claude/projects/p/root.jsonl': [claude(20,'a'), claude(5,'a'), claude(21,'a'), claude(0,'a'), claude(5,'a')],
    '.codex/sessions/b.jsonl': [meta('b',8),event(13),event(13)],
    '.codex/sessions/c.jsonl': [meta('c',1),event(19)]
  }), [3,2,1])
})

test('OpenClaw uses explicit bounds only once despite duplicate entries and incomplete runs', async t => {
  const run = (sessionId, start, end) => ({sessionId, spawnedBy:'main', startedAt:time(start), endedAt:end && time(end)})
  assert.deepEqual(await report(t, {
    '.openclaw/agents/main/sessions/sessions.json': [{
      a:run('a',2,12), duplicate:run('a',2,19), b:run('b',12,18), c:run('c',3)
    }]
  }), [3,2,1])
})
