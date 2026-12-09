// Claude Fleet as a standalone desktop app: one window that shows index.html.
// Everything the page does on this computer goes through preload.js.
const { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

// ---- Updating without reinstalling ----
// Nearly all of the app is index.html. A newer copy of that one file can be fetched from the repository
// and used in place of the one this build shipped with. It is only ever fetched from this address, only
// used after the person presses Update, and a change to main.js or preload.js still needs a new install.
const SHELL = 1
const UPDATE_URL = process.env.FLEET_UPDATE_URL || 'https://raw.githubusercontent.com/scalingeasy/claude-fleet/desktop-app/app/index.html'
const shipped = path.join(__dirname, 'index.html')
const fetchedPath = () => path.join(app.getPath('userData'), 'page', 'index.html')
const versionOf = text => /const APP_VERSION = '(\d+)\.(\d+)\.(\d+)'/.exec(text)?.slice(1).map(Number) ?? null
const isNewer = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const readPage = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
const pageToLoad = () => {
  const mine = versionOf(readPage(shipped))
  const got = versionOf(readPage(fetchedPath()))
  return mine && got && isNewer(got, mine) > 0 ? fetchedPath() : shipped
}
let pending = ''

ipcMain.handle('update-check', async () => {
  const current = versionOf(readPage(pageToLoad()))
  const reply = await net.fetch(`${UPDATE_URL}?t=${Date.now()}`, { cache: 'no-store' })
  if (!reply.ok) throw new Error(`the update address answered ${reply.status}`)
  const text = await reply.text()
  const latest = versionOf(text)
  if (!latest || text.length < 20000 || !text.includes('<title>Claude Fleet</title>')) throw new Error('what came back is not Claude Fleet')
  const needsShell = Number(/const NEEDS_SHELL = (\d+)/.exec(text)?.[1] ?? 1)
  const hasUpdate = isNewer(latest, current) > 0
  pending = hasUpdate && needsShell <= SHELL ? text : ''
  return { current: current.join('.'), latest: latest.join('.'), hasUpdate, needsInstall: hasUpdate && needsShell > SHELL }
})
ipcMain.handle('update-apply', async event => {
  if (pending === '') return false
  fs.mkdirSync(path.dirname(fetchedPath()), { recursive: true })
  fs.writeFileSync(fetchedPath(), pending)
  pending = ''
  BrowserWindow.fromWebContents(event.sender)?.loadFile(fetchedPath())
  return true
})

const createWindow = () => {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 820,
    minHeight: 600,
    title: 'Claude Fleet',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0C1224' : '#E7EAEF',
    autoHideMenuBar: true,
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload reads session files and runs ps, tail, git, curl and claude, so it needs Node.
      sandbox: false,
    },
  })
  // The page is one local file. It never navigates, and a link opens in the browser.
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.loadFile(pageToLoad())

  // For checking a build without a person: FLEET_SHOT=/path/to.png saves a picture of the window and quits.
  const shot = process.env.FLEET_SHOT
  if (shot) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG())
        app.quit()
      }, Number(process.env.FLEET_SHOT_AFTER_MS ?? 6000))
    })
  }
  return win
}

// How many sessions wait on the person, shown on the dock icon (macOS, and Linux desktops that support it).
ipcMain.handle('set-badge', (_event, count) => { try { app.setBadgeCount(Math.max(0, Math.min(99, Number(count) || 0))) } catch { /* not supported here */ } })
ipcMain.handle('pick-folder', async event => {
  const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] })
  return picked.canceled ? '' : picked.filePaths[0] ?? ''
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.whenReady().then(() => {
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
