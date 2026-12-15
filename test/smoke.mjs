// Run with Electron. Only this test process can supply the synthetic home.
import { app, dialog, nativeImage } from 'electron'
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
    await screen('intro')
    await click('generate')
    await waitFor(() => run("document.getElementById('status').textContent === 'No history found'"), 'empty state')
    assert.equal(await run('window.wrapped.save()'), false)
    const directory = join(home, '.claude/projects/smoke')
    mkdirSync(directory, { recursive: true })
    const record = (uuid, role, content) => JSON.stringify({
      timestamp: new Date().toISOString(), uuid, sessionId: 'a', type: role,
      message: { role, content }
    })
    writeFileSync(join(directory, 'a.jsonl'), [
      record('1', 'user', 'synthetic secret-canary'),
      record('2', 'assistant', [{ type: 'text', text: 'Great question!' }])
    ].join('\n') + '\n')
    await click('generate')
    await waitFor(() => visible('words'), 'optional word analysis')
    const basic = await run('window.wrapped.scan(false)')
    assert.equal(basic.prompts, 1)
    assert.equal(basic.words, undefined)
    await click('save')
    await waitFor(() => visible('confirm'), 'stats-only preview')
    await click('cancel')
    assert.ok(!existsSync(output))
    await click('words')
    await waitFor(async () => !(await visible('words')), 'word counts')
    const extended = await run('window.wrapped.scan(true)')
    assert.ok(extended.words.human > 0 && extended.words.ai > 0)
    assert.ok(!JSON.stringify(extended).includes('secret-canary'))
  }
  await waitFor(() => visible('save'), 'Save button')
  assert.ok(!(await run('document.body.innerText')).includes('secret-canary'))
  await screen(label)
  if (demo) {
    await click('monthly')
    assert.equal(await run('document.querySelectorAll("dialog[open] .month").length'), 12)
    await run('document.querySelector("dialog").close()')
    await run('document.querySelector("#apps tbody button").click()')
    assert.ok((await run('document.querySelector("#info").innerText')).includes('64,000,000'))
    await screen('monthly')
    await run('document.querySelector("dialog").close()')
    win.setContentSize(360, 420)
    await waitFor(() => run('innerWidth === 360'), 'narrow window')
    await screen('narrow')
    assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'))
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
