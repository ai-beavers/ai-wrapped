import type { Usage } from './stats.js'
import { readdirSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { database, files, limit, lines, local, rolloutLines } from './storage.js'

type Row = Record<string, any>
interface Counter {
  words: boolean
  within(time: number): boolean
  warn(): void
  prompt(id: string, time: number, chat: string, opened: number, text?: string): void
  reply(id: string, text: string, fragment?: string): void
  tokens(id: string, total: number | Usage, time?: number, sdk?: boolean): void
  tool(id: string, tool: string): void
  skill(id: string, name: string): void
  child(id: string, parent: string, begin: number, end?: number): void
}

const id = (v: unknown) => typeof v === 'string' && v.length <= 256 ? v : ''
const timeOf = (v: unknown) => typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : NaN
const blocks = (v: unknown): Row[] => Array.isArray(v) ? v.filter(b => b && typeof b === 'object') : []
const textOf = (v: unknown) => typeof v === 'string' ? v : blocks(v)
  .filter(b => (b.type === 'text' || b.type === 'Text') && typeof b.text === 'string').map(b => b.text).join(' ')
const automatic = (r: Row, allowMeta = false) => (!allowMeta && r.isMeta) || r.isCompactSummary || r.isAutomation || r.automation_id || r.scheduled ||
  r.isSynthetic || r.isApiErrorMessage || r.isHeartbeat || r.isCron || r.cronJobId || r.isSystemMessage

function tools(c: Counter, content: unknown) {
  for (const b of blocks(content)) {
    if (b.type !== 'tool_use' && b.type !== 'toolCall') continue
    const name = id(b.name)
    c.tool(id(b.id), name)
    if (name === 'Skill') c.skill(id(b.id), id(b.input?.skill))
  }
}

function claudeInput(r: Row) {
  if (r.type !== 'user' || r.message.role !== 'user' || r.toolUseResult || r.sourceToolAssistantUUID ||
    r.isVisibleInTranscriptOnly || (r.origin?.type && r.origin.type !== 'user') ||
    r.promptSource === 'system' || r.origin?.kind === 'task-notification' ||
    r.turnOrigin === 'task_notification' || r.turnOrigin === 'host_synthetic') return false
  if (typeof r.message.content === 'string') return true
  const parts = blocks(r.message.content)
  return parts.some(b => b.type === 'text') && !parts.some(b => b.type === 'tool_result')
}

export function claude(home: string, c: Counter) {
  const sessions = new Map<string, 'sdk' | 'personal'>(), sdkPrompts = new Set<string>()
  // A subagent file may omit the launcher. Resolve parents first.
  const children: string[] = []
  for (const path of files(home, ['.claude','projects'], 3, c.warn)) {
    if (basename(path).includes('.orphaned-')) continue
    if (basename(dirname(path)) === 'subagents' || basename(path).startsWith('agent-')) children.push(path)
    else transcript(path, false)
  }
  for (const path of children) transcript(path, true)

  // Nested progress events can mirror an entire subagent response. Route
  // both copies through the same message key without replaying tools or text.
  function recordUsage(r: Row, sdk: boolean) {
    const m = r.message, u = m?.usage, t = timeOf(r.timestamp)
    if (!u || r.type !== 'assistant' || m.role !== 'assistant' || !c.within(t) || automatic(r)) return
    const key = id(m.id) || id(r.requestId) || id(r.uuid)
    const short = u.cache_creation?.ephemeral_5m_input_tokens
    const long = u.cache_creation?.ephemeral_1h_input_tokens
    let cacheWrite = u.cache_creation_input_tokens ?? 0
    // A zero total can be a placeholder when both cache durations are recorded.
    if (cacheWrite === 0 && short != null && long != null) {
      if (![short, long].every(n => Number.isSafeInteger(n) && n >= 0)) { c.warn(); return }
      cacheWrite = short + long
    }
    if (key) c.tokens(key, {
      input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite
    }, t, sdk)
  }

  function transcript(path: string, childFile: boolean) {
    let opened = NaN, sdk = false
    const fallback = basename(path, '.jsonl')
    const sdkParent = childFile && sessions.get(basename(dirname(dirname(path)))) === 'sdk'
    lines(path, c.warn, r => {
      // Desktop can use the SDK internally. The launcher identifies standalone SDK runs.
      if (r.entrypoint) sdk = /^sdk(?:-|$)/.test(id(r.entrypoint))
      if (r.type === 'progress' && r.data?.message) recordUsage(r.data.message, sdk || sdkParent)
      if (!r.message) return
      const t = timeOf(r.timestamp), m = r.message
      const chat = id(r.sessionId) || fallback
      const child = childFile || r.isSidechain || r.agentId
      const sdkChild = !!child && (sdk || sdkParent || sessions.get(chat) === 'sdk')
      if (r.type === 'assistant') recordUsage(r, sdk || sdkChild)
      if (sdkChild) return
      if (sdk && !sessions.has(chat)) sessions.set(chat, 'sdk')
      // A direct slash command can produce only a launch marker. A tool call
      // produces the same marker with its original ID, so both share a key.
      if (!sdk && r.isMeta && r.type === 'user' && r.invokedSkill && c.within(t) && !automatic(r, true)) {
        c.skill(id(r.sourceToolUseID) || id(r.uuid), id(r.invokedSkill.name))
      }
      if (automatic(r)) return
      if (!Number.isFinite(opened)) opened = t
      if (child) c.child(id(r.agentId) || (childFile ? fallback.replace(/^agent-/, '') : ''), chat, t)
      if (!c.within(t)) return
      const body = m.content
      if (!child && claudeInput(r)) {
        const key = id(r.uuid) || chat + ':' + t
        if (sdk) sdkPrompts.add(key)
        else {
          sessions.set(chat, 'personal')
          c.prompt(key, t, chat, opened, c.words ? textOf(body) : undefined)
        }
      }
      if (sdk || r.type !== 'assistant' || m.role !== 'assistant') return
      const key = id(m.id) || id(r.requestId) || id(r.uuid)
      tools(c, body)
      if (c.words && key && !child && m.stop_reason !== 'tool_use' && !blocks(body).some(b => b.type === 'tool_use')) {
        c.reply(key, textOf(body), id(r.uuid) || key)
      }
    })
  }

  // Typed history outlives transcripts. Its timestamps can differ from the
  // transcript, so choose one source per session rather than matching by time.
  const history = local(home, '.claude', 'history.jsonl')
  const missing = new Map<string, { opened: number; times: Set<number> }>()
  if (history) lines(history, c.warn, r => {
    const chat = id(r.sessionId), t = timeOf(r.timestamp)
    if (!chat || sessions.has(chat) || !Number.isFinite(t) || automatic(r)) return
    const record = missing.get(chat) ?? { opened: t, times: new Set<number>() }
    record.opened = Math.min(record.opened, t)
    if (c.within(t)) record.times.add(t)
    missing.set(chat, record)
  })
  let historyPrompts = 0
  for (const [chat, { opened, times }] of missing) {
    historyPrompts += times.size
    for (const t of times) c.prompt('history:' + chat + ':' + t, t, chat, opened)
  }
  if (historyPrompts) c.warn() // No token, tool or word data for these inputs.
  return {
    ...(historyPrompts ? { historyPrompts } : {}),
    ...(sdkPrompts.size ? { sdkPrompts: sdkPrompts.size } : {})
  }
}

// Rollouts mirror the same exchanges as response_items and event_msgs.
// Count the event copy only, except for tool invocations. Token snapshots
// are cumulative, and may repeat after a context update or session resume.
export async function codex(home: string, c: Counter) {
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const path of files(home, ['.codex', dir], 3, c.warn, true)) {
      let chat = '', childParent = '', opened = NaN, human = false, baseline: number | undefined
      await rolloutLines(path, c.warn, r => {
        const p = r.payload
        if (!p) return
        const t = timeOf(r.timestamp)
        if (r.type === 'session_meta') {
          baseline = undefined
          chat = id(p.id)
          opened = timeOf(p.timestamp ?? r.timestamp)
          const parent = id(p.source?.subagent?.thread_spawn?.parent_thread_id) || id(p.parent_thread_id)
          childParent = !p.thread_source || p.thread_source === 'subagent' ? parent : ''
          // Repeated session metadata is a start marker, never evidence of later activity.
          if (childParent) c.child(chat, childParent, opened, opened)
          const interactive = [undefined, 'cli', 'vscode', 'appServer', 'app_server'].includes(p.source)
            || (p.source === 'mcp' && p.originator === 'Codex Desktop')
          human = interactive && !parent && !p.forked_from_id && !automatic(p)
            && (!p.thread_source || p.thread_source === 'user')
            && !/openclaw|hermes|automation|cron/i.test(id(p.originator))
          return
        }
        if (!chat || automatic(p) || !Number.isFinite(t)) return
        if (childParent && c.within(opened) && t > opened) c.child(chat, childParent, t)
        if (!human) return
        if (r.type === 'event_msg' && p.type === 'token_count') {
          const value = p.info?.total_token_usage?.total_tokens
          if (!Number.isSafeInteger(value) || value < 0) return
          if (!c.within(t)) {
            if (!c.within(opened)) baseline = Math.max(value, baseline ?? 0)
            return
          }
          if (baseline == null && !c.within(opened)) {
            const last = p.info.last_token_usage?.total_tokens
            baseline = Number.isSafeInteger(last) && last >= 0 && last <= value ? value - last : value
            if (last == null) c.warn()
          }
          baseline ??= 0
          if (value > baseline) c.tokens(chat, value - baseline, t)
          return
        }
        if (!c.within(t)) return
        if (r.type === 'event_msg') {
          // Newer rollouts persist completed items instead of legacy message events.
          // A single turn can contain several actual prompts, each with its own client ID.
          const completed = p.type === 'item_completed'
          const item = completed ? p.item : p
          if (!item || automatic(item)) return
          const key = chat + ':' + (id(item.client_id) || id(item.id) || t)
          const body = completed ? item.content : item.message
          const isPrompt = completed
            ? item.type === 'UserMessage' && Array.isArray(body) && body.length > 0
            : item.type === 'user_message' && typeof body === 'string'
          if (isPrompt) {
            c.prompt(key, t, chat, opened, c.words ? textOf(body) : undefined)
            for (const part of blocks(body)) {
              if (part.type === 'skill' || part.type === 'Skill') c.skill(key + ':' + id(part.name), id(part.name))
            }
          }
          if (c.words && item.type === (completed ? 'AgentMessage' : 'agent_message') && (!item.phase || item.phase === 'final_answer')) {
            c.reply(key, textOf(body))
          }
        }
        if (r.type === 'response_item' && ['function_call','custom_tool_call'].includes(p.type)) c.tool(id(p.call_id), id(p.name))
      })
    }
  }
}

