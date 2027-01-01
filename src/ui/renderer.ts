import type { Report } from '../stats.js'

const bridge = window.wrapped
const query = new URLSearchParams(location.search)
const demo = query.has('demo')
const exporting = query.has('export')
const $ = (id: string) => document.getElementById(id)!
const button = (id: string) => $(id) as HTMLButtonElement
const number = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, label: string) => number(n) + ' ' + label + (n === 1 ? '' : 's')
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, minimumFractionDigits: 1 })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const short = (day: string) => shortDate.format(Date.parse(day))
const span = (start: string, end: string) => short(start) + (start === end ? '' : ' – ' + short(end))
const names = new Map([['Claude Code','claude'], ['Codex','codex'], ['Hermes','hermes'], ['OpenClaw','claw']])
const dialog = document.querySelector('dialog')!
const menus = document.querySelectorAll('details')
let report: Report | undefined
let busy = false

function date(year: number, through: string) {
  const end = new Date(through + 'T12:00:00').toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' })
  $('period').textContent = 'Jan 1 - ' + end
  document.title = $('title').textContent = document.querySelector('h1')!.textContent = 'AI Wrapped ' + year
}

function count(id: string, value: number, max: number) {
  $(id).textContent = value > max ? compact.format(value) : number(value)
  $(id).title = number(value)
}

function showTime({ minutes, streak }: Report) {
  const hours = Math.floor(minutes / 60)
  $('heading').textContent = 'Time with AI'
  $('duration').textContent = number(hours || Math.floor(minutes))
  $('duration').classList.toggle('long', hours >= 1000)
  $('duration').title = hours >= 24 ? plural(Math.floor(hours / 24), 'day') + ' and ' + plural(hours % 24, 'hour') : ''
  $('unit').textContent = hours ? (hours === 1 ? 'hour' : 'hours') : (minutes === 1 ? 'minute' : 'minutes')
  const subtitle = $('subtitle')
  subtitle.replaceChildren()
  if (streak) {
    const length = document.createElement('b'), dates = document.createElement('span')
    length.textContent = plural(streak.days, 'day')
    dates.textContent = ' · ' + span(streak.start, streak.end)
    subtitle.append('Longest streak ', length, dates)
  }
}

function rank(list: HTMLElement, rows: { name: string; count: number }[], limit = 3) {
  list.replaceChildren()
  if (!rows.length) list.textContent = 'None recorded'
  for (const { name, count } of rows.slice(0, limit)) {
    const pair = document.createElement('div')
    const label = document.createElement('dt')
    label.textContent = name
    label.onmouseenter = () => { label.title = label.scrollWidth > label.clientWidth ? name : '' }
    const value = document.createElement('dd')
    value.textContent = count >= 100000 ? compact.format(count) : number(count)
    if (count >= 100000) value.title = number(count)
    pair.append(label, value)
    list.append(pair)
  }
}

// Allocate rounding remainders within each column so its percentages sum to 100.
function shares(r: Report, column: 'prompts' | 'tokens') {
  const total = r.apps.reduce((sum, app) => sum + (app[column] ?? 0), 0)
  const rows = r.apps.map(app => {
    const value = app[column]
    const exact = total ? (value ?? 0) * 100 / total : 0
    return { value, total, exact, percent: Math.floor(exact) }
  })
  if (total) {
    const left = 100 - rows.reduce((sum, row) => sum + row.percent, 0)
    const byRemainder = rows.toSorted((a, b) => (b.exact - b.percent) - (a.exact - a.percent))
    for (const row of byRemainder.slice(0, left)) row.percent++
  }
  return rows.map(row => {
    let label = row.percent + '%'
    if (row.exact > 0 && !row.percent) label = '<1%'
    if (row.exact < 100 && row.percent === 100) label = '>99%'
    return { ...row, label }
  })
}

function bars(panel: HTMLElement, rows: { label: string; count: number }[]) {
  const peak = Math.max(1, ...rows.map(row => row.count))
  for (const { label, count } of rows) {
    const line = document.createElement('div')
    line.className = 'month'
    const bar = document.createElement('span')
    bar.className = 'bar'
    bar.style.setProperty('--share', count ? 'max(2px, ' + (100 * count / peak) + '%)' : '0%')
    const value = document.createElement('b')
    value.textContent = number(count)
    line.append(label, bar, value)
    panel.append(line)
  }
}

