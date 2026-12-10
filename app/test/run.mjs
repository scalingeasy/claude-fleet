// The app's own checks, run on every push (see .github/workflows/desktop-app.yml) and by hand with `npm test`.
//
//   1. The page's script parses.
//   2. The page in a plain browser with its sample data: search, shortcuts, several recipients, attachments, colours.
//   3. The real app (Electron) against a made-up home folder and a stand-in `claude` (Mac and Linux): finding
//      sessions, sending, permission requests, stopping, failures, and the problem report.
//
// Nothing here touches the real ~/.claude or needs a signed-in Claude Code.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let fails = 0
const check = (name, ok, extra = '') => {
  if (!ok) fails += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  [${String(extra).replace(/\s+/g, ' ').slice(0, 300)}]` : ''}`)
}
// Waits until `probe` gives something truthy, and hands it back; null when it never does.
const until = async (probe, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { const got = await probe(); if (got) return got } catch { /* not yet */ }
    await sleep(250)
  }
  return null
}

// ---------------------------------------------------------------- 1. the script parses
const html = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8')
const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)[1]
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-test-'))
fs.writeFileSync(path.join(tmp, 'page.mjs'), script)
check('the page script parses', spawnSync(process.execPath, ['--check', path.join(tmp, 'page.mjs')]).status === 0)
const version = /const APP_VERSION = '([\d.]+)'/.exec(html)[1]
check('package.json carries the same version as the page', JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version === version, version)

