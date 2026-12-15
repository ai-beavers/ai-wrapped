import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { scan } from '../dist/stats.js'

const now = new Date(2026, 11, 15, 20)
const time = (minutes = 0) => new Date(2026, 0, 5, 8, minutes).toISOString()
const monthly = [1, ...Array(11).fill(0)]
const streak = { days:1, start:'2026-01-05', end:'2026-01-05' }
const secret = 'canarySecret'
const claude = '.claude/projects/example/thread.jsonl'
const codex = '.codex/sessions/2026/01/05/rollout-thread.jsonl'
const prompt = (minute, options = {}) => ({
  type: 'user', sessionId: 'thread', uuid: 'user-' + minute, timestamp: time(minute),
  message: { role: 'user', content: secret }, ...options
})
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'ai-wrapped-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function write(file, rows) {
    const path = join(home, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n'))
    return path
  }
  function db(file) {
    const path = join(home, file)
    mkdirSync(dirname(path), { recursive: true })
    return new DatabaseSync(path)
  }
  return { home, write, db, run: (words = false) => scan(home, words, now) }
}

test('absent sources, corrupt and oversized records do not become zero-usage rows', async t => {
  const { write, run } = fixture(t)
  assert.deepEqual((await run()).apps, [])
  write(claude, ['bad', null, { ...prompt(1), pad: 'x'.repeat(4 * 1024 * 1024) }, prompt(2)])
  const result = await run()
  assert.deepEqual(result.partial, ['Claude Code'])
  assert.deepEqual(result.apps, [{ name: 'Claude Code', prompts: 1, tokens: null, monthly, streak }])
  assert.equal(result.minutes, 0)
  assert.equal(result.through, '2026-12-15')
})

test('cross-app sessions cap 29 minute gaps and split at 30, exclude child, system and mirrored prompts', async t => {
  const { write, run } = fixture(t)
  write(claude, [prompt(0), prompt(0), prompt(1, { isMeta: true }), prompt(2, { isCompactSummary: true }),
    prompt(3, { message: { role: 'user', content: [{ type: 'tool_result', content: secret }] } }),
    prompt(59), prompt(60, { timestamp: new Date(+now + 10_000).toISOString() })])
  write('.claude/projects/example/thread/subagents/agent-child.jsonl', [prompt(3, { agentId:'child', isSidechain:true }), prompt(240, { agentId:'child' })])
  const meta = { type: 'session_meta', timestamp: time(29), payload: { id: 'a', source: 'cli' } }
  const input = { type: 'event_msg', timestamp: time(29), payload: { type: 'user_message', message: secret } }
  write(codex, [meta, input, { ...input, type: 'response_item', payload: { type: 'message', role: 'user' } }])
  write('.codex/archived_sessions/duplicate.jsonl', [meta, input])
  write('.codex/archived_sessions/scheduled.jsonl', [{ ...meta, payload: { id:'b', source:'exec' } }, input])
  const r = await run()
  assert.deepEqual([r.sessions,r.minutes,r.prompts,r.chats,r.activeDays], [2,5,3,2,1])
  assert.deepEqual([r.subagents,r.orchestrators,r.peak], [1,1,null])
  assert.equal('words' in r, false)
  assert.ok(!JSON.stringify(r).includes(secret))
})

test('Claude split messages, skills and word opt-in only expose allowlisted aggregates', async t => {
  const { write, run } = fixture(t)
  const reply = (content, output_tokens) => ({
    type:'assistant', sessionId:'thread', timestamp:time(1), requestId:'r',
    message:{ id:'message', role:'assistant', content, usage:{input_tokens:10,output_tokens, cache_read_input_tokens:20,cache_creation_input_tokens:5} }
  })
  const skill = { type:'tool_use', id:'s', name:'Skill', input:{skill:'build'} }
  write(claude, [prompt(0), reply([skill, skill, {type:'tool_use',id:'p',name:secret}, {...skill,id:'k',input:{skill:secret}}], 1),
    reply([{ type:'thinking', thinking:secret }, {type:'text',text:'Great question! Great question!\n> quoted line\n~~~\nignored\n~~~\nhello'}], 6)])
  const r = await run(true)
  assert.deepEqual(r.words, {human:1,ai:5,phrases:[{name:'great question',count:1}]})
  assert.deepEqual(r.tools, [{name:'Skill',count:2}])
  assert.deepEqual(r.skills, [{name:'/build',count:1}])
  assert.equal(r.apps[0].tokens,41)
  assert.deepEqual(r.apps[0].usage, { input:10, output:6, cacheRead:20, cacheWrite:5 })
  assert.ok(!JSON.stringify(r).includes(secret))
})

