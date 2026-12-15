import { claude, codex, hermes, openClaw } from './readers.js'

type Ranking = { name: string; count: number }[]
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number }
export type Report = {
  year: number; through: string; sessions: number; chats: number; activeDays: number
  prompts: number; minutes: number
  apps: {
    name: string; prompts: number; tokens: number | null; monthly?: number[]; usage?: Usage
    historyPrompts?: number; sdkPrompts?: number
  }[]
  tools: Ranking; skills: Ranking; subagents: number; orchestrators: number; peak: number | null
  words?: { human: number; ai: number; phrases: Ranking }
  partial: string[]
}

const tools = new Set([
  'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent', 'Task', 'Skill',
  'TodoWrite', 'NotebookEdit', 'apply_patch', 'exec_command', 'write_stdin', 'update_plan', 'view_image',
  'spawn_agent', 'wait_agent', 'send_message', 'web_search', 'read_file', 'write_file', 'terminal',
  'read', 'write', 'edit', 'exec', 'browser', 'sessions_spawn', 'skill_view', 'delegate_task'
])
const skills = new Set(['build', 'plan', 'review', 'simplify', 'test', 'commit', 'ship', 'debug', 'tdd',
  'brainstorming', 'code-review', 'frontend-design', 'imagegen', 'pdf', 'skill-creator', 'browse'])
const phrases = ["you're absolutely right", "great question", "let's delve", "if you'd like", "it's worth noting"]

function rank(counts: Map<string, number>) {
  return Array.from(counts, ([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

function dateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export async function scan(home: string, words: boolean, now = new Date()): Promise<Report> {
  const year = now.getFullYear()
  const start = +new Date(year, 0, 1)
  const apps: Report['apps'] = []
  const partial = new Set<string>()
  const times: number[] = []
  const toolCounts = new Map<string, number>(), skillCounts = new Map<string, number>()
  const hits = new Map<string, number>()
  let human = 0, ai = 0, chats = 0, subagents = 0, orchestrators = 0
  const edges: [number, number][] = []
  const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1)

  for (const [name, read] of Object.entries({ 'Claude Code': claude, Codex: codex, Hermes: hermes, OpenClaw: openClaw })) {
    const prompts = new Set<string>(), calls = new Set<string>()
    const fragments = new Set<string>(), phraseHits = new Set<string>()
    const children = new Set<string>(), parents = new Set<string>(), created = new Set<string>()
    const usage = new Map<string, number | Usage>()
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
          monthly[new Date(time).getMonth()]++
          if (within(opened)) created.add(chat)
          if (words && text) countText(text)
        },
        reply(id, text, fragment = id) {
          if (!words || !text || fragments.has(fragment)) return
          fragments.add(fragment)
          countText(text, id)
        },
        tokens(id, value) {
          const parts = typeof value === 'number' ? [value] : Object.values(value)
          if (parts.some(n => !Number.isSafeInteger(n) || n < 0)) { warn(); return }
          if (total(value) > total(usage.get(id) ?? -1)) usage.set(id, value)
        },
        tool(id, tool, skill) {
          if (!id || calls.has(id)) return
          calls.add(id)
          if (tools.has(tool)) bump(toolCounts, tool)
          if (skill && skills.has(skill)) bump(skillCounts, '/' + skill)
        },
        child(id, parent, begin, end) {
          if (!id || !parent || children.has(id) || !within(begin)) return
          children.add(id)
          parents.add(parent)
          if (end && within(end) && end > begin) edges.push([begin, 1], [end, -1])
        }
      })
    } catch { warn() }
    if (prompts.size) {
      let tokens = 0, detailed = usage.size > 0
      const sums = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      for (const value of usage.values()) {
        tokens += total(value)
        if (typeof value === 'number') detailed = false
        else {
          sums.input += value.input
          sums.output += value.output
          sums.cacheRead += value.cacheRead
          sums.cacheWrite += value.cacheWrite
        }
      }
      apps.push({ name, prompts: prompts.size, tokens: usage.size ? tokens : null, monthly, ...details,
        ...(detailed ? { usage: sums } : {}) })
    }
    chats += created.size
    subagents += children.size
    orchestrators += parents.size
  }
  let active = 0, peak = 0, sessions = 0, duration = 0, prev = -Infinity
  for (const [, change] of edges.sort((a,b) => a[0]-b[0] || a[1]-b[1])) peak = Math.max(peak, active += change)
  const days = new Set<string>()
  for (const time of times.sort((a,b) => a-b)) {
    if (time - prev >= 30 * 60_000) sessions++
    else duration += Math.min(time - prev, 5 * 60_000)
    prev = time
    days.add(dateKey(new Date(time)))
  }
  return {
    year, through: dateKey(now), sessions, chats, activeDays: days.size, prompts: times.length,
    minutes: Math.round(duration / 60_000), apps: apps.sort((a,b) => b.prompts-a.prompts),
    tools: rank(toolCounts), skills: rank(skillCounts), subagents, orchestrators,
    peak: peak && edges.length === 2 * subagents ? peak : null,
    ...(words ? { words: { human, ai, phrases: rank(hits) } } : {}), partial: [...partial]
  }
}
