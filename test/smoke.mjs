// Run with Electron. Only this test process can supply the synthetic home.
import { app, dialog, nativeImage } from 'electron'
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { launch } from '../dist/desktop.js'

const home = mkdtempSync(join(tmpdir(), 'wrapped-smoke-'))
app.setPath('userData', home)
app.setPath('sessionData', home)
mkdirSync('.context', { recursive: true })
const demo = process.argv.includes('--demo')
const label = demo ? 'demo' : 'report'
const output = join(home, 'export.png')
dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })

async function waitFor(check, detail) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await sleep(50)
  }
  throw new Error('Timed out waiting for ' + detail)
}

async function test(win) {
  const page = win.webContents
  const run = script => page.executeJavaScript(script)
  const click = id => run(`document.getElementById('${id}').click()`)
  const visible = id => run(`document.getElementById('${id}')?.checkVisibility() === true`)
  const tipVisible = () => run('document.querySelector(".tip").checkVisibility()')
  const screen = async name => {
    await sleep(100)
    writeFileSync('.context/' + name + '.png', (await page.capturePage()).resize({ width: win.getContentSize()[0] }).toPNG())
  }

  assert.equal(await run('typeof require'), 'undefined')
  assert.equal(await run('typeof window.wrapped.scan'), 'function')
  assert.equal(page.session.isPersistent(), false)
  assert.equal(await run('window.open("about:blank") === null'), true)
  if (!demo) {
    await waitFor(() => visible('generate'), 'Generate button')
    assert.equal(await tipVisible(), false, 'Tip must be hidden before generation')
    await screen('intro')
    await click('sources')
    const sources = () => run('document.querySelector("dialog[open] .connections").innerText')
    assert.match(await sources(), /Codex\s*Ready to check/)
    assert.match(await sources(), /Grok Bot\s*Unavailable/)
    await click('rescan')
    await waitFor(() => run("document.getElementById('status').textContent === 'No history found'"), 'empty state')
    assert.equal(await tipVisible(), false, 'An empty scan has no tip')
    assert.equal(await run('window.wrapped.save()'), false)
    await click('connections')
    assert.match(await sources(), /Codex\s*No matching records/)
    await run('document.querySelector("dialog").close()')
    const directory = join(home, '.claude/projects/smoke')
    mkdirSync(directory, { recursive: true })
    mkdirSync(join(home, '.claude/skills/local-sample'), { recursive: true })
    const record = (uuid, role, content, usage) => JSON.stringify({
      timestamp: new Date().toISOString(), uuid, sessionId: 'a', type: role,
      message: { role, content, usage }
    })
    writeFileSync(join(directory, 'a.jsonl'), [
      record('1', 'user', 'synthetic secret-canary'),
      record('2', 'assistant', [{ type: 'text', text: 'Great question!' }], { input_tokens: 10, output_tokens: 15 }),
      record('3', 'assistant', [{ type: 'tool_use', name: 'Skill', id: 'tool', input: { skill: 'local-sample' } }])
    ].join('\n') + '\n')
    const sessions = join(home, '.codex/sessions')
    mkdirSync(sessions, { recursive: true })
    const timestamp = new Date().toISOString()
    const rows = [
      { type: 'session_meta', timestamp, payload: { id: 'desktop', source: 'vscode', thread_source: 'user' } },
      { type: 'event_msg', timestamp, payload: { type: 'token_count', info: {total_token_usage: {total_tokens: 75}} } },
      { type: 'event_msg', timestamp, payload: { type: 'item_completed', item: {
        type: 'UserMessage', id: 'input', content: [{ type: 'text', text: 'secret-canary' }]
      } } }
    ]
    writeFileSync(join(sessions, 'example.jsonl.zst'), zstdCompressSync(rows.map(r => JSON.stringify(r)).join('\n')))
    assert.equal(await run(`document.getElementById('generate').click(); document.querySelector('.tip').checkVisibility()`), false)
    await waitFor(() => visible('words'), 'optional word analysis')
    const basic = await run('window.wrapped.scan(false)')
    assert.equal(basic.prompts, 2)
    assert.match(await run('document.querySelector("#apps tbody").innerText'), /Codex/)
    assert.equal(basic.words, undefined)
    assert.match(await run('document.querySelector("#word-intro").innerText'), /saved chats/)
    assert.equal(await run('document.querySelector("#skills dt").innerText'), '/local-sample')
    assert.deepEqual(await run('Array.from(document.querySelectorAll(".stat span:last-child"), el => el.innerText)'), ['50%', '25%', '50%', '75%'])
    assert.equal(await run('document.querySelectorAll("#runs dt").length'), 2)
    assert.equal(await tipVisible(), true, 'The completed report includes the tip')
    await screen('stats-only')
    await click('sources')
    assert.match(await sources(), /Claude Code\s*Included · 1 prompt/)
    assert.match(await sources(), /Codex\s*Included · 1 prompt/)
    await screen('connections')
    writeFileSync(join(directory, 'truncated.jsonl'), '{')
    await click('rescan')
    await waitFor(() => run("document.getElementById('status').textContent === 'Partial coverage'"), 'partial refresh')
    await click('connections')
    assert.match(await sources(), /Claude Code\s*Partial · 1 prompt/)
    await run('document.querySelector("dialog").close()')
    await click('save')
    await waitFor(() => visible('confirm'), 'stats-only preview')
    assert.equal(await run('document.querySelector("#skills dt").innerText'), 'Custom skill 1')
    await click('cancel')
    assert.equal(await run('document.querySelector("#skills dt").innerText'), '/local-sample')
    assert.ok(!existsSync(output))
    await click('words')
    await waitFor(async () => !(await visible('words')), 'word counts')
    const extended = await run('window.wrapped.scan(true)')
    assert.ok(extended.words.human > 0 && extended.words.ai > 0)
    assert.ok(!JSON.stringify(extended).includes('secret-canary'))
  }
  await waitFor(() => visible('save'), 'Save button')
  assert.ok(!(await run('document.body.innerText')).includes('secret-canary'))
  assert.equal(await tipVisible(), true)
  await screen(label)
  if (demo) {
    assert.match(await run('document.querySelector("#subtitle").innerText'), /Longest streak 42 days/)
    assert.ok(await run('document.querySelector("#skills").getBoundingClientRect().x < document.querySelector("#tools").getBoundingClientRect().x'))
    assert.deepEqual(await run('Array.from([2,3], i => Array.from(document.querySelectorAll("td:nth-child("+i+") .stat span:last-child"), el => parseInt(el.innerText)).reduce((a,b)=>a+b))'), [100,100])
    await click('all-skills')
    const skills = await run('document.querySelector("#info").innerText')
    assert.match(skills, /407 recorded skill calls across 3 skills/)
    assert.match(skills, /Claude Code 312 · Codex 95/)
    await screen('skills')
    await run('document.querySelector("dialog").close()')
    await click('timing')
    assert.match(await run('document.querySelector("#info").innerText'), /1,742 of 1,836/)
    await screen('timing')
    await run('document.querySelector("dialog").close()')
    await click('monthly')
    assert.equal(await run('document.querySelectorAll("dialog[open] .month").length'), 12)
    await run('document.querySelector("dialog").close()')
    await run('document.querySelector("#apps tbody button").click()')
    const detail = await run('document.querySelector("#info").innerText')
    assert.match(detail, /Cache reads\s+64,000,000/)
    assert.match(detail, /Cache writes\s+15,000,000/)
    assert.match(detail, /Reported tokens\s+86,400,000/)
    assert.match(detail, /Longest prompt streak 28 days/)
    assert.match(detail, /1,560 from history · 245 SDK inputs excluded/)
    await screen('monthly')
    await click('daily-tokens')
    const daily = await run('document.querySelector("#info").innerText')
    assert.match(daily, /Jan 1 – Nov 30.+60,000,000/)
    assert.match(daily, /SDK runs.+3,500,000/)
    assert.match(daily, /Last 7 days.+22,400,000.+6 days recorded/)
    assert.match(daily, /Busiest.+Dec 12.+9,400,000/)
    assert.equal(await run('document.querySelectorAll(".daily .month").length'), 8)
    assert.ok(await run('document.querySelector(".daily .month").textContent.startsWith("Dec 15")'))
    await screen('daily')
    await run('document.querySelector(".daily").focus()')
    assert.ok(await run(`document.activeElement.matches('.daily[role="region"][aria-label="Daily token counts"][tabindex="0"]')`))
    await click('earlier-days')
    const earlier = await run('document.querySelector("#info").innerText')
    assert.match(earlier, /Input and output only.+5,000,000/)
    assert.match(earlier, /55,000,000 cache tokens/)
    assert.equal(await run('document.querySelectorAll(".daily .month").length'), 4)
    await screen('earlier')
    await click('monthly-prompts')
    assert.equal(await run('document.querySelectorAll("#info .month").length'), 12)
    await run('document.querySelector("dialog").close()')
    win.setContentSize(360, 420)
    await waitFor(() => run('innerWidth === 360'), 'narrow window')
    await screen('narrow')
    assert.ok(await run('Array.from(document.querySelectorAll(".stat")).every(el => el.scrollWidth <= el.clientWidth)'))
    await run('document.querySelector("#apps tbody button").click()')
    assert.ok(await run('document.querySelector(".month .bar").checkVisibility()'))
    await click('daily-tokens')
    await click('earlier-days')
    assert.ok(await run('document.querySelector(".daily").scrollWidth <= document.querySelector(".daily").clientWidth'))
    assert.ok(await run('document.getElementById("info").scrollWidth <= document.getElementById("info").clientWidth'))
    await run('document.querySelector("dialog").close()')
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'))
    await click('sources')
    assert.ok(await run('document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth'))
    assert.equal(await visible('rescan'), false)
    await screen('connections-narrow')
    await run('document.querySelector("dialog").close()')
  }
  await click('save')
  await waitFor(() => visible('confirm'), 'portrait preview')
  if (demo) await screen('narrow-preview')
  await click('confirm')
  await waitFor(() => existsSync(output) && !nativeImage.createFromPath(output).isEmpty(), 'PNG export')
  const image = nativeImage.createFromPath(output)
  assert.deepEqual(image.getSize(), { width: 1024, height: 1280 })
  writeFileSync('.context/' + label + '-portrait.png', image.toPNG())
  await click('zoom')
  await waitFor(() => win.isMaximized(), 'zoom')
  await click('zoom')
  await waitFor(() => !win.isMaximized(), 'restore')
  await click('minimize')
  await waitFor(() => win.isMinimized(), 'minimize')
  win.restore()
  await waitFor(() => !win.isMinimized(), 'restore from Dock')
  await click('close')
  await waitFor(() => win.isDestroyed(), 'close')
  console.log('Passed ' + label + ' smoke test')
}

launch(home, demo).then(test).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
})