test('Claude recovers missing sessions from dated history without replaying retained chats or reading history prose', async t => {
  const { write, run } = fixture(t)
  const entry = (sessionId, timestamp) => ({sessionId, timestamp, display:secret})
  const first = entry('old', Date.parse(time()))
  const feb = +new Date(2026,1,1,12)
  write(claude,[prompt(0,{timestamp:new Date(feb).toISOString()})])
  write('.claude/history.jsonl', [first, first, entry('old', Date.parse(time(3))),
    entry('thread', feb - 500), entry('previous', +new Date(2025,11,30)),
    entry('future', +now+1), entry('',feb)])
  const r = await run(true)
  assert.deepEqual([r.prompts,r.sessions,r.chats,r.minutes,r.activeDays], [3,2,2,3,2])
  assert.deepEqual(r.apps[0].monthly, [2,1,...Array(10).fill(0)])
  assert.equal(r.apps[0].historyPrompts, 2)
  assert.equal(r.apps[0].tokens, null)
  assert.deepEqual(r.partial, ['Claude Code'])
  assert.equal(r.words.human, 1)
  assert.ok(!JSON.stringify(r).includes(secret))
})

test('Claude counts standalone SDK usage once without treating it as personal activity', async t => {
  const { write, run } = fixture(t)
  const sdk = prompt(1,{sessionId:'bot',entrypoint:'sdk-cli',turnOrigin:'sdk'})
  write(claude,[prompt(0,{entrypoint:'claude-desktop',promptSource:'sdk',origin:{kind:'human'}}),
    prompt(4,{promptSource:'system'}),prompt(5,{origin:{kind:'task-notification'}}),
    prompt(6,{turnOrigin:'task_notification'}),prompt(7,{turnOrigin:'host_synthetic'})])
  write('.claude/projects/example/bot.jsonl',[sdk,sdk,{
    type:'assistant', sessionId:'bot',timestamp:time(45),
    message:{id:'bot-message',role:'assistant',usage:{input_tokens:99,output_tokens:55},
      content:[{type:'tool_use',id:'shell',name:'Bash'}]}
  }])
  write('.claude/projects/example/bot/subagents/agent-1.jsonl',[
    prompt(2,{sessionId:'bot',isSidechain:true}),
    {type:'assistant', sessionId:'bot',timestamp:time(3),
      message:{id:'child',role:'assistant',usage:{input_tokens:100,output_tokens:5},
        content:[{type:'tool_use',id:'shell-2',name:'Bash'}]}}
  ])
  write('.claude/history.jsonl',[{sessionId:'bot',timestamp:Date.parse(time(1))}])
  const r = await run(true)
  assert.deepEqual([r.prompts,r.chats,r.minutes,r.subagents,r.words.human], [1,1,0,0,1])
  assert.deepEqual(r.tools, [])
  assert.equal(r.apps[0].tokens, 259)
  assert.equal(r.apps[0].sdkTokens, 259)
  assert.equal(r.apps[0].sdkPrompts, 1)
  assert.deepEqual(r.apps[0].dailyTokens, [{day:'2026-01-05',tokens:259}])
})

test('Claude recovers inputs alongside assistant-only fragments without reopening chats from last year', async t => {
  const { write, run } = fixture(t)
  write(claude, [{type:'assistant',sessionId:'thread',timestamp:time(1),
    message:{id:'a',role:'assistant',usage:{input_tokens:4,output_tokens:8}}}])
  write('.claude/history.jsonl', [
    {sessionId:'thread',timestamp:Date.parse(time())},
    {sessionId:'prior',timestamp:Date.parse(time(2))},
    {sessionId:'prior',timestamp:+new Date(2025,11,30)}
  ])
  const r = await run()
  assert.deepEqual([r.prompts,r.chats,r.apps[0]?.tokens], [2,1,12])
})