// Limit payloads in SQLite before allocating a JS string or Buffer.
// Column names are all internal constants.
const bounded = (column: string) => 'CASE WHEN octet_length(' + column + ') <= ' + limit + ' THEN ' + column + ' END AS ' + column

export function hermes(home: string, c: Counter) {
  const path = local(home, '.hermes', 'state.db')
  if (!path) return
  database(path, db => {
    const columns = (name: string) => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(r => r.name))
    const s = columns('sessions'), m = columns('messages')
    const fields = ['parent_session_id','ended_at','input_tokens','output_tokens'].filter(f => s.has(f))
    if (!m.has('timestamp') || !m.has('role')) { c.warn(); return }
    const msg = ['id','role','timestamp','token_count','tool_calls', ...(c.words ? ['content'] : [])].filter(f => m.has(f))
      .map(f => f === 'tool_calls' || f === 'content' ? bounded(f) : f)
    const filters = ['observed','_compressed_summary'].filter(f => m.has(f)).map(f => ' AND COALESCE(' + f + ',0) = 0').join('')
    const query = db.prepare('SELECT ' + msg.join(',') + ' FROM messages WHERE session_id=? AND role IN (\'user\',\'assistant\')' + filters)
    const interactive = new Set<string>()
    const children = new Map<string, { chat: string; opened: number; ended: number }[]>()
    for (const row of db.prepare('SELECT ' + ['id','source','started_at',...fields].join(',') + ' FROM sessions').iterate()) {
      const chat = id(row.id), opened = timeOf(row.started_at)
      if (!chat) continue
      if (row.parent_session_id && ['subagent','delegate','delegation'].includes(id(row.source))) {
        const parent = id(row.parent_session_id)
        const runs = children.get(parent) ?? []
        runs.push({ chat, opened, ended: timeOf(row.ended_at) })
        children.set(parent, runs)
      }
      if (row.parent_session_id || !['cli','web','webui','tui','telegram','discord','slack','whatsapp','signal','matrix'].includes(id(row.source))) continue
      const total = Number(row.input_tokens) + Number(row.output_tokens)
      const full = c.within(opened) && total > 0 && (!row.ended_at || c.within(timeOf(row.ended_at)))
      if (full) c.tokens(chat, total)
      for (const r of query.iterate(chat)) {
        const t = timeOf(r.timestamp)
        if (r.role === 'user' && Number.isFinite(t)) interactive.add(chat)
        if (!c.within(t)) continue
        const key = chat + ':' + String(r.id ?? t)
        if (!full && typeof r.token_count === 'number') c.tokens(key, r.token_count)
        if (r.role === 'user') c.prompt(key, t, chat, opened, c.words ? textOf(r.content) : undefined)
        if (r.role === 'assistant') {
          let calls: Row[] = []
          if (typeof r.tool_calls === 'string' && r.tool_calls) {
            try { calls = blocks(JSON.parse(r.tool_calls)) } catch { c.warn(); continue }
          }
          for (const call of calls) c.tool(id(call.id), id(call.function?.name ?? call.name))
          if (c.words && !calls.length) c.reply(key, textOf(r.content))
        }
      }
    }
    // A subagent can itself delegate. Walk only descendants of human chats,
    // including the children added to this Set during iteration.
    for (const parent of interactive) {
      for (const run of children.get(parent) ?? []) {
        interactive.add(run.chat)
        c.child(run.chat, parent, run.opened, run.ended)
      }
    }
  })
}

