// How much of the computer Fleet takes: the same piece of work timed with Fleet closed, open, keeping still as while a
// gate runs, and at rest, and what each part of Fleet used meanwhile. Not a check: it only says numbers.
//   node test/speed.mjs
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const require = createRequire(`${appDir}/`)
const { chromium } = require('playwright-core')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (probe, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await probe(); if (v) return v } catch { /* again */ } await sleep(300) } return null }
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-speed-')))
const bin = path.join(home, '.local', 'bin')
fs.mkdirSync(bin, { recursive: true })
fs.copyFileSync(path.join(appDir, 'test', 'stand-in-claude.js'), path.join(bin, 'claude')); fs.chmodSync(path.join(bin, 'claude'), 0o755)
fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true })
const logFile = path.join(home, 'log'); fs.writeFileSync(logFile, '')
// the app, noting each short command it runs
const copy = path.join(home, 'app'); fs.mkdirSync(copy)
for (const f of ['main.js', 'preload.js', 'package.json']) fs.copyFileSync(path.join(appDir, f), path.join(copy, f))
const page0 = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8')
const RUN = /\n  const run = (async )?\(([^\n]*)\) => /
if (!RUN.test(page0)) throw new Error('the place where commands are run was not found')
fs.writeFileSync(path.join(copy, 'index.html'), page0.replace(RUN, (all, isAsync = '', args) => `\n  const run = async (...a) => { const at = performance.now(); try { return await run0(...a) } finally { (globalThis.ran ??= []).push([[a[0].split('/').pop(), ...(a[1] ?? []).slice(0, 2).map(x => String(x).slice(0, 44))].join(' '), performance.now() - at]) } }\n  const run0 = ${isAsync}(${args}) => `))
// eight sessions, two of them at work with a conversation that grows
const kids = []
const make = n => {
  const cwd = path.join(home, 'work', `app-${n}`); fs.mkdirSync(cwd, { recursive: true })
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true })
  const id = `a${n}a${n}a${n}a${n}-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`, file = path.join(dir, `${id}.jsonl`)
  const row = (type, text, i) => `${JSON.stringify({ type, uuid: `${n}-${i}`, parentUuid: i ? `${n}-${i - 1}` : null, isSidechain: false, cwd, sessionId: id, timestamp: new Date().toISOString(), message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })}\n`
  fs.writeFileSync(file, Array.from({ length: 400 }, (_, i) => row(i % 2 ? 'assistant' : 'user', `Turn ${i} of session ${n}. ${'Some words about the work. '.repeat(40)}`, i)).join(''))
  const kid = spawn('sleep', ['3000'], { cwd, detached: true, stdio: 'ignore' }); kids.push(kid)
  fs.writeFileSync(path.join(home, '.claude', 'sessions', `${kid.pid}.json`), JSON.stringify({ pid: kid.pid, sessionId: id, cwd, status: n <= 2 ? 'busy' : 'idle', startedAt: Date.now(), statusUpdatedAt: Date.now(), entrypoint: 'claude-vscode' }))
  let i = 400
  return () => fs.appendFileSync(file, row(i % 2 ? 'assistant' : 'user', `Turn ${i} goes on.`, i++))
}
const grow = Array.from({ length: 8 }, (_, i) => make(i + 1)).slice(0, 2)
const growing = setInterval(() => { for (const g of grow) g() }, 2000)
const workFile = path.join(home, 'work.js')
fs.writeFileSync(workFile, `const c = require('node:crypto'), t = process.hrtime.bigint(); let b = Buffer.alloc(1 << 20, 1); for (let i = 0; i < 300; i += 1) b = Buffer.concat([c.createHash('sha512').update(b).digest(), b.subarray(64)]); let n = 0; for (let i = 0; i < 2e8; i += 1) n = (n + i * 7) % 1000003; console.log(Number(process.hrtime.bigint() - t) / 1e6 + (n < 0 ? 1 : 0))`)
// one copy of the work, or one per processor as a real gate has: the time the last one took
const timed = many => Promise.all(Array.from({ length: many }, () => new Promise(done => { const kid = spawn(process.execPath, [workFile]); let out = ''; kid.stdout.on('data', d => { out += d }); kid.on('close', () => done(Number(out))) }))).then(all => Math.max(...all))
const middle = list => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)])
const cores = os.cpus().length
const time = async where => {
  const one = [], full = []
  for (let i = 0; i < 7; i += 1) { one.push(await timed(1)); full.push(await timed(cores)) }
  console.log(`${where}: one at a time ${middle(one)} ms, ${cores} at a time ${middle(full)} ms   [${one.map(Math.round).join(' ')} | ${full.map(Math.round).join(' ')}]`)
}
// processor seconds so far, a process's ended commands included (-S), by part of Fleet
const secs = t => { const [d, r] = t.includes('-') ? t.split('-') : ['0', t]; return Number(d) * 86400 + r.split(':').map(Number).reduce((a, b) => a * 60 + b, 0) }
const usedBy = () => {
  const read = flags => new Map(spawnSync('ps', [...flags, '-axww', '-o', 'pid=,time=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout.split('\n').map(l => /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], { t: secs(m[2]), args: m[3] }]))
  const own = read([]), all = process.platform === 'darwin' ? read(['-S']) : own, sum = {}
  const add = (k, v) => { sum[k] = (sum[k] ?? 0) + v }
  for (const [pid, p] of own) {
    if (/WindowServer/.test(p.args)) add('WindowServer', p.t)
    if (Number(pid) === process.pid) add('this test', p.t)
    if (!p.args.includes(home) || !/[Ee]lectron/.test(p.args)) continue
    const part = /--type=(\S+)/.exec(p.args)?.[1] ?? 'main'
    add(part, p.t)
    add(`${part}'s commands`, Math.max(0, (all.get(pid)?.t ?? p.t) - p.t))
  }
  return sum
}
await time('Fleet closed')
const port = 9800 + Math.floor(Math.random() * 100)
const app = spawn(require('electron'), [copy, '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'electron-data')}`], { env: { ...process.env, UV_USE_IO_URING: '0', HOME: home, SHELL: '/bin/bash', FLEET_TEST_LOG: logFile, FLEET_UPDATE_URL: 'http://127.0.0.1:9/none', PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' })
try {
  const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 40000)
  const page = await until(() => browser.contexts()[0]?.pages()[0], 10000)
  await until(async () => (await page.locator('.cardwrap').count()) >= 8, 40000)
  await sleep(25000)
  const states = {
    'open, everything moving': r => { r.touchedAt = Date.now() + 1e7; r.isAsked = false },
    'open, still as while a gate runs': r => { r.touchedAt = Date.now() + 1e7; r.isAsked = true },
    'open, at rest': r => { r.touchedAt = 0; r.isAsked = false },
  }
  for (const [name, set] of Object.entries(states)) {
    await page.evaluate(`(${set})(globalThis.fleetRest)`)
    await sleep(6000)
    const isWhat = await page.evaluate(() => ({ still: globalThis.fleetRest.isStill, rest: globalThis.fleetRest.isOn, ran: globalThis.ran.length }))
    const before = usedBy()
    await sleep(30000)
    const after = usedBy()
    const ran = await page.evaluate(from => { const m = {}; for (const [what, ms] of globalThis.ran.slice(from)) { m[what] ??= [0, 0]; m[what][0] += 1; m[what][1] += ms } return m }, isWhat.ran)
    console.log(`${name} ${JSON.stringify(isWhat)}: percent of one processor ${JSON.stringify(Object.fromEntries(Object.keys(after).map(k => [k, Math.round((after[k] - (before[k] ?? 0)) / 30 * 1000) / 10]).filter(([, v]) => v > 0.2)))}`)
    console.log(`  still moving: ${JSON.stringify(await page.evaluate(() => { const m = {}; for (const a of document.getAnimations()) { if (a.playState !== 'running') continue; const e = a.effect?.target; const k = `${a.animationName ?? a.transitionProperty ?? 'script'} .${e?.className?.baseVal ?? e?.className ?? ''}${a.effect?.pseudoElement ?? ''}`; m[k] = (m[k] ?? 0) + 1 } return m }))}`)
    console.log(`  commands in 30 s: ${Object.entries(ran).sort((a, b) => b[1][1] - a[1][1]).slice(0, 12).map(([what, [n, ms]]) => `${n}x ${what} (${Math.round(ms / n)} ms)`).join('; ')}`)
    console.log(`  memory: ${JSON.stringify(await page.evaluate(() => globalThis.fleetMemory()))}`)
    await time(`Fleet ${name}`)
  }
  await browser.close()
} finally {
  clearInterval(growing)
  app.kill()
}
await sleep(4000)
await time('Fleet closed again')
for (const kid of kids) { try { process.kill(-kid.pid) } catch { /* gone */ } }
process.exit(0)