test('Codex usage uses only positive deltas this year, conversations can resume from last year', async t => {
  const { write, run } = fixture(t)
  const before = new Date(2025,11,30).toISOString()
  const token = (timestamp, n) => ({type:'event_msg',timestamp,payload:{type:'token_count',info:{total_token_usage:{total_tokens:n}}}})
  const msg = (type, phase) => ({type:'event_msg', timestamp:time(), payload:{type,phase,message:secret}})
  write(codex, [{type:'session_meta',timestamp:before,payload:{id:'s',source:'vscode'}},token(before,80),msg('user_message'),
    token(time(),100),token(time(1),100),token(time(2),150),token(new Date(2026,0,6,12).toISOString(),150),msg('agent_message','commentary'),msg('agent_message','final_answer')])
  write('.codex/archived_sessions/child.jsonl', [{type:'session_meta',timestamp:time(8),
    payload:{id:'c',source:{subagent:{thread_spawn:{parent_thread_id:'s'}}}}},msg('user_message')])
  const r = await run(true)
  assert.equal(r.apps[0].tokenDays, 1)
  assert.deepEqual([r.words.human,r.words.ai,r.apps[0].tokens,r.chats,r.subagents],[1,1,70,0,1])
})

test('Hermes WAL read leaves no sidecars, skips cron, counts overlapping children and no tool arguments', async t => {
  const { db, run, home } = fixture(t)
  const h = db('.hermes/state.db')
  const s = Date.parse(time())/1000
  h.exec("PRAGMA journal_mode=WAL; CREATE TABLE sessions(id,source,parent_session_id,started_at,ended_at,input_tokens,output_tokens); CREATE TABLE messages(id,session_id,role,content,timestamp,tool_calls);")
  const session = h.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,10,5)')
  session.run('human','cli',null,s,s+600)
  session.run('timer','cron',null,s,s+600)
  session.run('job-child','subagent','timer',s,s+600)
  session.run('job-grandchild','subagent','job-child',s,s+600)
  session.run('orphan','subagent','missing',s,s+600)
  session.run('nested','subagent','a',s+5,s+12)
  session.run('a','subagent','human',s,s+60)
  session.run('b','subagent','human',s+30,s+90)
  const message = h.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)')
  message.run(1,'human','user',secret,s,null)
  message.run(2,'timer','user',secret,s,null)
  message.run(3,'human','assistant',secret,s+30,JSON.stringify([{id:'x',function:{name:'terminal',arguments:secret}}]))
  h.close()
  const path = join(home,'.hermes')
  const before = readFileSync(join(path,'state.db'))
  const r = await run(true)
  assert.deepEqual(r.apps,[{name:'Hermes',tokens:15,prompts:1,monthly,streak}])
  assert.deepEqual([r.subagents,r.orchestrators,r.peak,r.words.ai],[3,2,2,0])
  assert.deepEqual(r.tools,[{name:'terminal',count:1}])
  assert.deepEqual(readdirSync(path),['state.db'])
  assert.deepEqual(readFileSync(join(path,'state.db')),before)
})