// OpenClaw keeps routing (including cron and agent identities) separately.
// Use only the active index. Never trust a sessionFile value as a local path.
function clawSession(c: Counter, route: string, entry: Row) {
  const chat = id(entry.sessionId)
  if (!chat || automatic(entry) || /(?:^|:)(cron|heartbeat|hook|automation)(:|$)/i.test(route)) return
  const parent = id(entry.spawnedBy)
  if (parent) c.child(chat, parent, timeOf(entry.startedAt ?? entry.createdAt), timeOf(entry.endedAt))
  if (parent || route.includes(':subagent:') || entry.acp || entry.codexThreadId) return
  let opened = timeOf(entry.createdAt)
  return (r: Row) => {
    if (r.type === 'session') opened = timeOf(r.timestamp)
    const m = r.message
    if (r.type !== 'message' || !m || automatic(m) || automatic(r) || m.provider === 'openclaw' ||
      (m.provenance && m.provenance.kind !== 'external_user') || m.__openclaw?.isHeartbeat) return
    const t = timeOf(r.timestamp ?? m.timestamp)
    if (!c.within(t)) return
    const key = chat + ':' + (id(r.id) || t)
    if (m.role === 'user') c.prompt(key, t, chat, opened, c.words ? textOf(m.content) : undefined)
    if (m.role !== 'assistant') return
    const u = m.usage
    if (u) c.tokens(key, u.totalTokens ?? (u.input + u.output + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0)))
    tools(c, m.content)
    if (c.words && !blocks(m.content).some(b => b.type === 'toolCall')) c.reply(key, textOf(m.content))
  }
}