function note(panel: HTMLElement, text: string) {
  const line = document.createElement('p')
  line.className = 'coverage'
  line.textContent = text
  panel.append(line)
}

type AppStats = Report['apps'][number]
type TokenDays = NonNullable<AppStats['dailyTokens']>
const sumTokens = (rows: TokenDays) => rows.reduce((n, row) => n + row.tokens, 0)

function dayChart(panel: HTMLElement, days: TokenDays) {
  const peak = days.reduce((best, row) => row.tokens > best.tokens ? row : best)
  note(panel, 'Busiest recorded day · ' + short(peak.day) + ' · ' + number(peak.tokens) + ' tokens')
  const chart = document.createElement('div')
  chart.className = 'daily inset'
  chart.tabIndex = 0
  chart.setAttribute('role', 'region')
  chart.setAttribute('aria-label', 'Daily token counts')
  bars(chart, days.toReversed().map(row => ({ label: short(row.day), count: row.tokens })))
  panel.append(chart)
}

function earlier(panel: HTMLElement, summary: NonNullable<AppStats['summary']>) {
  const { from, through, daily, includesCache, tokens } = summary
  note(panel, 'Claude summary · ' + span(from, through) + ' · ' + plural(daily.length, 'day'))
  if (includesCache) note(panel, 'Including cache · ' + number(tokens) + ' tokens')
  else {
    const total = sumTokens(daily)
    note(panel, 'Input and output only · ' + number(total) + ' tokens')
    note(panel, number(tokens - total) + ' cache tokens have no daily breakdown.')
  }
  dayChart(panel, daily)
}

function daily(panel: HTMLElement, through: string, app: AppStats, days: TokenDays) {
  const { summary, sdkTokens } = app
  if (summary) note(panel, 'Claude summary · ' + span(summary.from, summary.through) + ' · ' + number(summary.tokens) + ' tokens')
  note(panel, 'Saved chats · ' + plural(days.length, 'day') + ' · ' + number(sumTokens(days)) + ' tokens')
  if (sdkTokens) note(panel, 'SDK runs account for ' + number(sdkTokens) + ' of those tokens.')
  const since = Date.parse(through) - 6 * 86_400_000
  const recent = days.filter(row => Date.parse(row.day) >= since)
  note(panel, 'Last 7 days · ' + (recent.length ? number(sumTokens(recent)) + ' tokens (' + plural(recent.length, 'day') + ' recorded)' : 'No daily records'))
  dayChart(panel, days)
}

function monthly(r: Report, app?: AppStats, breakdown?: string) {
  const details = [plural(app?.prompts ?? r.prompts, 'prompt') + ' in ' + r.year]
  if (app?.tokens != null) {
    if (breakdown) details.push(breakdown)
    if (!app.usage) details.push(plural(app.tokens, 'token'))
  }
  explain(app?.name ?? 'Monthly prompts', details)
  const info = $('info')
  if (app?.streak) {
    const { days, start, end } = app.streak
    note(info, 'Longest prompt streak ' + plural(days, 'day') + ' · ' + span(start, end))
  }
  if (app?.tokenDays) note(info, 'Main chats · ' + plural(app.tokenDays, 'day') + ' with token records')
  if (app?.usage && app.tokens != null) {
    const { input, output, cacheRead, cacheWrite } = app.usage
    const list = document.createElement('dl')
    list.className = 'usage inset'
    function metric(label: string, value: number) {
      const term = document.createElement('dt'), amount = document.createElement('dd')
      term.textContent = label
      amount.textContent = number(value)
      list.append(term, amount)
    }
    metric('Uncached input', input)
    metric('Cache writes', cacheWrite)
    metric('Cache reads', cacheRead)
    metric('Output', output)
    metric('Reported tokens', app.tokens)
    info.append(list)
  }
  const sources = app ? [app] : r.apps
  if (sources.some(source => !source.monthly)) return
  const panel = document.createElement('div')
  function prompts() {
    if (app?.historyPrompts || app?.sdkPrompts) note(panel, [
      app.historyPrompts && number(app.historyPrompts) + ' from history',
      app.sdkPrompts && plural(app.sdkPrompts, 'SDK input') + ' excluded'
    ].filter(Boolean).join(' · '))
    const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').slice(0, Number(r.through.slice(5, 7)))
    bars(panel, months.map((label, i) => ({ label, count: sources.reduce((sum, source) => sum + source.monthly![i], 0) })))
  }
  const charts: [string, () => void][] = [['Monthly prompts', prompts]]
  const days = app?.dailyTokens, summary = app?.summary
  if (app && days?.length) charts.push(['Daily tokens', () => daily(panel, r.through, app, days)])
  if (summary) charts.push(['Earlier days', () => earlier(panel, summary)])
  if (charts.length > 1) {
    const toggle = document.createElement('div')
    toggle.className = 'chart-switch'
    for (const [label, show] of charts) {
      const tab = document.createElement('button')
      tab.id = label.toLowerCase().replace(' ', '-')
      tab.textContent = label
      tab.ariaPressed = String(!toggle.childElementCount)
      tab.onclick = () => {
        for (const item of toggle.children) item.ariaPressed = String(item === tab)
        panel.replaceChildren()
        show()
      }
      toggle.append(tab)
    }
    info.append(toggle)
  }
  prompts()
  info.append(panel)
}

