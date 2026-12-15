import type { Usage } from './stats.js'
import { lines, local } from './storage.js'

type Row = Record<string, any>
type Within = (time: number) => boolean
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function calendarDay(day: unknown): day is string {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
}

function validate(data: Row, within: Within) {
  const { firstSessionDate: first, lastComputedDate: through, dailyModelTokens, dailyActivity, modelUsage } = data
  if (typeof first !== 'string' || !calendarDay(through)) return
  const from = first.slice(0, 10)
  if (!calendarDay(from) || from > through || from.slice(0, 4) !== through.slice(0, 4)) return
  if (!within(Date.parse(from + 'T00:00:00')) || !within(Date.parse(through + 'T00:00:00'))) return
  if (first !== from && (!/^T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(first.slice(10)) ||
    !Number.isFinite(Date.parse(first)) || !within(Date.parse(first)))) return
  const inRange = (day: string) => calendarDay(day) && day >= from && day <= through
  if (dailyActivity !== undefined && (!Array.isArray(dailyActivity) || dailyActivity.some(d => !inRange(d?.date)))) return
  if (!Array.isArray(dailyModelTokens) || !dailyModelTokens.length || !object(modelUsage)) return

  const days = new Map<string, number>(), totals = new Map<string, number>()
  for (const row of dailyModelTokens) {
    if (!inRange(row?.date) || days.has(row.date) || !object(row.tokensByModel)) return
    let count = 0
    for (const [model, n] of Object.entries(row.tokensByModel)) {
      if (!model || !valid(n)) return
      totals.set(model, (totals.get(model) ?? 0) + n)
      count += n
    }
    days.set(row.date, count)
  }

  // Older daily rows omit cache traffic. Require one consistent convention
  // across every model before trusting any part of the aggregate.
  if (!totals.size || totals.size !== Object.keys(modelUsage).length) return
  let legacy = true, inclusive = true
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const [model, row] of Object.entries(modelUsage)) {
    if (!object(row)) return
    const { inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: write } = row
    if (![input, output, read, write].every(valid)) return
    legacy &&= totals.get(model) === input + output
    inclusive &&= totals.get(model) === input + output + read + write
    usage.input += input
    usage.output += output
    usage.cacheRead += read
    usage.cacheWrite += write
  }
  if ((!legacy && !inclusive) || !valid(usage.input + usage.output + usage.cacheRead + usage.cacheWrite)) return
  const daily = [...days.keys()].sort().map(day => ({ day, tokens: days.get(day)! }))
  return { from, through, daily, includesCache: inclusive, usage }
}

export function claudeSummary(home: string, within: Within, warn: () => void) {
  let summary: ReturnType<typeof validate>
  try {
    const file = local(home, '.claude', 'stats-cache.json')
    if (!file) return
    lines(file, () => {}, data => { summary = validate(data, within) }, true)
  } catch { /* Treat inaccessible paths as missing coverage. */ }
  if (!summary) warn()
  return summary
}
