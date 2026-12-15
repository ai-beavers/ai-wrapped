import { readdirSync } from 'node:fs'
import { claudeSummary } from './claude-summary.js'
import { local } from './storage.js'
import { claude, codex, hermes, openClaw } from './readers.js'

type Streak = { days: number; start: string; end: string }
type TokenDays = { day: string; tokens: number }[]
type Ranking = { name: string; count: number }[]
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number }
export type Report = {
  year: number; through: string; sessions: number; chats: number; activeDays: number
  prompts: number; minutes: number
  streak: Streak | null
  apps: {
    name: string; prompts: number; tokens: number | null; monthly?: number[]; usage?: Usage
    historyPrompts?: number; sdkPrompts?: number; skillCalls?: number; streak?: Streak
    summary?: { from: string; through: string; daily: TokenDays; includesCache: boolean; tokens: number }
    dailyTokens?: TokenDays; sdkTokens?: number; tokenDays?: number
  }[]
  tools: Ranking; skills: (Ranking[number] & { localName?: string })[]
  subagents: number; orchestrators: number; timedSubagents: number; peak: number | null
  words?: { human: number; ai: number; phrases: Ranking }
  partial: string[]
}

const activityGap = 5 * 60_000
const tools = new Set([
  'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill',
  'TodoWrite', 'NotebookEdit', 'apply_patch', 'exec_command', 'write_stdin', 'update_plan', 'view_image',
  'spawn_agent', 'wait_agent', 'send_message', 'web_search', 'read_file', 'write_file', 'terminal',
  'read', 'write', 'edit', 'exec', 'browser', 'sessions_spawn', 'skill_view', 'delegate_task'
])
const publicSkills = new Set(['build', 'plan', 'review', 'simplify', 'test', 'commit', 'ship', 'debug', 'tdd',
  'brainstorming', 'code-review', 'frontend-design', 'imagegen', 'pdf', 'skill-creator', 'browse',
  'delegate', 'codex', 'systematic-debugging', 'llm-council', 'autoplan', 'build-loop'])
const phrases = ["you're absolutely right", "great question", "let's delve", "if you'd like", "it's worth noting"]

function rank(counts: Map<string, number>) {
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

// Only local desktop views may add names matched to installed skill folders.
// Never follow transcript paths or open skill files. Unknown names stay masked.
function rankSkills(counts: Map<string, number>, home?: string) {
  const installed = new Set<string>()
  if (home && counts.size) {
    for (const root of ['.claude', '.agents', '.codex']) {
      try {
        const dir = local(home, root, 'skills')
        if (!dir) continue
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) installed.add(entry.name)
        }
      } catch { /* Missing labels don't affect counts. */ }
    }
  }
  let masked = 0
  return rank(counts).map(({ name, count }) => {
    if (publicSkills.has(name)) return { name: '/' + name, count }
    return { name: 'Custom skill ' + ++masked, count, ...(installed.has(name) ? { localName: '/' + name } : {}) }
  })
}

function dateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

// ISO calendar dates stay consecutive across 23- and 25-hour days.
function longestStreak(days: Set<string>) {
  let best: Streak | undefined, previous = -Infinity, run = 0, start = ''
  for (const end of [...days].sort()) {
    const time = Date.parse(end)
    run = time - previous === 86_400_000 ? run + 1 : 1
    if (run === 1) start = end
    if (!best || run >= best.days) best = { days: run, start, end }
    previous = time
  }
  return best
}

