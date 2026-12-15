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

function showTime(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  $('heading').textContent = 'Time with AI'
  $('duration').textContent = number(hours || Math.floor(minutes))
  $('duration').classList.toggle('long', hours >= 1000)
  $('unit').textContent = hours ? (hours === 1 ? 'hour' : 'hours') : (minutes === 1 ? 'minute' : 'minutes')
  $('subtitle').textContent = days ? plural(days, 'day') + ' and ' + plural(hours % 24, 'hour')
    : minutes ? plural(Math.floor(minutes), 'minute') + ' with your agents' : 'No time between prompts recorded'
}

function rank(id: string, rows: { name: string; count: number | null }[]) {
  const list = $(id)
  list.replaceChildren()
  if (!rows.length) list.textContent = 'None recorded'
  for (const { name, count } of rows.slice(0, 3)) {
    const pair = document.createElement('div')
    const label = document.createElement('dt')
    label.textContent = name
    label.onmouseenter = () => { label.title = label.scrollWidth > label.clientWidth ? name : '' }
    const value = document.createElement('dd')
    value.textContent = count == null ? 'N/A' : count >= 100000 ? compact.format(count) : number(count)
    if (count != null && count >= 100000) value.title = number(count)
    pair.append(label, value)
    list.append(pair)
  }
}

function monthly(r: Report, app?: Report['apps'][number]) {
  const details = [plural(app?.prompts ?? r.prompts, 'prompt') + ' in ' + r.year]
  if (app?.tokens != null && !app.usage) details.push(plural(app.tokens, 'token'))
  explain(app?.name ?? 'Monthly prompts', details)
  const info = $('info')
  if (app?.historyPrompts || app?.sdkPrompts) {
    const coverage = document.createElement('p')
    coverage.className = 'coverage'
    coverage.textContent = [
      app.historyPrompts && number(app.historyPrompts) + ' from local history',
      app.sdkPrompts && plural(app.sdkPrompts, 'SDK input') + ' excluded'
    ].filter(Boolean).join(' · ')
    info.append(coverage)
  }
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
    metric('Tokens in saved chats', app.tokens)
    info.append(list)
  }
  const sources = app ? [app] : r.apps
  if (sources.some(source => !source.monthly)) return
  const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').slice(0, Number(r.through.slice(5, 7)))
  const counts = months.map((_, i) => sources.reduce((sum, source) => sum + source.monthly![i], 0))
  const peak = Math.max(1, ...counts)
  for (const [i, name] of months.entries()) {
    const line = document.createElement('div')
    line.className = 'month'
    const bar = document.createElement('span')
    bar.className = 'bar'
    bar.style.setProperty('--share', counts[i] ? 'max(2px, ' + (100 * counts[i] / peak) + '%)' : '0%')
    const value = document.createElement('b')
    value.textContent = number(counts[i])
    line.append(name, bar, value)
    info.append(line)
  }
}

function applications(r: Report) {
  const body = document.querySelector('tbody')!
  body.replaceChildren()
  for (const app of r.apps) {
    const row = body.insertRow()
    const icon = document.createElement('i')
    icon.className = names.get(app.name) ?? 'chart'
    const open = document.createElement('button')
    open.title = 'View ' + app.name + ' details'
    open.append(icon, app.name)
    open.onclick = () => monthly(r, app)
    row.insertCell().append(open)
    const percent = r.prompts ? app.prompts * 100 / r.prompts : 0
    const bar = document.createElement('span')
    bar.className = 'bar'
    bar.style.setProperty('--share', percent + '%')
    row.insertCell().append(bar, Math.round(percent) + '%')
    const prompts = row.insertCell()
    prompts.textContent = app.prompts >= 100000 ? compact.format(app.prompts) : number(app.prompts)
    prompts.title = number(app.prompts)
    const tokens = row.insertCell()
    tokens.textContent = app.tokens == null ? 'N/A' : app.tokens < 1000 ? number(app.tokens) : compact.format(app.tokens)
    tokens.title = app.tokens == null ? 'No token counts recorded' : plural(app.tokens, 'token') +
      (app.usage ? ' including ' + plural(app.usage.cacheRead, 'cache read') : '')
  }
}

function language(words: Report['words']) {
  $('totals').hidden = !words
  $('words').hidden = !!words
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
  showTime(r.minutes)
  for (const key of ['sessions','chats','activeDays','prompts'] as const) count(key, r[key], 999999)
  $('average').textContent = r.activeDays ? plural(Math.round(r.prompts / r.activeDays), 'prompt') + ' per active day' : ''
  applications(r)
  rank('tools', r.tools)
  rank('skills', r.skills)
  rank('runs', [
    { name: 'Subagents', count: r.subagents },
    { name: 'Orchestrators', count: r.orchestrators },
    { name: 'Peak at once', count: r.peak }
  ])
  language(r.words)
}

function setBusy(state: boolean) {
  busy = state
  const unavailable = busy || !report?.apps.length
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
  $('connections').onclick = connections
  $('rescan').onclick = () => {
    dialog.close()
    void generate(false)
  }
  $('monthly').onclick = () => { if (report) monthly(report) }
  $('help').onclick = () => explain('How we count', [
    'A session starts with a prompt or after a gap of 30 minutes. One chat can span several sessions.',
    'Time with AI adds the gaps between your prompts in each session, up to five minutes per gap. Background runs add no time.',
    'Apps are ranked by your prompts. Token counts come from recorded usage. N/A means a value was unavailable.',
    'Claude Code skips SDK runs and task notifications. Local history fills in missing chats. Only saved transcripts contribute tokens, tools and words. Cache reads count reused context each time Claude processes it.',
    'Word counts and common AI phrases are optional. They run locally. Only totals and fixed phrases appear in the report.'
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