function applications(r: Report) {
  const body = document.querySelector('tbody')!
  body.replaceChildren()
  const prompts = shares(r, 'prompts'), tokens = shares(r, 'tokens')
  for (const [i, app] of r.apps.entries()) {
    const row = body.insertRow()
    const icon = document.createElement('i')
    icon.className = names.get(app.name) ?? 'chart'
    const open = document.createElement('button')
    open.title = 'View ' + app.name + ' details'
    open.append(icon, app.name)
    open.onclick = () => monthly(r, app, tokens[i].total ?
      (r.prompts ? prompts[i].label + ' of prompts · ' : '') + tokens[i].label + ' of recorded tokens' : undefined)
    row.insertCell().append(open)
    shareCell(row.insertCell(), prompts[i], 'prompts')
    shareCell(row.insertCell(), tokens[i], 'recorded tokens')
  }
}

function shareCell(cell: HTMLTableCellElement, { value, total, label, exact }: ReturnType<typeof shares>[number], unit: string) {
  if (value == null) {
    cell.textContent = 'N/A'
    cell.title = 'No token counts recorded'
    return
  }
  const stat = document.createElement('span'), bar = document.createElement('span'), percent = document.createElement('span')
  stat.className = 'stat'
  bar.className = 'bar'
  bar.style.setProperty('--share', exact + '%')
  percent.textContent = total ? label : ''
  stat.append(value >= (unit === 'prompts' ? 100000 : 1000) ? compact.format(value) : number(value), bar, percent)
  cell.append(stat)
  cell.title = number(value) + ' of ' + number(total) + ' ' + unit
}

function showSkills(r: Report) {
  const total = r.skills.reduce((sum, s) => sum + s.count, 0)
  const sources = r.apps.map(a => a.name + ' ' + (a.skillCalls ? number(a.skillCalls) : '(none logged)'))
  explain('Skills used', [
    plural(total, 'recorded skill call') + ' across ' + plural(r.skills.length, 'skill'),
    sources.join(' · '),
    'Only explicit skill launches and selections count. Custom names appear here when the skill is installed. Saved images hide them.'
  ])
  const list = document.createElement('dl')
  list.className = 'skill-list inset'
  rank(list, skillNames(r), r.skills.length)
  $('info').append(list)
}

function skillNames(r: Report) {
  return r.skills.map(s => ({ name: s.localName ?? s.name, count: s.count }))
}

function language(words: Report['words']) {
  $('totals').hidden = !words
  $('word-intro').hidden = !!words
  $('ratio').textContent = 'Stats only'
  if (!words) return
  count('human', words.human, 999999)
  count('ai', words.ai, 9999999)
  const top = words.phrases[0]
  $('phrase').textContent = top?.count ? '“' + top.name.charAt(0).toUpperCase() + top.name.slice(1) + '”' : 'No matches'
  $('replies').textContent = top?.count ? number(top.count) + (top.count === 1 ? ' reply' : ' replies') : ''
  $('ratio').textContent = words.human
    ? 'AI wrote ' + (words.ai / words.human).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '× as much'
    : 'Word counts on'
}