// ---------------------------------------------------------------- 2. sample data in a browser
const sample = async () => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  const text = sel => page.locator(sel).innerText()
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.goto(`file://${path.join(appDir, 'index.html').replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1')}`)
  await page.waitForSelector('.cardwrap')
  await sleep(1200)
  const cards = await page.locator('.cardwrap').count()
  check('sample: cards show', cards >= 3, `${cards} cards`)
  const rows = await page.locator('.side-row').count()

  await page.keyboard.press(`${mod}+k`)
  check('sample: the search shortcut focuses search', await page.evaluate(() => document.activeElement?.id === 'find'))
  const word = (await page.evaluate(() => document.querySelector('.side-name').textContent)).split(/\s+/).find(w => w.length > 3).toLowerCase()
  await page.keyboard.type(word)
  await sleep(900)
  const seen = await page.locator('.side-row:visible').count()
  check('sample: search narrows the list', seen >= 1 && seen < rows, `${seen} of ${rows}`)
  await page.fill('#find', 'zzzzqq')
  await sleep(700)
  check('sample: no match says so', /No session matches/.test(await text('#find-note')))
  await page.fill('#find', '')

  await page.click('#prompt')
  await page.keyboard.press(`${mod}+2`)
  check('sample: the card shortcut picks the second card', await page.evaluate(() => document.querySelectorAll('.cardwrap')[1].classList.contains('col-on')))
  await page.keyboard.press(`${mod}+/`)
  check('sample: the help shortcut opens help', await page.locator('#f-help').isVisible())
  await page.keyboard.press('Escape')

  // moving cards: drag the first card past the third, and it stays there
  const namesNow = () => page.evaluate(() => [...document.querySelectorAll('.cardwrap')].sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(w => w.querySelector('.card-proj').textContent))
  const start = await namesNow()
  const boxOf = async i => page.locator('.cardwrap .card').nth(i).boundingBox()
  const first = await boxOf(0)
  const third = await boxOf(2)
  const selectedBefore = await page.evaluate(() => document.querySelector('.cardwrap.col-on .card-proj').textContent)
  await page.mouse.move(first.x + first.width / 2, first.y + 60)
  await page.mouse.down()
  for (let step = 1; step <= 24; step += 1) { await page.mouse.move(first.x + first.width / 2 + ((third.x - first.x) * step) / 24, first.y + 60 + step / 2); await sleep(16) }
  const mid = await page.evaluate(() => ({ lifted: document.querySelectorAll('.cardwrap[data-drag="me"]').length, shifted: [...document.querySelectorAll('.cardwrap')].filter(w => !w.dataset.drag && w.style.transform).length, cols: [...document.querySelectorAll('.cardwrap')].map(w => w.style.gridColumn).join() }))
  check('sample: a dragged card lifts and two others slide aside', mid.lifted === 1 && mid.shifted === 2, JSON.stringify(mid))
  await page.mouse.up()
  await sleep(500)
  const moved = await namesNow()
  check('sample: dropping it puts it third', moved[2] === start[0] && moved[0] === start[1] && moved[1] === start[2], moved.join(' | '))
  check('sample: nothing is left shifted after the drop', await page.evaluate(() => [...document.querySelectorAll('.cardwrap')].every(w => !w.style.transform && !w.dataset.drag) && !document.querySelector('.fleet.dragging, .fleet.settling')))
  check('sample: the drag did not count as a click', (await page.evaluate(() => document.querySelector('.cardwrap.col-on .card-proj').textContent)) === selectedBefore)
  check('sample: the order is remembered', (await page.evaluate(() => JSON.parse(localStorage.getItem('fleet-card-order') ?? '[]').length)) === moved.length)
  await page.reload()
  await page.waitForSelector('.cardwrap')
  await sleep(1200)
  check('sample: and it is the same after reopening', (await namesNow()).join() === moved.join(), (await namesNow()).join(' | '))
  // Esc puts a dragged card back
  const again = await boxOf(0)
  await page.mouse.move(again.x + again.width / 2, again.y + 60)
  await page.mouse.down()
  for (let step = 1; step <= 12; step += 1) { await page.mouse.move(again.x + again.width / 2 + step * 30, again.y + 60); await sleep(16) }
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await sleep(500)
  check('sample: Esc puts a dragged card back', (await namesNow()).join() === moved.join())
  // and by keyboard
  await page.locator('.cardwrap .card').nth(0).click()
  await page.keyboard.press(`${mod}+Shift+ArrowRight`)
  await sleep(900)
  const nudged = await namesNow()
  check('sample: the keyboard moves the selected card one place', nudged[1] === moved[0] && nudged[0] === moved[1], nudged.join(' | '))
  await page.evaluate(() => localStorage.removeItem('fleet-card-order'))
  await page.reload()
  await page.waitForSelector('.cardwrap')
  await sleep(1200)

  await page.locator('.cardwrap .card').nth(0).click()
  await page.click('#more')
  await page.locator('#to-menu .to-row').nth(2).click()
  check('sample: a second recipient is named', /and 1 more/.test(await text('#target')))
  await page.keyboard.press('Escape')
  await page.fill('#prompt', 'hello both')
  await page.keyboard.press('Enter')
  await sleep(300)
  check('sample: sent to two', /Shown on 2 cards only/.test(await text('#bar-note')), await text('#bar-note'))
  check('sample: back to one recipient', (await page.locator('.cardwrap.col-on').count()) === 1)
  await page.locator('.cardwrap .card').nth(2).click({ modifiers: [mod] })
  check('sample: modifier+click adds a card', /and 1 more/.test(await text('#target')))
  await page.fill('#prompt', '!ls')
  check('sample: a shell command is refused for several', /one session at a time/.test(await text('#bar-note')))
  await page.fill('#prompt', '')
  await page.locator('.cardwrap .card').nth(0).click()

  await page.setInputFiles('#attach-file', { name: 'shot one.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) })
  await sleep(300)
  check('sample: attachment chip shows', /shot one\.png/.test(await text('#attach-list')))
  await page.keyboard.press('Enter')
  await sleep(300)
  check('sample: chip cleared after sending', !(await page.locator('#attach-list').isVisible()))

  await page.click('[data-tool="slack"]')
  await page.evaluate(() => { document.getElementById('slack-set').disabled = false })
  const looks = { ember: 'rgb(38, 36, 34)', amber: 'rgb(239, 232, 214)', pine: 'rgb(12, 43, 34)', mono: 'rgb(242, 242, 242)', tide: 'rgb(22, 35, 35)' }
  const got = {}
  for (const name of Object.keys(looks)) {
    await page.click(`[data-theme-pick="${name}"]`)
    await sleep(900)
    got[name] = await page.evaluate(() => { const probe = document.createElement('i'); probe.style.background = 'var(--bg)'; document.body.append(probe); const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c })
    if (process.env.FLEET_TEST_SHOTS) { await page.keyboard.press('Escape'); await sleep(700); await page.screenshot({ path: `${process.env.FLEET_TEST_SHOTS}/theme-${name}.png` }); await page.click('[data-tool="slack"]'); await page.evaluate(() => { document.getElementById('slack-set').disabled = false }) }
  }
  check('sample: each palette theme applies its own colours', Object.keys(looks).every(name => got[name] === looks[name]), JSON.stringify(got))
  await page.click('[data-theme-pick=""]')
  const project = await page.locator('.color-name').first().innerText()
  await page.locator('.color-row').first().locator('.swatch').nth(6).click()
  await sleep(200)
  const colours = await page.evaluate(p => [...document.querySelectorAll('.cardwrap')].filter(c => c.textContent.includes(p)).map(c => c.style.getPropertyValue('--app')), project)
  check('sample: picking a colour recolours the app', colours.length > 0 && colours.every(c => c === colours[0]) && (await page.locator('.color-row').first().locator('.swatch[aria-pressed="true"]').count()) === 1, colours[0])
  await page.keyboard.press('Escape')

  // a part of the page that breaks is caught, said, and lands in the report
  await page.evaluate(() => { setTimeout(() => { throw new Error('made-up crash for the test') }, 0) })
  check('sample: a crash shows the note', Boolean(await until(() => page.locator('#crash-note').isVisible(), 3000)))
  await page.click('#crash-report')
  await page.click('#report-go')
  const report = await until(async () => { const t = await page.locator('#report-text').innerText(); return t.includes('What went wrong') ? t : null }, 5000)
  check('sample: the report names the crash and the version', Boolean(report) && report.includes('made-up crash for the test') && report.includes(`App: ${version}`), (report ?? '').slice(0, 120))
  check('sample: no other page errors', errors.filter(e => !e.includes('made-up crash')).length === 0, errors.join(' // '))
  await browser.close()
}

// ---------------------------------------------------------------- 3. the real app, made-up home
const ID = { fresh: 'a0a0a0a0-7777-4777-8777-777777777777', web1: 'f1f1f1f1-6666-4666-8666-666666666661', web2: 'f2f2f2f2-6666-4666-8666-666666666662', web3: 'f3f3f3f3-6666-4666-8666-666666666663', nested: 'eeeeeeee-5555-4555-8555-555555555555', shop: 'aaaaaaaa-1111-4111-8111-111111111111', blog: 'bbbbbbbb-2222-4222-8222-222222222222', docs: 'cccccccc-3333-4333-8333-333333333333', api: 'dddddddd-4444-4444-8444-444444444444' }
const live = async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-home-')))
  const logFile = path.join(home, 'stand-in.log')
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(path.join(appDir, 'test', 'stand-in-claude.js'), path.join(bin, 'claude'))
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  fs.writeFileSync(logFile, '')
  const kids = []
  const slug = folder => folder.replace(/[^A-Za-z0-9]/g, '-')
  const transcript = (name, ask, reply, folder = name) => {
    const cwd = path.join(home, 'work', folder)
    fs.mkdirSync(cwd, { recursive: true })
    const dir = path.join(home, '.claude', 'projects', slug(cwd))
    fs.mkdirSync(dir, { recursive: true })
    const base = { isSidechain: false, cwd, sessionId: ID[name], timestamp: new Date().toISOString() }
    fs.writeFileSync(path.join(dir, `${ID[name]}.jsonl`), [
      { parentUuid: null, ...base, type: 'user', message: { role: 'user', content: ask }, uuid: `${name}-u1` },
      // with no reply the record stops mid-task, as when an editor is closed while Claude works
      ...(reply === null ? [] : [{ parentUuid: `${name}-u1`, ...base, type: 'assistant', message: { role: 'assistant', model: 'stand-in', content: [{ type: 'text', text: reply }] }, uuid: `${name}-a1` }]),
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    return cwd
  }
  const register = (name, pid, entrypoint, folder = name) => {
    fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: ID[name], cwd: path.join(home, 'work', folder), status: 'idle', startedAt: Date.now(), statusUpdatedAt: Date.now(), entrypoint }))
  }
  const idle = (cwd, env = {}, argv0 = 'sleep') => {
    const kid = spawn('bash', ['-c', `exec -a ${argv0} sleep 900`], { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' })
    kids.push(kid)
    return kid.pid
  }
  // two sessions an editor registered, each with a live process
  register('shop', idle(transcript('shop', 'Fix the checkout rounding', 'Rounding is fixed and the marmalade invoice test passes.')), 'claude-vscode')
  register('blog', idle(transcript('blog', 'Write the launch post', 'Draft is ready for review.')), 'claude-vscode')
  // one working in a hidden subfolder of the blog repository: it belongs to the blog app, not to an app called ".ai"
  spawnSync('git', ['init', '-q', path.join(home, 'work', 'blog')])
  register('nested', idle(transcript('nested', 'Check the prompt files', 'Prompt files are fine.', path.join('blog', '.ai'))), 'claude-vscode', path.join('blog', '.ai'))
  // one with no register entry: found only as a running `claude` process in its folder, as on a Mac with VS Code.
  // That process keeps its settings somewhere else, which must not leak into turns sent to the session.
  fs.mkdirSync(path.join(home, 'elsewhere', 'projects'), { recursive: true })
  idle(transcript('docs', 'Tidy the install guide', 'The guide is tidied.'), { CLAUDE_CONFIG_DIR: path.join(home, 'elsewhere') }, 'claude')
  // one in a real tmux pane, when tmux is here: a message is typed into it
  const hasTmux = spawnSync('tmux', ['-V']).status === 0
  const typedFile = path.join(home, 'typed.log')
  const tmuxEnv = { ...process.env, HOME: home, TMUX_TMPDIR: home }
  if (hasTmux) {
    const cwd = transcript('api', 'Add the health endpoint', 'Health endpoint added.')
    spawnSync('tmux', ['new-session', '-d', '-s', 'fleet-test', '-x', '200', '-y', '50', '-c', cwd, `cat > ${typedFile}`], { env: tmuxEnv })
    await sleep(500)
    const pane = Number(spawnSync('tmux', ['list-panes', '-a', '-F', '#{pane_pid}'], { env: tmuxEnv, encoding: 'utf8' }).stdout.trim().split('\n')[0])
    register('api', pane, 'cli')
  }
  const expected = hasTmux ? 5 : 4

  const port = 9400 + Math.floor(Math.random() * 400)
  const electron = require('electron')
  const app = spawn(electron, [appDir, '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'electron-data')}`], {
    env: { ...process.env, HOME: home, TMUX_TMPDIR: home, SHELL: '/bin/bash', FLEET_TEST_LOG: logFile, FLEET_UPDATE_URL: 'http://127.0.0.1:9/none', PATH: `${bin}:${process.env.PATH}` },
    stdio: 'ignore',
  })
  const stop = () => {
    try { app.kill() } catch { /* gone */ }
    for (const kid of kids) { try { process.kill(-kid.pid) } catch { /* gone */ } }
    if (hasTmux) spawnSync('tmux', ['kill-server'], { env: tmuxEnv })
  }
  try {
    const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 40000)
    if (!browser) { check('live: the app starts', false, 'no answer on the debugging port'); return }
    const page = await until(() => browser.contexts()[0]?.pages()[0], 10000)
    const errors = []
    page.on('pageerror', e => errors.push(String(e)))
    const text = sel => page.locator(sel).innerText()
    const logged = () => fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const cardOf = name => page.locator('.cardwrap', { hasText: name }).locator('.card')
    const pick = async name => { await cardOf(name).click(); await sleep(200) }
    const send = async words => { await page.fill('#prompt', words); await page.keyboard.press('Enter') }
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

    const found = await until(async () => (await page.locator('.cardwrap').count()) === expected, 30000)
    check(`live: all ${expected} sessions are found`, Boolean(found), `${await page.locator('.cardwrap').count()} cards: ${(await page.locator('.side-row').allInnerTexts()).join(' | ')}`)
    check('live: the session with no register entry is found by its process', Boolean(await until(async () => (await cardOf('Tidy the install guide').count()) === 1, 10000)), (await page.locator('.cardwrap h3, .cardwrap .card-name').allInnerTexts()).join(' | '))
    // a transcript written seconds ago reads as possibly busy; wait until every card has settled
    await until(async () => (await page.locator('.cardwrap').filter({ hasText: /\bdone\b/ }).count()) === expected, 40000)

    const nestedTag = await page.locator('.cardwrap', { hasText: 'Check the prompt files' }).locator('.ptag, .project-tag, [class*="tag"]').first().innerText().catch(() => '')
    const pills = await page.locator('#scope').innerText()
    check('live: a session in a hidden subfolder counts with its repository', /blog/.test(nestedTag) && !pills.includes('.ai'), `tag "${nestedTag}", pills "${pills}"`)

    // search inside conversations
    await page.keyboard.press(`${mod}+k`)
    await page.keyboard.type('marmalade')
    const hit = await until(async () => (await page.locator('.side-row:visible').count()) === 1 && /found/.test(await text('#find-note')), 8000)
    check('live: search finds a word said inside a conversation', Boolean(hit), await text('#find-note'))
    await page.fill('#find', '')

    // one message with a file, to every session
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    await pick('Fix the checkout rounding')
    await page.setInputFiles('#attach-file', { name: 'my screen shot.png', mimeType: 'image/png', buffer: png })
    const attachDir = path.join(home, '.claude', 'fleet', 'attachments')
    const saved = await until(() => fs.existsSync(attachDir) && fs.readdirSync(attachDir)[0], 6000)
    check('live: the attachment is saved, byte for byte', Boolean(saved) && fs.readFileSync(path.join(attachDir, saved)).equals(png), saved)
    await page.click('#prompt')
    await page.keyboard.press(`${mod}+Shift+A`)
    check('live: the shortcut picks every card', new RegExp(`and ${expected - 1} more`).test(await text('#target')), await text('#target'))
    await send('Please check this picture')
    const turns = await until(() => { const rows = logged().filter(r => r.event === 'message'); return rows.length === 4 ? rows : null }, 15000)
    check('live: each editor session got one turn', Boolean(turns) && new Set(turns.map(r => r.id)).size === 4, `${logged().length} logged`)
    check('live: the message names the saved file', Boolean(turns) && turns.every(r => r.text.includes('Please check this picture') && r.text.includes(path.join(attachDir, String(saved)))))
    check('live: no turn borrowed another process\'s settings folder', Boolean(turns) && turns.every(r => r.config === ''), JSON.stringify((turns ?? []).map(r => r.config)))
    if (hasTmux) {
      spawnSync('tmux', ['send-keys', '-t', 'fleet-test', 'C-d'], { env: tmuxEnv })
      const typed = await until(() => fs.existsSync(typedFile) && fs.readFileSync(typedFile, 'utf8').includes('Please check this picture'), 6000)
      check('live: the terminal session had it typed in', Boolean(typed))
    }
    const sent = fs.readFileSync(path.join(home, '.claude', 'fleet', 'sent.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    check('live: sent.jsonl has one line per turn, in the agreed format', sent.length === 4 && sent.every(r => Object.keys(r).join() === 'at,sessionId,sha256,chars,app' && /^[0-9a-f]{64}$/.test(r.sha256)), `${sent.length} lines`)
    await until(async () => (await page.locator('.cardwrap').filter({ hasText: /\bdone\b/ }).count()) >= 4, 30000)

    // a permission request is asked here and the answer goes back
    await pick('Write the launch post')
    await send('NEEDS-PERMISSION please')
    const asked = await until(() => page.locator('#approve-yes').isVisible(), 10000)
    check('live: a permission request is shown', Boolean(asked))
    if (asked) await page.click('#approve-yes')
    const allowed = await until(() => logged().find(r => r.event === 'permission'), 8000)
    check('live: Allow reaches Claude Code', allowed?.answer === 'allow', JSON.stringify(allowed))
    await until(async () => /replied/.test(await text('#bar-note')), 8000)

    // Stop breaks a turn off
    await pick('Write the launch post')
    await send('SLOW job')
    const canStop = await until(() => page.locator('#stop').isVisible(), 8000)
    if (canStop) await page.click('#stop')
    const stopped = await until(() => logged().find(r => r.event === 'interrupt'), 8000)
    check('live: Stop interrupts the turn', Boolean(stopped), await text('#bar-note'))
    await until(async () => /stopped/i.test(await text('#bar-note')), 8000)

    // a used-up model: said plainly, remembered, and the message can go again on another model
    await pick('Write the launch post')
    await until(async () => !(await page.locator('#send').isDisabled()), 30000)
    await send('LIMIT-HIT please')
    const limitNote = await until(async () => { const note = await text('#bar-note'); return /allowance is used up/.test(note) ? note : null }, 10000)
    check('live: a used-up model is said plainly, with when it resets', Boolean(limitNote) && limitNote.includes('Fable allowance is used up until Dec 12 at 8am (Africa/Cairo)') && !limitNote.includes('ended as success'), limitNote ?? await text('#bar-note'))
    await page.selectOption('#pick-model', 'fable')
    const warned = await until(async () => /Fable is used up until Dec 12 at 8am/.test(await text('#bar-note')), 5000)
    check('live: a message about to go on that model is warned about', Boolean(warned), await text('#bar-note'))
    await page.locator('.cardwrap', { hasText: 'Write the launch post' }).locator('.card').dblclick()
    const retry = page.locator('.fail-row button', { hasText: 'Send again with Opus' })
    const hasRetry = await until(() => retry.isVisible(), 8000)
    check('live: the message offers Send again with Opus', Boolean(hasRetry))
    const said = await until(async () => (await text('#thread')).includes('No reply: your Fable allowance is used up'), 8000)
    check('live: the conversation says why there was no reply', Boolean(said), (await text('#thread')).slice(-300))
    if (hasRetry) await retry.click()
    const onOpus = await until(() => logged().find(r => r.event === 'message' && r.text === 'LIMIT-HIT please' && r.model === 'opus'), 10000)
    check('live: Send again goes on Opus', Boolean(onOpus), JSON.stringify(logged().slice(-2)))
    await until(async () => /replied/.test(await text('#bar-note')), 10000)
    check('live: no warning once it is on another model', !/is used up/.test(await text('#bar-note')), await text('#bar-note'))
    await page.keyboard.press('Escape')
    await sleep(700)

    // a turn Claude Code refuses: the reason is plain, it is logged, and the message can start a new session
    await pick('Tidy the install guide')
    await until(async () => !(await page.locator('#send').isDisabled()), 30000)
    await send('FAIL-TURN and carry on')
    const why = await until(async () => { const note = await text('#bar-note'); return /could not take the message/.test(note) ? note : null }, 10000)
    check('live: a refused turn says why, once', Boolean(why) && /could not find this conversation, although its file is there/.test(why) && (why.match(/could not find/g) ?? []).length === 1, why)
    await cardOf('Tidy the install guide').dblclick()
    await page.locator('.cardwrap', { hasText: 'Tidy the install guide' }).locator('.expand').click({ force: true }).catch(() => {})
    const fresh = page.locator('.fail-row button', { hasText: 'Start a new session with it' })
    const hasFresh = await until(() => fresh.isVisible(), 6000)
    check('live: the failed message offers a new session', Boolean(hasFresh))
    if (hasFresh) await fresh.click()
    const started = await until(() => logged().find(r => r.event === 'message' && r.isResume === false), 10000)
    check('live: the new session starts in the same folder with that message', Boolean(started) && started.cwd === path.join(home, 'work', 'docs') && started.text.includes('FAIL-TURN and carry on'), JSON.stringify(started ?? null))

    // a session whose folder is gone says so before anything is typed
    fs.renameSync(path.join(home, 'work', 'shop'), path.join(home, 'work', 'shop-moved'))
    const blocked = await until(async () => (await page.locator('.cardwrap', { hasText: 'Fix the checkout rounding' }).innerText()).includes('Cannot be written to from here'), 30000)
    check('live: a session whose folder is gone says so on its card', Boolean(blocked))
    await page.keyboard.press('Escape')
    await sleep(600)
    await pick('Fix the checkout rounding')
    check('live: and Send is off for it', await page.locator('#send').isDisabled(), await text('#bar-note'))

    // VS Code closed: a session it ran keeps its card, says it is not running, and can be carried on from here
    const webDir = path.join(home, 'work', 'web')
    transcript('web1', 'Build the reports page', null, 'web')
    const web1File = path.join(home, '.claude', 'projects', slug(webDir), `${ID.web1}.jsonl`)
    const earlier = new Date(Date.now() - 300000)
    fs.utimesSync(web1File, earlier, earlier)
    transcript('web2', 'Fix the footer links', 'Footer links fixed.', 'web')
    transcript('web3', 'Tidy the header', 'Header tidied.', 'web')
    // an editor with three sessions open: one process each. The one busy for five minutes is older than the other
    // two, so once it stops it is not among its app's two newest, and only staying on screen keeps its card.
    const editor = spawn('bash', ['-c', 'exec -a "Code Helper (Plugin)" bash -c "(exec -a claude sleep 900) & (exec -a claude sleep 900) & (exec -a claude sleep 900) & wait"'], { cwd: webDir, detached: true, stdio: 'ignore' })
    kids.push(editor)
    const web1Card = page.locator('.cardwrap', { hasText: 'Build the reports page' })
    const cardText = async () => ((await web1Card.count()) === 1 ? web1Card.innerText() : 'no card')
    const inEditor = await until(async () => { const t = await cardText(); return /editor/.test(t) && /working/.test(t) }, 30000)
    check('live: a session working in an editor shows as such', Boolean(inEditor), await cardText())
    try { process.kill(-editor.pid, 'SIGKILL') } catch { /* gone */ }
    const ended = await until(async () => /ended mid-task, not running/.test(await cardText()), 30000)
    check('live: when the editor is closed, its session keeps its card, marked as not running', Boolean(ended), await cardText())
    await web1Card.locator('.card').click()
    await until(async () => !(await page.locator('#send').isDisabled()), 10000)
    await send('Keep building the reports page')
    const carried = await until(() => logged().find(r => r.event === 'message' && r.id === ID.web1), 10000)
    check('live: and a message from here carries it on', Boolean(carried) && carried.isResume === true && carried.cwd === webDir, JSON.stringify(carried ?? null))

    // a session opened a moment ago with nothing said in it: nothing is saved yet, and it says so
    const freshDir = path.join(home, 'work', 'brandnew')
    fs.mkdirSync(freshDir, { recursive: true })
    const hasScript = process.platform === 'linux' && spawnSync('script', ['--version']).status === 0
    let freshPid = 0
    if (hasScript) {
      // in a terminal of its own that is not tmux, so typing into it from here fails first
      kids.push(spawn('script', ['-qfc', 'exec -a claude sleep 901', '/dev/null'], { cwd: freshDir, detached: true, stdio: 'ignore', env: { ...process.env, SHELL: '/bin/bash' } }))
      freshPid = Number(await until(() => spawnSync('pgrep', ['-f', '^claude 901$'], { encoding: 'utf8' }).stdout.trim().split('\n')[0] || null, 5000))
    } else freshPid = idle(freshDir)
    register('fresh', freshPid, 'cli', 'brandnew')
    const freshCard = page.locator('.cardwrap', { hasText: 'brandnew' })
    await until(async () => (await freshCard.count()) === 1, 30000)
    await freshCard.locator('.card').dblclick()
    const nothing = await until(async () => (await text('#thread')).includes('Nothing is saved for this session yet'), 10000)
    check('live: a session with nothing said in it yet says so, not "Reading the session" for ever', Boolean(nothing), (await text('#thread')).slice(0, 200))
    await page.keyboard.press('Escape')
    await sleep(700)
    await freshCard.locator('.card').click()
    await send('Hello there')
    const freshWhy = await until(async () => { const note = await text('#bar-note'); return /could not take the message/.test(note) ? note : null }, 30000)
    check(`live: writing to it from here says nothing is saved yet${hasScript ? ', after why typing failed' : ''}`, Boolean(freshWhy) && freshWhy.includes('nothing saved for this session yet') && !freshWhy.includes('no longer on this computer') && (!hasScript || freshWhy.includes('could not be typed into its terminal (its window was not found') || freshWhy.includes('could not be typed into its terminal (its terminal is not one')), freshWhy)

    // the report
    await page.click('[data-tool="doctor"]')
    await page.click('#report-go')
    const report = await until(async () => { const t = await page.locator('#report-text').innerText(); return t.includes('What went wrong') ? t : null }, 30000)
    check('live: the report carries versions, sessions and the failed send', Boolean(report) && report.includes(`App: ${version}`) && report.includes('stand-in for tests') && /send.*could not find this conversation/.test(report) && report.includes('cannot be reached') && report.includes('Sessions kept from earlier looks'), (report ?? '').slice(-400))
    check('live: the report holds no message text', Boolean(report) && !report.includes('Please check this picture') && !report.includes('carry on'))
    check('live: no page errors', errors.length === 0, errors.join(' // '))
    await browser.close()
  } finally {
    stop()
  }
}

try {
  await sample()
  if (!isWin) await live()
  else console.log('SKIP  the live checks: on Windows only the page itself is checked')
} catch (error) {
  check('the checks ran to the end', false, error?.stack ?? error)
}
console.log(fails === 0 ? '\nALL PASSED' : `\n${fails} FAILED`)
process.exit(fails === 0 ? 0 : 1)