export async function scan(home: string, words: boolean, now = new Date(), localNames = false): Promise<Report> {
  const year = now.getFullYear()
  const start = +new Date(year, 0, 1)
  const apps: Report['apps'] = []
  const partial = new Set<string>()
  const times: number[] = []
  const active = new Set<string>()
  const toolCounts = new Map<string, number>(), skillCounts = new Map<string, number>()
  const hits = new Map<string, number>()
  let human = 0, ai = 0, chats = 0, subagents = 0, orchestrators = 0
  let timedSubagents = 0
  const edges: [number, number][] = []
  const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1)

  for (const [name, read] of Object.entries({ 'Claude Code': claude, Codex: codex, Hermes: hermes, OpenClaw: openClaw })) {
    const prompts = new Set<string>(), calls = new Set<string>(), launches = new Map<string, string>()
    const fragments = new Set<string>(), phraseHits = new Set<string>()
    const children = new Map<string, number[]>(), timed = new Set<string>()
    const parents = new Set<string>(), created = new Set<string>()
    const usage = new Map<string, { value: number | Usage; time?: number; sdk?: boolean }>()
    let firstClaudeTime: number | undefined
    const promptDays = new Set<string>(), tokenDays = new Set<string>()
    const monthly: number[] = Array(12).fill(0)
    const total = (u: number | Usage) => typeof u === 'number' ? u : u.input + u.output + u.cacheRead + u.cacheWrite
    const within = (time: number) => time >= start && time <= +now
    const warn = () => partial.add(name)
    function countText(text: string, replyId?: string) {
      const prose = text.replace(/^[ \t]*(?:~~~|```)[\s\S]*?(?:^[ \t]*(?:~~~|```)|(?![\s\S]))/gm, ' ')
        .replace(/^[ \t]*>.*$|`[^`\n]*`/gm, ' ').toLowerCase().replaceAll('’', "'")
      const n = prose.match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu)?.length ?? 0
      if (replyId) {
        ai += n
        for (const phrase of phrases) {
          const key = replyId + ':' + phrase
          if (prose.includes(phrase) && !phraseHits.has(key)) {
            phraseHits.add(key)
            bump(hits, phrase)
          }
        }
      } else human += n
    }
    let details: ReturnType<typeof claude> | void = undefined
    try {
      details = await read(home, {
        words, within, warn,
        prompt(id, time, chat, opened, text) {
          if (!within(time) || prompts.has(id)) return
          prompts.add(id)
          times.push(time)
          const date = new Date(time)
          promptDays.add(dateKey(date))
          monthly[date.getMonth()]++
          if (within(opened)) created.add(chat)
          if (words && text) countText(text)
        },
        reply(id, text, fragment = id) {
          if (!words || !text || fragments.has(fragment)) return
          fragments.add(fragment)
          countText(text, id)
        },
        tokens(id, value, time, sdk) {
          const parts = typeof value === 'number' ? [value] : Object.values(value)
          if (parts.some(n => !Number.isSafeInteger(n) || n < 0)) { warn(); return }
          const count = total(value)
          // A larger snapshot of the same reply can arrive after midnight.
          if (read === claude && time !== undefined && count > 0) firstClaudeTime = Math.min(firstClaudeTime ?? time, time)
          if (count <= total(usage.get(id)?.value ?? -1)) return
          if (read === codex && time !== undefined) tokenDays.add(dateKey(new Date(time)))
          usage.set(id, { value, time, sdk })
        },
        tool(id, tool) {
          if (!id || calls.has(id)) return
          calls.add(id)
          if (tools.has(tool)) bump(toolCounts, tool)
        },
        skill(id, value) {
          if (!id || launches.has(id)) return
          const name = value.split(':').at(-1)!.replace(/^\//, '')
          if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) return
          launches.set(id, name)
        },
        child(id, parent, begin, end) {
          if (!id || !parent || !within(begin)) return
          if (timed.has(id)) return
          const points = children.get(id)
          if (!points) {
            parents.add(parent)
            children.set(id, [begin])
          } else if (end === undefined) points.push(begin)
          if (end && within(end) && end > begin) {
            // Hermes and OpenClaw provide complete intervals.
            edges.push([begin, 1], [end, -1])
            timed.add(id)
          }
        }
      })
    } catch { warn() }
    for (const day of promptDays) active.add(day)
    const old = read === claude ? claudeSummary(home, within, warn) : undefined
    if (prompts.size || (read === claude && (usage.size || old))) {
      for (const skill of launches.values()) bump(skillCounts, skill)
      const app: Report['apps'][number] = { name, prompts: prompts.size, monthly, tokens: null, ...details }
      if (promptDays.size) app.streak = longestStreak(promptDays)
      if (launches.size) app.skillCalls = launches.size
      if (tokenDays.size) app.tokenDays = tokenDays.size
      const daily = new Map<string, number>()
      let tokens = 0, sdkTokens = 0
      const sums = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      function add(value: number | Usage) {
        const count = total(value)
        tokens += count
        if (typeof value !== 'number') {
          sums.input += value.input
          sums.output += value.output
          sums.cacheRead += value.cacheRead
          sums.cacheWrite += value.cacheWrite
        }
        return count
      }
      for (const { value, time, sdk } of usage.values()) {
        const count = add(value)
        if (read !== claude || time === undefined || !count) continue
        const day = dateKey(new Date(time))
        daily.set(day, (daily.get(day) ?? 0) + count)
        if (sdk) sdkTokens += count
      }
      if (daily.size) app.dailyTokens = [...daily.keys()].sort().map(day => ({ day, tokens: daily.get(day)! }))
      if (sdkTokens) app.sdkTokens = sdkTokens
      // An older cache has no per-day cache reads or writes. Never spread
      // these totals over dates or add a period that could count twice.
      if (old) {
        const { usage: totals, ...period } = old
        // Older caches may use UTC days. Both calendars must be clear.
        const first = firstClaudeTime === undefined ? undefined : new Date(firstClaudeTime)
        if (first && (period.through >= dateKey(first) || period.through >= first.toISOString().slice(0, 10))) warn()
        else app.summary = { ...period, tokens: add(totals) }
      }
      if (usage.size || app.summary) {
        app.tokens = tokens
        if (read === claude) app.usage = sums
      }
      apps.push(app)
    }
    chats += created.size
    // Infer spans only between nearby events. Sorting also folds duplicate
    // and out-of-order observations of a child into the same active interval.
    for (const [id, points] of children) {
      if (timed.has(id) || points.length < 2) continue
      points.sort((a,b) => a-b)
      for (let i = 0; i < points.length;) {
        const begin = points[i++]
        while (i < points.length && points[i] - points[i-1] <= activityGap) i++
        const end = points[i-1]
        if (end === begin) continue
        edges.push([begin, 1], [end, -1])
        timed.add(id)
      }
    }
    timedSubagents += timed.size
    subagents += children.size
    orchestrators += parents.size
  }
  let running = 0, peak = 0, sessions = 0, duration = 0, prev = -Infinity
  for (const [, change] of edges.sort((a,b) => a[0]-b[0] || a[1]-b[1])) peak = Math.max(peak, running += change)
  for (const time of times.sort((a,b) => a-b)) {
    if (time - prev >= 30 * 60_000) sessions++
    else duration += Math.min(time - prev, activityGap)
    prev = time
  }
  return {
    year, through: dateKey(now), sessions, chats, activeDays: active.size, streak: longestStreak(active) ?? null, prompts: times.length,
    minutes: Math.round(duration / 60_000), apps: apps.sort((a,b) => b.prompts-a.prompts),
    tools: rank(toolCounts), skills: rankSkills(skillCounts, localNames ? home : undefined), subagents, orchestrators,
    timedSubagents, peak: peak || null,
    ...(words ? { words: { human, ai, phrases: rank(hits) } } : {}), partial: [...partial]
  }
}