test('OpenClaw prefers current SQLite over indexed JSONL and excludes cron, heartbeats and mirror messages', async t => {
  const { db, write, run } = fixture(t)
  const root = '.openclaw/agents/main'
  const head = {type:'session',timestamp:time()}
  const prompt = {type:'message',id:'1',timestamp:time(),message:{role:'user',content:secret}}
  write(root+'/sessions/sessions.json',[{'agent:main:main':{sessionId:'a'},'agent:main:cron:job':{sessionId:'timer'}}])
  write(root+'/sessions/a.jsonl',[head,prompt,{...prompt,id:'2',message:{...prompt.message,isHeartbeat:true}}])
  write(root+'/sessions/timer.jsonl',[head,prompt])
  assert.equal((await run()).prompts,1)
  const h=db(root+'/agent/openclaw-agent.sqlite')
  h.exec("CREATE TABLE session_nodes(session_key,entry_json);CREATE TABLE transcript_events(session_id,seq,event_json,event_zstd);")
  h.prepare("INSERT INTO session_nodes VALUES ('agent:main:main',?)").run(JSON.stringify({sessionId:'b'}))
  const event=h.prepare("INSERT INTO transcript_events VALUES ('b',?,?,?)")
  event.run(0,JSON.stringify(head),null)
  event.run(1,null,zstdCompressSync(JSON.stringify(prompt)))
  event.run(2,JSON.stringify({...prompt,id:'2',message:{role:'assistant',content:secret,usage:{totalTokens:12}}}),null)
  event.run(3,JSON.stringify({...prompt,id:'3',message:{...prompt.message,provider:'openclaw'}}),null)
  h.close()
  const r = await run(true)
  assert.deepEqual(r.apps,[{name:'OpenClaw',prompts:1,tokens:12,monthly,streak}])
  assert.equal(r.words.ai,1)
})

test('source symlinks are skipped at any level', async t => {
  const { home, write, run } = fixture(t)
  const fake = write('unrelated/log.jsonl',[prompt(0)])
  symlinkSync(join(home,'unrelated'),join(home,'.claude'),'dir')
  mkdirSync(join(home,'.codex/sessions'),{recursive:true})
  symlinkSync(fake,join(home,'.codex/sessions/alias.jsonl'),'file')
  symlinkSync(join(home,'unrelated'),join(home,'.codex/sessions/2026'),'dir')
  assert.deepEqual((await run()).apps,[])
})

test('prompt totals by local month deduplicate copies and ignore future dates', async t => {
  const { write, run } = fixture(t)
  const feb = prompt(1, { timestamp: new Date(2026,1,1,0,1).toISOString() })
  write(claude, [prompt(0), feb, feb, prompt(2, {timestamp: new Date(2026,11,30).toISOString()})])
  assert.deepEqual((await run()).apps[0].monthly, [1,1,...Array(10).fill(0)])
})

test('one corrupt or oversized OpenClaw event never prevents loading the rest of the session', async t => {
  const { db, run } = fixture(t)
  const h=db('.openclaw/agents/main/agent/openclaw-agent.sqlite')
  h.exec("CREATE TABLE session_nodes(session_key,entry_json);CREATE TABLE transcript_events(session_id,seq,event_json);")
  h.prepare("INSERT INTO session_nodes VALUES ('agent:main:main',?)").run(JSON.stringify({sessionId:'b'}))
  const event=h.prepare("INSERT INTO transcript_events VALUES ('b',?,?)")
  const user = { type:'message',timestamp:time(),message:{role:'user',content:secret} }
  event.run(0,JSON.stringify({type:'session',timestamp:time()}))
  event.run(1,JSON.stringify({...user,id:'1',pad:'x'.repeat(4 * 1024 * 1024)}))
  event.run(2,'{broken')
  event.run(3,JSON.stringify({...user,id:'2'}))
  h.close()
  const r = await run(true)
  assert.equal(r.prompts,1)
  assert.equal(r.words.human,1)
  assert.deepEqual(r.partial,['OpenClaw'])
})

test('Codex partial archive and live snapshots of the same session count once', async t => {
  const { write, run } = fixture(t)
  const meta = { type:'session_meta',timestamp:time(),payload:{id:'s',source:'cli'} }
  const msg = { type:'event_msg',timestamp:time(),payload:{type:'user_message',message:secret} }
  const token = n => ({type:'event_msg',timestamp:time(1),payload:{type:'token_count',info:{total_token_usage:{total_tokens:n}}}})
  write(codex,[meta,msg,token(100),token(150)])
  write('.codex/archived_sessions/s.jsonl',[meta,msg,token(150)])
  const r = await run()
  assert.equal(r.apps[0].tokens,150)
  assert.equal(r.prompts,1)
})