function render(r: Report) {
  report = r
  date(r.year, r.through)
  $('intro').hidden = !!r.apps.length
  $('report').hidden = !r.apps.length
  $('sources').textContent = 'Connections (' + r.apps.length + ')'
  $('source-count').textContent = plural(r.apps.length, 'source')
  $('status').textContent = demo ? 'Sample data' : r.partial.length ? 'Partial coverage' : 'Ready'
  if (!r.apps.length) {
    $('status').textContent = 'No history found'
    $('welcome').textContent = 'No activity found for ' + r.year
    $('description').textContent = r.partial.length ? 'Some records could not be read. Check View → Connections for details.'
      : 'No supported local activity was found. Try again after using Claude Code, Codex, Hermes or OpenClaw.'
    $('heading').textContent = 'Your year with AI'
    $('duration').classList.remove('long')
    $('duration').textContent = String(r.year)
    $('unit').textContent = ''
    $('subtitle').textContent = $('period').textContent
    $('ratio').textContent = 'Local processing'
    return
  }
  showTime(r)
  for (const key of ['sessions','chats','activeDays','prompts'] as const) count(key, r[key], 999999)
  $('average').textContent = r.activeDays ? plural(Math.round(r.prompts / r.activeDays), 'prompt') + ' per active day' : ''
  applications(r)
  rank($('tools'), r.tools)
  rank($('skills'), document.body.classList.contains('portrait') ? r.skills : skillNames(r))
  rank($('runs'), [
    { name: 'Subagents', count: r.subagents },
    { name: 'Orchestrators', count: r.orchestrators },
    ...(r.peak == null ? [] : [{ name: 'Peak overlap', count: r.peak }])
  ])
  language(r.words)
}

function setBusy(state: boolean) {
  busy = state
  const unavailable = busy || !report?.apps.length
  $('actions').hidden = unavailable
  button('connections').disabled = button('sources').disabled = busy
  button('monthly').disabled = unavailable || !report?.apps.every(app => app.monthly)
  for (const action of ['save', 'words', 'generate']) {
    const disabled = action === 'generate' ? busy : unavailable || (action === 'words' && !!report?.words)
    button(action).disabled = disabled
    for (const item of document.querySelectorAll<HTMLButtonElement>('[data-action="' + action + '"]')) item.disabled = disabled
  }
}

async function generate(words: boolean) {
  if (busy) return
  setBusy(true)
  $('status').textContent = words ? 'Counting words...' : 'Reading local stats...'
  $('generate').textContent = 'Generating...'
  try {
    render(await bridge.scan(words))
  } catch {
    $('status').textContent = 'Scan failed. Try again.'
  } finally {
    $('generate').textContent = 'Generate my Wrapped'
    setBusy(false)
  }
}

function explain(title: string, lines: string[]) {
  $('rescan').hidden = true
  $('info-title').textContent = title
  $('info').scrollTop = 0
  $('info').replaceChildren(...lines.map(text => {
    const paragraph = document.createElement('p')
    paragraph.textContent = text
    return paragraph
  }))
  dialog.showModal()
}

function connections() {
  explain('Connections', [
    demo ? 'Sample data. No local activity was read.' : 'AI Wrapped checks records on this computer. No sign-in needed.',
    'Grok Bot shows usage in Settings → Usage & billing. AI Wrapped can’t import personal Grok Bot history yet.'
  ])
  const list = document.createElement('div')
  list.className = 'connections inset'
  for (const [name, sprite] of [...names, ['Grok Bot', 'chat']]) {
    const app = report?.apps.find(a => a.name === name)
    const status = name === 'Grok Bot' ? 'Unavailable' : !report ? 'Ready to check'
      : report.partial.includes(name) ? 'Partial' : app ? 'Included' : 'No matching records'
    const row = document.createElement('p')
    const icon = document.createElement('i')
    icon.className = sprite
    const label = document.createElement('b')
    label.textContent = name
    row.append(icon, label, status + (app ? ' · ' + plural(app.prompts, 'prompt') : ''))
    list.append(row)
  }
  $('info').firstElementChild!.after(list)
  $('rescan').hidden = demo
  $('rescan').textContent = report ? 'Refresh stats only' : 'Scan stats only'
}

function scalePreview() {
  if (!$('preview').hidden) {
    const scale = Math.min((innerWidth - 24) / 1024, (innerHeight - 80) / 1280, 1)
    $('stage').style.transform = 'scale(' + scale + ')'
  }
}

