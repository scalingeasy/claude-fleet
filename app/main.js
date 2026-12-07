// Claude Fleet as a standalone desktop app: one window that shows index.html.
// Everything the page does on this computer goes through preload.js.
const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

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
  win.loadFile(path.join(__dirname, 'index.html'))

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