test('Claude split replies count each fragment once and each phrase once per message', async t => {
  const { write, run } = fixture(t)
  const part = (uuid, text) => ({
    type:'assistant', sessionId:'thread', timestamp:time(1), uuid,
    message:{ id:'message', role:'assistant', content:[{type:'text',text}] }
  })
  const fragments = [prompt(0),part('a','Hello'),part('b','Great question'),part('b','Great question')]
  write(claude,fragments)
  const r = await run(true)
  assert.deepEqual(r.words, {human:1,ai:3,phrases:[{name:'great question',count:1}]})
  write(claude,[...fragments,part('c','Great question')])
  assert.deepEqual((await run(true)).words, {human:1,ai:5,phrases:[{name:'great question',count:1}]})
})

test('Codex Desktop completed items count human input and final replies only, across both rollout formats', async t => {
  const { write, run } = fixture(t)
  const meta = { type: 'session_meta', timestamp: time(), payload: {
    id: 'desktop', source: 'vscode', originator: 'Codex Desktop', thread_source: 'user'
  } }
  const event = (item, minute = 1) => ({
    type: 'event_msg', timestamp: time(minute), payload: { type: 'item_completed', turn_id: 'turn', item }
  })
  const input = { type: 'UserMessage', id: 'first', client_id: 'user1', content: [{ type: 'text', text: secret }] }
  const answer = { type: 'AgentMessage', id: 'reply', phase: 'final_answer', content: [{ type: 'Text', text: 'Great question' }] }
  write(codex, [meta, event(input), event({ ...input, client_id: 'user2', id: 'second' }, 4),
    event({ ...answer, id: 'comment', phase: 'commentary' }), event(answer, 5),
    { type: 'response_item', timestamp: time(1), payload: {type:'message', role:'user', content:[{type:'input_text',text:secret}]} },
    { type: 'event_msg', timestamp: time(1), payload: { type: 'user_message', client_id: 'user1', message: secret } },
    event({ type: 'Reasoning', id: 'private', content: answer.content }),
    { type: 'event_msg', timestamp: time(5), payload: {type:'token_count', info:{total_token_usage:{total_tokens:125}}} }
  ])
  write('.codex/archived_sessions/duplicate.jsonl', [meta, event(input), event(answer, 5)])
  for (const kind of ['automation', 'guardian_review', 'subagent', 'memory_consolidation']) {
    write('.codex/archived_sessions/' + kind + '.jsonl', [{ ...meta, payload: { ...meta.payload, id: kind, thread_source: kind } }, event(input)])
  }
  const stats = await run()
  assert.deepEqual([stats.apps[0]?.name, stats.prompts, stats.minutes, stats.chats, stats.apps[0]?.tokens], ['Codex',2,3,1,125])
  assert.equal(stats.words, undefined)
  const extended = await run(true)
  assert.deepEqual(extended.words, { human: 2, ai: 2, phrases: [{name:'great question',count:1}] })
  assert.ok(!JSON.stringify(extended).includes(secret))
})

test('compressed Codex Desktop history appears in rankings without plaintext rollouts', async t => {
  const { write, run } = fixture(t)
  const file = write(codex + '.zst', [])
  const meta = {type:'session_meta',timestamp:time(),payload:{id:'desktop',source:'vscode',originator:'Codex Desktop',thread_source:'user'}}
  const input = {type:'event_msg', timestamp:time(1), payload:{type:'item_completed',item:{
    type:'UserMessage', id:'prompt', content:[{type:'text',text:secret}]
  }}}
  writeFileSync(file, zstdCompressSync(Buffer.from([meta,input].map(row => JSON.stringify(row)).join('\n'))))
  const report = await run()
  assert.deepEqual(report.apps, [{name:'Codex',prompts:1,tokens:null,monthly,streak}])
})

test('longest streak combines local days across apps, counting each day once', async t => {
  const { write, run } = fixture(t)
  assert.equal((await run()).streak, null)
  const day = (d, hour) => new Date(2026, 0, d, hour).toISOString()
  write(claude, [prompt(0,{timestamp:day(32,23)}), prompt(1,{timestamp:day(30,23)}),
    prompt(2,{timestamp:day(30,12)}), prompt(3,{timestamp:day(34,12)})])
  write(codex, [
    {type:'session_meta',timestamp:day(31,0),payload:{id:'s',source:'cli'}},
    {type:'event_msg',timestamp:day(31,0),payload:{type:'user_message',message:secret}},
    {type:'event_msg',timestamp:day(32,1),payload:{type:'user_message',message:secret}}
  ])
  const r = await run()
  assert.equal(r.activeDays, 4)
  assert.deepEqual(r.streak, {days:3, start:'2026-01-30', end:'2026-02-01'})
})

