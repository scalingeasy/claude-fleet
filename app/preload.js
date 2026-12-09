// Gives index.html the same `claude.use("desktop")` it gets as a Claude artifact, backed by Node,
// so one page runs both as the artifact and as this standalone app.
const { contextBridge, ipcRenderer } = require('electron')
const cp = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const isWin = process.platform === 'win32'
const home = os.homedir()
const expand = p => (p === '~' ? home : /^~[\\/]/.test(p) ? path.join(home, p.slice(2)) : path.isAbsolute(p) ? p : path.join(home, p))

// An app opened from the Dock or Start menu does not get the PATH a terminal has, so `claude`, `git`
// and `node` can be missing. Add the usual places, then whatever the login shell reports.
const pathSep = isWin ? ';' : ':'
const extra = isWin ? [] : [`${home}/.local/bin`, `${home}/.claude/local`, `${home}/.npm-global/bin`, '/opt/homebrew/bin', '/usr/local/bin']
const addToPath = dirs => {
  const have = new Set((process.env.PATH ?? '').split(pathSep))
  process.env.PATH = [...have, ...dirs.filter(d => d && !have.has(d))].join(pathSep)
}
addToPath(extra)
if (!isWin) {
  cp.execFile(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "__FLEET__%s" "$PATH"'], { timeout: 5000 }, (error, stdout) => {
    const at = String(stdout ?? '').lastIndexOf('__FLEET__')
    if (at >= 0) addToPath(stdout.slice(at + 9).trim().split(':'))
  })
}

// On Windows `claude` may be claude.exe or an npm claude.cmd; only the first runs without a shell.
const winQuote = arg => `"${String(arg).replace(/"/g, '""')}"`
const resolveWin = cmd => {
  if (!isWin || cmd !== 'claude') return { cmd, viaShell: false }
  try {
    const found = cp.execFileSync('where.exe', ['claude'], { encoding: 'utf8', timeout: 4000 }).split(/\r?\n/).filter(Boolean)
    const exe = found.find(f => /\.exe$/i.test(f))
    if (exe) return { cmd: exe, viaShell: false }
    if (found[0]) return { cmd: found[0], viaShell: true }
  } catch { /* not on PATH */ }
  return { cmd, viaShell: false }
}

const spawn = (command, args = [], options = {}) => {
  const { cmd, viaShell } = resolveWin(command)
  let child
  let failure = null
  try {
    child = viaShell
      ? cp.spawn(winQuote(cmd), args.map(winQuote), { cwd: options.cwd ? expand(options.cwd) : home, env: { ...process.env, ...options.env }, shell: true, windowsHide: true })
      : cp.spawn(cmd, args, { cwd: options.cwd ? expand(options.cwd) : home, env: { ...process.env, ...options.env }, shell: Boolean(options.shell), windowsHide: true })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdin.on('error', () => {})
  } catch (error) {
    failure = error
  }
  const text = stream => ({ on: (_event, listener) => { if (child) stream().on('data', chunk => listener(String(chunk))) } })
  return {
    pid: Promise.resolve(child?.pid ?? null),
    stdout: text(() => child.stdout),
    stderr: text(() => child.stderr),
    stdin: {
      write: data => new Promise(resolve => (child ? child.stdin.write(data, () => resolve(true)) : resolve(false))),
      end: () => new Promise(resolve => (child ? child.stdin.end(() => resolve(true)) : resolve(false))),
    },
    on: (event, listener) => {
      if (!child) {
        if (event === 'error') setTimeout(() => listener(new Error(`${failure?.code ?? 'ENOENT'}: ${failure?.message ?? 'could not start'}`)), 0)
        return
      }
      if (event === 'error') child.on('error', error => listener(new Error(`${error.code ?? 'EIO'}: ${error.message}`)))
      else child.on(event, (code, signal) => listener(code, signal))
    },
    kill: signal => Promise.resolve(child ? child.kill(signal) : false),
  }
}

const stats = s => ({
  size: s.size, mode: s.mode, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, birthtimeMs: s.birthtimeMs,
  isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink(),
})
const granted = { 'full-access': 'granted', notifications: 'granted', shortcuts: 'unavailable', overlay: 'unavailable', 'menu-bar': 'unavailable' }

const desktop = {
  install: { state: async () => 'installed' },
  permissions: {
    state: async name => (name ? granted[name] ?? 'unavailable' : { ...granted }),
    request: async () => ({ ...granted }),
    manage: async () => {},
  },
  window: { setOptions: async options => ({ applied: 'now', reloading: false, options }) },
  app: { dock: { setIcon: async () => ({ written: false }) } },
  os: { platform: async () => process.platform, arch: async () => process.arch, homedir: async () => home, tmpdir: async () => os.tmpdir() },
  fs: {
    readFile: (p, encoding) => (encoding ? fs.readFile(expand(p), encoding) : fs.readFile(expand(p)).then(b => new Uint8Array(b))),
    writeFile: (p, data, encoding) => fs.writeFile(expand(p), data, encoding),
    readdir: async p => (await fs.readdir(expand(p), { withFileTypes: true })).map(d => ({
      name: d.name, isFile: d.isFile(), isDirectory: d.isDirectory(), isSymbolicLink: d.isSymbolicLink(),
    })),
    stat: async p => stats(await fs.stat(expand(p))),
    exists: p => fs.access(expand(p)).then(() => true, () => false),
    mkdir: (p, options) => fs.mkdir(expand(p), options).then(() => {}),
  },
  childProcess: { spawn },
  notification: {
    show: async ({ body }) => { new Notification('Claude Fleet', { body: String(body).slice(0, 300) }) },
  },
}

// The brief is written by Claude Code itself, in print mode, from a folder of its own so the
// short-lived session it makes can be told apart and left out of the list.
const BRIEF_DIR = path.join(os.tmpdir(), 'claude-fleet-brief')
const ask = (input, options = {}) => new Promise((resolve, reject) => {
  const prompt = typeof input === 'string' ? input : input.map(turn => turn.content).join('\n\n')
  fs.mkdir(BRIEF_DIR, { recursive: true }).then(() => {
    const child = spawn('claude', ['-p', '--model', 'sonnet'], { cwd: BRIEF_DIR })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('timeout: Claude took longer than two minutes')) }, 120000)
    child.stdout.on('data', chunk => {
      out += chunk
      options.onText?.({ text: out, delta: chunk })
    })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', error => { clearTimeout(timer); reject(new Error(`not_available: ${error.message}`)) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0 && out.trim() !== '') resolve({ text: out, truncated: false })
      else reject(new Error(`failed: ${(err || out || `claude exited with ${code}`).trim().slice(0, 200)}`))
    })
    child.stdin.write(prompt).then(() => child.stdin.end())
  }, reject)
})

contextBridge.exposeInMainWorld('claude', {
  use: async name => (name === 'desktop' ? desktop : name === 'sample' ? ask : null),
})

// Only the standalone app has these: the system's own folder picker, and fetching a newer index.html.
contextBridge.exposeInMainWorld('fleetNative', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  setBadge: count => ipcRenderer.invoke('set-badge', count),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  applyUpdate: () => ipcRenderer.invoke('update-apply'),
})