export function openClaw(home: string, c: Counter) {
  const agents = local(home, '.openclaw', 'agents')
  if (!agents) return
  for (const agent of readdirSync(agents, { withFileTypes: true })) {
    if (!agent.isDirectory()) continue
    const root = ['.openclaw', 'agents', agent.name]
    try {
      const current = local(home, ...root, 'agent', 'openclaw-agent.sqlite')
      if (current) {
        database(current, db => {
          const compressed = db.prepare("SELECT 1 FROM pragma_table_info('transcript_events') WHERE name='event_zstd'").get()
          const fields = ['event_json', ...(compressed ? ['event_zstd'] : [])].map(bounded).join(',')
          const events = db.prepare('SELECT ' + fields + ' FROM transcript_events WHERE session_id=? ORDER BY seq')
          for (const row of db.prepare('SELECT session_key, ' + bounded('entry_json') + ' FROM session_nodes').iterate()) {
            try {
              const entry = JSON.parse(String(row.entry_json))
              const visit = clawSession(c, String(row.session_key), entry)
              if (!visit) continue
              for (const event of events.iterate(entry.sessionId)) {
                try {
                  if (typeof event.event_json === 'string') visit(JSON.parse(event.event_json))
                  else if (event.event_zstd instanceof Uint8Array) {
                    const bytes = zstdDecompressSync(event.event_zstd, { maxOutputLength: limit })
                    visit(JSON.parse(bytes.toString()))
                  } else c.warn()
                } catch { c.warn() }
              }
            } catch { c.warn() }
          }
        })
      } else {
        const index = local(home, ...root, 'sessions', 'sessions.json')
        if (!index) continue
        lines(index, c.warn, entries => {
          for (const [route, entry] of Object.entries(entries)) {
            const visit = entry && clawSession(c, route, entry)
            if (!visit || !/^[a-zA-Z0-9_-]+$/.test(entry.sessionId)) continue
            const path = local(home, ...root, 'sessions', entry.sessionId + '.jsonl')
            if (path) lines(path, c.warn, visit)
            else c.warn()
          }
        }, true)
      }
    } catch { c.warn() }
  }
}