test('streak spans daylight saving changes and favors the latest tie', async t => {
  const previous = process.env.TZ
  process.env.TZ = 'Europe/Berlin'
  t.after(() => { if (previous == null) delete process.env.TZ; else process.env.TZ = previous })
  const { write, run } = fixture(t)
  const days = (month, start) => [0,1,2].map(n => prompt(month * 10 + n,
    {timestamp:new Date(2026, month - 1, start + n, 0, 5).toISOString()}))
  const spring = days(3,28)
  write(claude, spring)
  assert.deepEqual((await run()).streak, {days:3, start:'2026-03-28', end:'2026-03-30'})
  write(claude, [...spring, ...days(10,24)])
  assert.deepEqual((await run()).streak, {days:3, start:'2026-10-24', end:'2026-10-26'})
})

test('Claude skill calls reconcile launch markers and hide custom names outside the local window', async t => {
  const { home, write, run } = fixture(t)
  const skill = (id, name) => ({type:'tool_use', id, name:'Skill', input:{skill:name}})
  const launch = (minute, name, sourceToolUseID) => prompt(minute, {
    isMeta:true, invokedSkill:{name,path:secret}, sourceToolUseID
  })
  write('.claude/skills/team-helper/SKILL.md',[secret])
  write(claude,[prompt(0),{type:'assistant', sessionId:'thread', timestamp:time(1), message:{
    role:'assistant', content:[skill('a','pack:team-helper'),skill('b','team-helper'),skill('d','uninstalled')]
  }},launch(2,'team-helper','a'),launch(3,'plan'),launch(3,'plan'),launch(4,'../../private'),
  {...launch(5,'test'),scheduled:true},{...launch(6,'review'),entrypoint:'sdk-cli'}])
  const safe = await run()
  assert.equal(safe.prompts,1)
  assert.equal(safe.apps[0].skillCalls,4)
  assert.deepEqual(safe.skills.map(s=>s.count), [2,1,1])
  assert.ok(!/team-helper|uninstalled|canarySecret/.test(JSON.stringify(safe)))
  const local = await scan(home,false,now,true)
  assert.equal(local.skills[0].localName,'/team-helper')
  assert.ok(!/uninstalled|canarySecret/.test(JSON.stringify(local)))
})

test('Codex counts explicit skill selections once per prompt and never guesses from message text', async t => {
  const { write,run }=fixture(t)
  // A skill fragment with no eligible chat in that app cannot inflate the ranking.
  write(claude,[prompt(2, {isMeta:true,invokedSkill:{name:'review'}})])
  const selection={type:'skill',name:'build',path:secret}
  const input={type:'event_msg',timestamp:time(1),payload:{type:'item_completed',
    item:{type:'UserMessage',id:'u',content:[selection,selection,{type:'text',text:'$plan /review'}]}}}
  write(codex,[{type:'session_meta',timestamp:time(),payload:{id:'s',source:'cli'}},input,input])
  const r=await run()
  assert.deepEqual(r.skills,[{name:'/build',count:1}])
  assert.equal(r.apps[0].skillCalls,1)
  assert.deepEqual(r.tools,[])
  assert.ok(!JSON.stringify(r).includes(secret))
})