function preview(open: boolean) {
  $('stage').inert = open
  $('preview').hidden = !open
  document.body.classList.toggle('portrait', open)
  document.body.classList.toggle('previewing', open)
  if (open && report) {
    document.querySelector('main')!.scrollTop = 0
    render(report)
    scalePreview()
  } else {
    $('stage').style.transform = ''
    if (report) rank($('skills'), skillNames(report))
  }
  $(open ? 'confirm' : 'save').focus()
}

async function save() {
  preview(false)
  setBusy(true)
  const previous = $('status').textContent
  $('status').textContent = 'Saving...'
  try {
    $('status').textContent = await bridge.save() ? 'Image saved' : previous
  } catch {
    $('status').textContent = 'Save failed. Try again.'
  } finally {
    setBusy(false)
  }
}

function closeMenus() {
  for (const menu of menus) menu.open = false
}

function interactive() {
  for (const action of ['minimize','zoom','close'] as const) $(action).onclick = () => bridge.control(action)
  $('generate').onclick = () => generate(false)
  $('words').onclick = () => generate(true)
  $('save').onclick = () => preview(true)
  $('confirm').onclick = save
  $('cancel').onclick = () => preview(false)
  $('all-skills').onclick = () => { if (report) showSkills(report) }
  $('timing').onclick = () => {
    if (!report) return
    const { peak, subagents, timedSubagents } = report
    explain('Agent runs', [
      peak ? plural(peak, 'subagent') + ' active at the busiest point.' : 'No runs had enough timing data to measure overlap.',
      'Timing available for ' + number(timedSubagents) + ' of ' + plural(subagents, 'subagent') + '.',
      'Peak overlap uses recorded start and end times. Claude Code and Codex use observed activity. We skip gaps longer than five minutes.',
      'Orchestrators are parent chats or agents that launched subagents.'
    ])
  }
  $('connections').onclick = connections
  $('rescan').onclick = () => {
    dialog.close()
    void generate(false)
  }
  $('monthly').onclick = () => { if (report) monthly(report) }
  $('help').onclick = () => explain('How we count', [
    'A session starts with a prompt or after a gap of 30 minutes. One chat can span several sessions.',
    'Time with AI adds the gaps between your prompts in each session, up to five minutes per gap. Background runs add no time.',
    'Each percentage uses its own column total. A single prompt can process a long chat many times. Token counts include reused context when reported. N/A means no token data.',
    'Claude Code prompts skip SDK runs and notifications. Local history fills in missing prompts. Tokens include SDK runs, repeated cache reads and any verified earlier Claude summary. Earlier days show the breakdown Claude saved.',
    'Codex counts the increases in main chat token totals. Each app may have records for different days.',
    'A streak counts consecutive local days with a prompt. The main streak combines all apps.',
    'Analyze locally compares your words with AI replies and checks five common English phrases. Each phrase counts once per reply.'
  ])
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-action]')) el.onclick = () => $(el.dataset.action!).click()
  document.addEventListener('click', event => {
    const target = (event.target as Element).closest('summary')
    for (const menu of menus) if (menu !== target?.parentElement) menu.open = false
  }, true)
  document.addEventListener('keydown', e => {
    if (dialog.open) return
    if (!$('preview').hidden) {
      if (e.key === 'Escape') preview(false)
      return
    }
    if (e.key === 'Escape') closeMenus()
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      $('save').click()
    }
    if (e.key === 'F1') $('help').click()
    if (e.altKey) for (const menu of menus) {
      if (e.code === 'Key' + menu.querySelector('u')!.textContent) {
        menu.querySelector('summary')!.click()
        menu.querySelector<HTMLButtonElement>('button:enabled')?.focus()
      }
    }
  })
  window.addEventListener('resize', scalePreview)
  const now = new Date()
  if (now.getMonth() === 0) now.setMonth(0, 0) // same rule as recapEnd: December 31 of last year
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  date(now.getFullYear(), today)
  $('duration').textContent = String(now.getFullYear())
  $('subtitle').textContent = $('period').textContent
  if (demo) void generate(false)
}

if (exporting) {
  document.body.classList.add('portrait')
  bridge.onExport(async r => {
    render(r)
    setBusy(false)
    await document.fonts.ready
    if (document.readyState !== 'complete') await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
    requestAnimationFrame(() => requestAnimationFrame(() => bridge.ready()))
  })
} else {
  interactive()
}
