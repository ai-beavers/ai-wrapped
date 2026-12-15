import { app, BrowserWindow, dialog, Menu, protocol, session } from 'electron'
import { Worker } from 'node:worker_threads'
import { readFile, writeFile } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import { join } from 'node:path'
import { sample } from './demo.js'
import type { Report } from './stats.js'

const origin = 'wrapped://app/'
const mac = process.platform === 'darwin'
const contentPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'], ['renderer.js', 'text/javascript'],
  ['style.css', 'text/css'], ['icons.png', 'image/png'], ['dither.png', 'image/png'],
  ['hills.svg', 'image/svg+xml'], ['hillside.png', 'image/png'], ['claude.svg', 'image/svg+xml']
])

function registerUI() {
  const ui = session.fromPartition('wrapped')
  ui.setPermissionRequestHandler((_, __, callback) => callback(false))
  ui.setPermissionCheckHandler(() => false)
  ui.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(origin) }))

  const root = join(import.meta.dirname, 'ui')
  const wallpaper = existsSync(join(root, 'hillside.png')) ? 'hillside.png' : 'hills.svg'
  ui.protocol.handle('wrapped', async request => {
    const url = new URL(request.url)
    const asset = url.pathname.slice(1)
    const file = asset === 'hillside.png' ? wallpaper : asset
    const type = assets.get(file)
    if (!type || url.host !== 'app' || request.method !== 'GET') return new Response(null, { status: 404 })
    try {
      return new Response(await readFile(join(root, file)), { headers: {
        'Content-Type': type, 'Content-Security-Policy': contentPolicy, 'X-Content-Type-Options': 'nosniff'
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

function createWindow(portrait: boolean) {
  const win = new BrowserWindow({
    ...(portrait ? { width: 1024, height: 1280, enableLargerThanScreen: true, focusable: false }
      : { width: 952, height: 740, minWidth: 360, minHeight: 420 }),
    title: 'AI Wrapped', backgroundColor: '#c0c0c0', show: false, frame: false,
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'), partition: 'wrapped',
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: !app.isPackaged, spellcheck: false, backgroundThrottling: !portrait
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-attach-webview', event => event.preventDefault())
  return win
}

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, url: string) {
  return event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === url
}

function readUsage(owner: BrowserWindow, home: string, words: boolean) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: { home, words } })
  const stop = () => { void worker.terminate() }
  owner.once('closed', stop)
  return new Promise<Report>((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('Scan stopped')))
  }).finally(() => {
    owner.off('closed', stop)
    stop()
  })
}

async function portraitPNG(report: Report, demo: boolean) {
  const portrait = createWindow(true)
  const url = origin + 'index.html?export' + (demo ? '&demo' : '')
  const page = portrait.webContents
  const timer = setTimeout(() => portrait.destroy(), 15000)
  try {
    await portrait.loadURL(url)
    await new Promise<void>((resolve, reject) => {
      portrait.once('closed', () => reject(new Error('Export stopped')))
      page.ipc.once('ready', event => trusted(event, url) ? resolve() : reject())
      const skills = report.skills.map(({ name, count }) => ({ name, count }))
      page.send('export', { ...report, skills })
    })
    const image = await page.capturePage()
    if (image.isEmpty()) throw new Error('Empty image')
    return image.resize({ width: 1024, height: 1280, quality: 'best' }).toPNG()
  } finally {
    clearTimeout(timer)
    if (!portrait.isDestroyed()) portrait.destroy()
  }
}

async function showWindow(home: string, demo: boolean) {
  const win = createWindow(false)
  const ipc = win.webContents.ipc
  const url = origin + 'index.html' + (demo ? '?demo' : '')
  let report: Report | undefined
  let busy = false

  ipc.on('control', (event, action) => {
    if (!trusted(event, url)) return
    if (action === 'close') win.close()
    if (action === 'minimize') win.minimize()
    if (action === 'zoom') win.isMaximized() ? win.unmaximize() : win.maximize()
  })

  ipc.handle('scan', async (event, words) => {
    if (!trusted(event, url) || typeof words !== 'boolean' || busy || (words && !report?.apps.length)) {
      throw new Error('Invalid request')
    }
    busy = true
    try {
      report = demo ? sample : await readUsage(win, home, words)
      return report
    } catch {
      throw new Error('Could not read local usage')
    } finally {
      busy = false
    }
  })

  ipc.handle('save', async event => {
    if (!trusted(event, url) || !report?.apps.length || busy) return false
    busy = true
    try {
      const result = await dialog.showSaveDialog(win, {
        defaultPath: 'AI Wrapped ' + report.year + '.png',
        filters: [{ name: 'PNG image', extensions: ['png'] }]
      })
      if (result.canceled || !result.filePath || win.isDestroyed()) return false
      const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0)
      await writeFile(result.filePath, await portraitPNG(report, demo), { mode: 0o600, flag })
      return true
    } catch {
      throw new Error('Could not save the image')
    } finally {
      busy = false
    }
  })

  await win.loadURL(url)
  win.show()
  return win
}

export async function launch(home: string, demo: boolean) {
  app.enableSandbox()
  protocol.registerSchemesAsPrivileged([
    { scheme: 'wrapped', privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
  await app.whenReady()
  registerUI()
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'windowMenu', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }] }
  ]) : null)
  app.on('window-all-closed', () => { if (!mac) app.quit() })
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) void showWindow(home, demo).catch(() => app.quit())
  })
  return showWindow(home, demo)
}