test('Claude adds verified older usage once, keeps cached traffic off the daily chart and rejects overlap', async t => {
  const { write, run } = fixture(t)
  const day = '2026-01-03'
  const summary = {
    firstSessionDate:day, lastComputedDate:day,
    dailyModelTokens:[{date:day,tokensByModel:{[secret]:13}}],
    modelUsage:{[secret]:{inputTokens:10,outputTokens:3,cacheCreationInputTokens:20,cacheReadInputTokens:60}}
  }
  write('.claude/stats-cache.json',[summary])
  const old = await run()
  assert.equal(old.apps[0]?.tokens,93)
  assert.deepEqual([old.prompts,old.activeDays,old.streak],[0,0,null])
  const answer = (id,minutes,n) => ({
    type:'assistant',timestamp:time(minutes),message:{role:'assistant',id,usage:{input_tokens:2,output_tokens:n}}
  })
  write(claude,[prompt(0),prompt(1440),answer('one',2,3),answer('one',3,6),answer('two',1440,9)])
  const r = await run()
  const a = r.apps[0]
  assert.deepEqual(a.summary,{from:day,through:day,daily:[{day,tokens:13}],includesCache:false,tokens:93})
  assert.deepEqual(a.dailyTokens,[{day:'2026-01-05',tokens:8},{day:'2026-01-06',tokens:11}])
  assert.deepEqual(a.streak,{days:2,start:'2026-01-05',end:'2026-01-06'})
  assert.deepEqual(a.usage,{input:14,output:18,cacheWrite:20,cacheRead:60})
  assert.equal(a.tokens,112)
  assert.equal(r.prompts,2)
  assert.ok(!JSON.stringify(r).includes(secret))
  write('.claude/stats-cache.json',[{...summary,lastComputedDate:'2026-01-05'}])
  const overlap = await run()
  assert.equal(overlap.apps[0].tokens,19)
  assert.equal(overlap.apps[0].summary,undefined)
  assert.deepEqual(overlap.partial,['Claude Code'])
})

test('Claude checks summary overlap before deduplication on both local and UTC days', async t => {
  const previous = process.env.TZ
  t.after(() => { if (previous == null) delete process.env.TZ; else process.env.TZ = previous })
  const { write, run } = fixture(t)
  const day = '2026-01-03'
  write('.claude/stats-cache.json',[{
    firstSessionDate:day,lastComputedDate:day,
    dailyModelTokens:[{date:day,tokensByModel:{model:3}}],
    modelUsage:{model:{inputTokens:1,outputTokens:2,cacheCreationInputTokens:0,cacheReadInputTokens:0}}
  }])
  const reply = (timestamp,n) => ({
    type:'assistant',timestamp,message:{role:'assistant',id:'same',usage:{input_tokens:0,output_tokens:n}}
  })
  const before = reply('2026-01-03T22:59:00Z',3)
  const after = reply('2026-01-04T06:00:00Z',8)
  for (const [zone,rows] of [
    ['Europe/Berlin',[before,after]],
    ['Europe/Berlin',[after,before]],
    ['Europe/Berlin',[reply('2026-01-03T23:59:00Z',3),after]],
    ['America/New_York',[reply('2026-01-04T00:01:00Z',3),after]]
  ]) {
    process.env.TZ = zone
    write(claude,rows)
    const r = await run()
    assert.equal(r.apps[0].tokens,8)
    assert.equal(r.apps[0].summary,undefined)
    assert.deepEqual(r.apps[0].dailyTokens,[{day:'2026-01-04',tokens:8}])
    assert.deepEqual(r.partial,['Claude Code'])
  }
  write(claude,[reply('2026-01-03T22:59:00Z',0),after])
  assert.equal((await run()).apps[0].tokens,11)
})

test('Claude handles split cache writes and mirrored subagent usage without inventing user prompts', async t => {
  const { write, run } = fixture(t)
  const row = {type:'assistant',timestamp:time(),requestId:'r',message:{id:'m',role:'assistant',usage:{
    input_tokens:1,output_tokens:2,cache_creation:{ephemeral_5m_input_tokens:10,ephemeral_1h_input_tokens:40}
  }}}
  const nested = {type:'progress',data:{message:row}}
  for (const total of [undefined,0,50]) {
    row.message.usage.cache_creation_input_tokens = total
    write(claude,[nested,nested])
    const lone = await run()
    assert.equal(lone.apps[0]?.tokens,53)
    assert.equal(lone.prompts,0)
  }
  delete row.message.usage.cache_creation.ephemeral_1h_input_tokens
  write(claude,[nested,row])
  assert.equal((await run()).apps[0]?.tokens,53)
})
