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
  // the original paper look (the Paper theme with its own Light colours) is put back once for everyone: flat, no sky,
  // no live blur, and its own grid with sparks moving along it
  const look = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme, flat: document.documentElement.dataset.look,
    sky: getComputedStyle(document.getElementById('sky')).display, motes: getComputedStyle(document.getElementById('motes')).display,
    blur: getComputedStyle(document.querySelector('.bar-row')).backdropFilter, font: getComputedStyle(document.body).fontFamily,
    kept: [localStorage.getItem('fleet-style'), localStorage.getItem('fleet-theme'), localStorage.getItem('fleet-look-intro')].join(' '),
  }))
  check('sample: the original Paper look is on by default (Paper with Light)', look.theme === 'paper' && look.flat === 'flat' && /Mono/.test(look.font) && look.kept === 'flat light 2', JSON.stringify(look))
  check('sample: Paper draws no sky and no live blur, and its grid moves', look.sky === 'none' && look.motes !== 'none' && (look.blur === 'none' || look.blur === ''), JSON.stringify(look))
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
  const helpShape = await page.evaluate(() => ({ tiles: document.querySelectorAll('#f-help .help-tile').length, folded: [...document.querySelectorAll('#f-help details')].every(d => !d.open), words: document.getElementById('f-help').innerText.split(/\s+/).filter(Boolean).length }))
  check('sample: How it works is short, with the long parts folded away', helpShape.tiles === 12 && helpShape.folded && helpShape.words < 260, JSON.stringify(helpShape))
  await page.keyboard.press('Escape')

  // plan usage: a meter in the top bar, and the rows of /usage under it
  const meter = (await text('#usage-btn')).replace(/\s+/g, ' ')
  check('sample: the top bar shows how much of the session and the week is used', /Session ?62%/.test(meter) && /Week ?31%/.test(meter), meter)
  await page.locator('#usage-btn').click()
  const panel = (await text('#usage-pop')).replace(/\s+/g, ' ')
  check('sample: the usage panel lists each limit, what is left and when it resets', /Current session 62% used/.test(panel) && /38% left · resets .+, in 1h 1\dm/.test(panel) && /Current week \(all models\) 31% used 69% left · resets .+, in 3d [45]h/.test(panel) && /Current week \(Sonnet only\) 12% used/.test(panel) && /Max plan/.test(panel) && (await page.locator('#usage-pop .u-row:not(.u-spend)').count()) === 3, panel)
  // the panel rises into place: measure it once that has finished, however slow the machine
  await until(async () => ((await page.evaluate(() => document.getElementById('usage-pop').getAnimations().every(a => a.playState === 'finished'))) ? 'still' : null), 15000)
  const hang = await page.evaluate(() => { const b = document.getElementById('usage-btn').getBoundingClientRect(); const p = document.getElementById('usage-pop').getBoundingClientRect(); return { gap: Math.round(p.top - b.bottom), right: Math.round(p.right - b.right), inside: p.right <= innerWidth && p.left >= 0 } })
  check('sample: the panel hangs under the meter, inside the window', hang.gap >= 4 && hang.gap <= 12 && hang.right === 0 && hang.inside, JSON.stringify(hang))
  await page.keyboard.press('Escape')
  check('sample: Esc closes the usage panel', !(await page.locator('#usage-pop').isVisible()))

  // models are named with their versions wherever one is picked, the versions before them in a group of their own
  const optionsOf = sel => page.evaluate(q => [...document.querySelectorAll(`${q} option`)].map(o => `${o.parentElement.label ? `${o.parentElement.label}: ` : ''}${o.textContent}`), sel)
  await page.click('[data-tool="new"]')
  await page.locator('#new-where [data-where="fleet"]').click()
  const newModels = await optionsOf('#new-model')
  check('sample: New session names every model with its version, and earlier versions apart',
    newModels[0] === 'Opus 5.6 (your default)' && ['Current: Fable 5.2', 'Current: Sonnet 5.6', 'Current: Haiku 5.5', 'Earlier versions: Opus 5.5', 'Earlier versions: Sonnet 5.5'].every(m => newModels.includes(m)) && newModels.slice(1).every(m => /\d$/.test(m)) && !newModels.includes('Current: Opus 5.6'), JSON.stringify(newModels))
  await page.selectOption('#new-model', 'sonnet')
  const sonnetWords = { hint: await text('#new-engine-hint'), effort: (await optionsOf('#new-effort'))[0] }
  await page.selectOption('#new-model', 'claude-haiku-4-5')
  const noEffort = await page.evaluate(() => ({ words: document.getElementById('new-effort').textContent, isOff: document.getElementById('new-effort').disabled }))
  check('sample: what a model is for and its own effort are said, and one with no effort levels takes none', /^Sonnet 5\.6: most efficient/.test(sonnetWords.hint) && sonnetWords.effort === 'Medium effort (its default)' && noEffort.words === 'No effort levels' && noEffort.isOff, JSON.stringify({ sonnetWords, noEffort }))
  await page.selectOption('#new-model', 'opus').catch(() => page.selectOption('#new-model', ''))
  // VS Code opens by a link that takes only the task: no choice is offered that would be lost
  await page.locator('#new-where [data-where="editor"]').click()
  const inEditor = await page.evaluate(() => ({ off: ['new-model', 'new-effort', 'new-mode'].every(id => document.getElementById(id).disabled), says: document.getElementById('new-engine-hint').textContent }))
  check('sample: for VS Code the pickers are off, and it says where to change the model there', inEditor.off && /VS Code chooses these itself: it starts with Opus 5\.6/.test(inEditor.says), JSON.stringify(inEditor))
  // the task comes before the options, and the button is in view without scrolling
  const form = await page.evaluate(() => { const y = id => document.getElementById(id).getBoundingClientRect(); const go = y('new-go'); const at = document.elementFromPoint(go.x + go.width / 2, go.y + go.height / 2); return { taskFirst: y('new-task').top < y('new-where').top, goSeen: at === document.getElementById('new-go'), bar: getComputedStyle(document.querySelector('.bar-row')).display } })
  check('sample: in New session the task comes first, the button is always in view, and the message box makes way', form.taskFirst && form.goSeen && form.bar === 'none', JSON.stringify(form))
  await page.locator('#new-where [data-where="fleet"]').click()
  await page.selectOption('#new-model', '')
  await page.keyboard.press('Escape')
  await sleep(400)
  check('sample: the message box is back once the panel closes', await page.locator('.bar-row').isVisible())
  // a card that waits on you says so first, with Yes and No in view
  const asks = await page.evaluate(() => { const card = document.querySelector('.cardwrap.warn .card'); const q = card?.querySelector('.quick'); const b = q && !q.hidden ? q.firstElementChild.getBoundingClientRect() : null; return { first: card?.querySelector('.feed li')?.textContent.slice(0, 14) ?? '', seen: b ? document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === q.firstElementChild : 'no yes/no' } })
  check('sample: a card that waits on you says what for first, with Yes and No in view', asks.first === 'Waiting on you' && asks.seen !== false, JSON.stringify(asks))
  // a name in the list on the left has the whole row to itself until the pointer is on it
  const rowUse = await page.evaluate(() => { const li = [...document.querySelectorAll('#side-list .side-row')].find(x => x.offsetParent && !x.matches(':hover')); const t = li.querySelector('.side-text').getBoundingClientRect(); const r = li.getBoundingClientRect(); return { free: Math.round(r.right - t.right), sub: li.querySelector('.side-sub').textContent } })
  check('sample: a name in the left list uses the whole row, and the line under it names the model', rowUse.free < 16 && /(Fable|Opus|Sonnet|Haiku) \d/.test(rowUse.sub), JSON.stringify(rowUse))

  // modes: picked under the message box, next to model and effort, and remembered for the session
  await page.locator('.cardwrap', { hasText: 'storefront' }).first().locator('.card').click()
  const modeList = await page.locator('#pick-mode option').allInnerTexts()
  check('sample: the message box offers the modes, next to model and effort', JSON.stringify(modeList) === JSON.stringify(["Session's mode", 'Manual mode', 'Accept edits mode', 'Plan mode', 'Auto mode', "Don't ask mode"]) && (await page.locator('#pick-mode').isVisible()) && !modeList.some(m => /bypass/i.test(m)), JSON.stringify(modeList))
  await page.selectOption('#pick-mode', 'auto')
  const kept = await page.evaluate(() => ({ saved: Object.values(JSON.parse(localStorage.getItem('fleet-picks') ?? '{}')).some(p => p.mode === 'auto'), tip: document.getElementById('pick-mode').title, value: document.getElementById('pick-mode').value }))
  check('sample: a picked mode is kept, and says what it means', kept.saved && kept.value === 'auto' && /^Auto: Claude works without asking/.test(kept.tip), JSON.stringify(kept))
  await page.selectOption('#pick-mode', '')
  await page.locator('button[data-tool="new"]').click()
  await sleep(500)
  // a folder no longer used comes off the New session list with its ×, and Show removed puts it back
  const folderChips = () => page.locator('#new-chips .new-chip-pick').allInnerTexts()
  const chipsBefore = await folderChips()
  await page.locator('#new-chips .new-chip-x').first().click()
  const chipsAfter = await folderChips()
  const hiddenCount = await page.evaluate(() => JSON.parse(localStorage.getItem('fleet-new-hidden') ?? '[]').length)
  await page.locator('#new-chips .new-chips-back').click()
  const chipsBack = await folderChips()
  check('sample: a folder can be taken off the New session list, and put back', chipsBefore.length > 1 && chipsAfter.length === chipsBefore.length - 1 && !chipsAfter.includes(chipsBefore[0]) && hiddenCount === 1 && chipsBack.length === chipsBefore.length, JSON.stringify({ chipsBefore, chipsAfter, hiddenCount, chipsBack }))
  const newModes = await page.locator('#new-mode option').allInnerTexts()
  check('sample: New session offers the same modes', newModes[0] === 'Your default mode' && newModes.length === 6 && newModes.includes('Plan mode'), JSON.stringify(newModes))
  await page.keyboard.press('Escape')
  await sleep(400)

  // how big each conversation is, and what the next message costs because of it
  const ctxOn = async name => page.locator('.cardwrap', { hasText: name }).first().locator('.card-ctx').evaluate(e => ({ text: e.textContent, cold: e.classList.contains('cold'), tip: e.title }))
  const warm = await ctxOn('Fix rounding in checkout totals')
  const coldCard = await ctxOn('Speed up the home feed')
  check('sample: a card says how big its conversation is', warm.text === '182k context' && !warm.cold && /about 182k tokens/.test(warm.tip), JSON.stringify(warm))
  check('sample: a card whose cache expired says so', coldCard.text === '241k · cache expired' && coldCard.cold && /expired 1h \dm ago \(it lasts an hour after the last request\), so your next message sends all 241k again/.test(coldCard.tip), JSON.stringify(coldCard))
  // a card's state line is one line, its size at the end; a narrow card keeps the number and lets the words go
  const lines = await page.evaluate(() => [...document.querySelectorAll('.card')].map(c => ({ state: Math.round(c.querySelector('.card-state').getBoundingClientRect().height), place: Math.round(c.querySelector('.card-branch').getBoundingClientRect().height), ctx: c.querySelector('.card-ctx')?.innerText ?? '', width: c.clientWidth })))
  check('sample: each card says its state and its place on one line each', lines.every(l => l.state <= 26 && l.place <= 26), JSON.stringify(lines))
  check('sample: a narrow card shows only the size, the words go to its tooltip', lines.every(l => l.width > 300 || /^\d+k$/.test(l.ctx)), JSON.stringify(lines.map(l => [l.width, l.ctx])))
  await page.locator('.cardwrap', { hasText: 'Speed up the home feed' }).first().locator('.card').click()
  await sleep(300)
  check('sample: under the message box, what the next message costs', (await text('#ctx-chip')) === 'Context 241k · cache expired: sends it all again', await text('#ctx-chip'))
  await page.locator('.cardwrap', { hasText: 'Fix rounding in checkout totals' }).first().locator('.card').click()
  await sleep(300)
  check('sample: and for one at work, just its size', (await text('#ctx-chip')) === 'Context 182k', await text('#ctx-chip'))
  // a big conversation offers a fresh start once it has finished; one at work does not
  const freshOn = async name => page.locator('.cardwrap', { hasText: name }).first().locator('.card-fresh').isVisible()
  check('sample: a big finished conversation offers a fresh start, one at work does not', (await freshOn('Speed up the home feed')) && !(await freshOn('Fix rounding in checkout totals')), JSON.stringify([await freshOn('Speed up the home feed'), await freshOn('Fix rounding in checkout totals')]))
  await page.locator('.cardwrap', { hasText: 'Speed up the home feed' }).first().locator('.card-fresh').click()
  await sleep(500)
  const freshView = { title: await text('#tool-h'), about: await text('#fresh-p'), cost: await text('#fresh-cost') }
  check('sample: the fresh start says what happens, what it costs, and the name it gives', freshView.title === 'Fresh start: Speed up the home feed' && /named "Speed up the home feed · part 2"/.test(freshView.about) && /one more turn on its 241k-token conversation, sent once at full price because its cache has expired/.test(freshView.cost), JSON.stringify(freshView))
  await page.locator('#fresh-go').click()
  await sleep(300)
  check('sample: and in sample data it only says what it would do', /^In the installed app, Speed up the home feed now writes its handoff note/.test(await text('#fresh-out')), await text('#fresh-out'))
  await page.locator('#tool-close').click()
  await sleep(400)

  // where usage went: weighed by kind, one reply counted once, agents counted with their session
  const by = await page.evaluate(() => {
    const row = (file, id, input, cc, read, out, h1, m5) => ({ file, ts: '2026-01-01T00:00:00.000Z', model: 'claude-fable-5-2', id, input, cc, read, out, h1, m5 })
    const got = globalThis.fleetSpendBy({ sep: '/', rows: [
      row('/h/.claude/projects/-w-a/aaa.jsonl', 'm1', 5, 180000, 0, 300, 180000, 0),
      row('/h/.claude/projects/-w-a/aaa.jsonl', 'm1', 5, 180000, 0, 900, 180000, 0),
      row('/h/.claude/projects/-w-a/aaa/subagents/agent-x.jsonl', 'm9', 2, 20000, 50000, 100, 0, 20000),
      row('/h/.claude/projects/-w-b/bbb.jsonl', 'n1', 10, 30000, 60000, 400, 30000, 0),
      row('/h/.claude/projects/-w-b/bbb.jsonl', 'n2', 0, 0, 0, 0, 0, 0),
    ] }, [{ at: 1, model: 'claude-sonnet-5-5', input: 1200, cc: 0, read: 0, out: 80, h1: 0, m5: 0 }])
    return { list: got.list.map(g => [g.key, g.requests, Math.round(g.weight), Math.round(g.agentWeight), g.bigWrites]), total: Math.round(got.total), write: Math.round(got.kinds.write) }
  })
  check('sample: usage is weighed by kind, a reply counts once, and agents count with their session', JSON.stringify(by.list) === JSON.stringify([['aaa', 2, 395007, 30502, 1], ['bbb', 1, 68010, 0, 0], ['fleet', 1, 1600, 0, 0]]) && by.total === 464617 && by.write === 445000, JSON.stringify(by))
  await page.locator('#usage-btn').click()
  const folded = await page.evaluate(() => ({ hidden: document.querySelector('#usage-pop .u-spend-body')?.hidden, peek: document.querySelector('#usage-pop .u-spend-peek')?.textContent ?? '' }))
  check('sample: Where it went is folded to one line until opened', folded.hidden === true && /\d+%$/.test(folded.peek), JSON.stringify(folded))
  await page.locator('#usage-pop .u-spend-toggle').click()
  const spent = await until(async () => { const t = (await page.locator('#usage-pop').innerText()).replace(/\s+/g, ' '); return /Where it went/i.test(t) && /Most of it, \d+%, went to re-reading conversations from the cache/.test(t) ? t : null }, 5000)
  const spendNames = await page.locator('#usage-pop .u-spend .u-title').allInnerTexts()
  check('sample: the usage panel says where it went, and why, biggest first', Boolean(spent) && JSON.stringify(spendNames) === JSON.stringify(['Fix rounding in checkout totals', 'Add PDF export for invoices', 'Backfill March orders']) && /agents 11%/.test(spent ?? ''), `${JSON.stringify(spendNames)} ${(spent ?? '').slice(0, 300)}`)
  await page.keyboard.press('Escape')
  await sleep(300)

  // a conversation: what Claude is doing shows beside the dots, and your own message is a small bubble
  await page.locator('.cardwrap', { hasText: 'storefront' }).first().locator('[aria-label^="Open the full"]').click({ force: true })
  await sleep(900)
  const live = (await text('#thread .typing')).replace(/\s+/g, ' ')
  check('sample: a working conversation says what Claude is doing and for how long', /^Running: Run the cart and tax test suites ?\d+[sm]$/.test(live.trim()), live)
  // the moving background does not stop while a conversation is open, nor while you type
  const framesAt = await page.evaluate(() => globalThis.fleetSkyFrames ?? 0)
  await page.locator('#prompt').pressSequentially('still moving', { delay: 50 })
  await sleep(1000)
  const framesLater = await page.evaluate(() => globalThis.fleetSkyFrames ?? 0)
  await page.fill('#prompt', '')
  check('sample: the moving background keeps going with a conversation open and while typing', framesLater >= framesAt + 15, `${framesAt} then ${framesLater} frames`)
  const mine = await page.evaluate(() => { const li = [...document.querySelectorAll('#thread li.you')].pop(); const b = li.querySelector('.bubble').getBoundingClientRect(); const t = document.getElementById('thread').getBoundingClientRect(); return { atRight: Math.round(t.right - b.right) < 60, label: getComputedStyle(li, '::before').content, copyShown: Number(getComputedStyle(li.querySelector('.msg-copy')).opacity), border: getComputedStyle(li.querySelector('.bubble')).borderTopWidth } })
  check('sample: your own message is a plain bubble on the right, with nothing loud around it', mine.atRight && (mine.label === 'none' || mine.label === 'normal') && mine.copyShown === 0 && mine.border === '1px', JSON.stringify(mine))
  await page.keyboard.press('Escape')
  await until(async () => ((await page.evaluate(() => document.getElementById('sheet').hidden)) ? 'gone' : null), 15000)
  await sleep(400)
  // hovering a card raises columns from the grid under it, on a small canvas of their own drawn on every frame the
  // page gets (counted against frames asked for alongside, so a slow machine is not held to 60 a second); once they
  // are still they are not drawn again, and they go when the pointer leaves the card
  await page.mouse.move(3, 3)
  await sleep(400)
  const riseCard = await page.locator('.cardwrap').nth(1).locator('.card').boundingBox()
  await page.evaluate(() => {
    globalThis.fleetRiseLog = []
    globalThis.__raf = 0
    globalThis.__rafOn = true
    globalThis.__sky0 = globalThis.fleetSkyFrames
    const tick = () => { globalThis.__raf += 1; if (globalThis.__rafOn) requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  const rise0 = await page.evaluate(() => globalThis.fleetRiseFrames ?? 0)
  await page.mouse.move(riseCard.x + riseCard.width * .3, riseCard.y + 60)
  await sleep(900)
  const rising = await page.evaluate(() => {
    globalThis.__rafOn = false
    const log = globalThis.fleetRiseLog ?? []
    return { frames: globalThis.fleetRiseFrames ?? 0, raf: globalThis.__raf, sky: globalThis.fleetSkyFrames - globalThis.__sky0, shown: [...document.querySelectorAll('canvas.rise')].filter(c => !c.hidden).length, gaps: log.slice(1, 16).map((t, i) => Math.round(t - log[i])) }
  })
  check('sample: hovering a card raises columns under it, drawn on every frame', rising.shown === 1 && rising.frames - rise0 >= Math.max(4, rising.raf * .7), JSON.stringify({ ...rising, frames: rising.frames - rise0 }))
  await sleep(5500)
  const restA = await page.evaluate(() => globalThis.fleetRiseFrames)
  await sleep(1000)
  const restB = await page.evaluate(() => globalThis.fleetRiseFrames)
  check('sample: columns that are still are not drawn again', restB - restA <= 3, `${restB - restA} frames in a second`)
  await page.mouse.move(3, 3)
  const sunk = await until(async () => ((await page.evaluate(() => [...document.querySelectorAll('canvas.rise')].every(c => c.hidden))) ? 'gone' : null), 4000)
  check('sample: the columns go when the pointer leaves the card', Boolean(sunk))
  // left alone (here after a second and a half instead of 90), nothing moves and the background gives back its canvas;
  // touching the mouse brings it all back
  await page.evaluate(() => localStorage.setItem('fleet-rest-ms', '1500'))
  const restingNow = await until(async () => page.evaluate(() => (document.documentElement.classList.contains('resting') ? { w: document.getElementById('motes').width, frames: globalThis.fleetSkyFrames } : null)), 9000)
  await sleep(1200)
  const framesStill = await page.evaluate(() => globalThis.fleetSkyFrames)
  await page.evaluate(() => localStorage.removeItem('fleet-rest-ms'))
  await page.mouse.move(300, 120)
  await page.mouse.move(320, 130)
  await sleep(1000)
  const awakeAgain = await page.evaluate(() => ({ isOn: document.documentElement.classList.contains('resting'), w: document.getElementById('motes').width, frames: globalThis.fleetSkyFrames }))
  check('sample: left alone, nothing moves and the background gives back its memory', Boolean(restingNow) && restingNow.w === 0 && framesStill === restingNow.frames, JSON.stringify({ restingNow, framesStill }))
  check('sample: touching the mouse brings it all back', !awakeAgain.isOn && awakeAgain.w > 0 && awakeAgain.frames > framesStill, JSON.stringify({ awakeAgain, framesStill }))

  // what a session has running: a command named by what Claude called it, and an agent in the background
  await page.locator('.cardwrap', { hasText: 'storefront' }).first().locator('[aria-label^="Open the full"]').click({ force: true })
  const strip = await until(async () => { const t = await text('#m-bg'); return /Run the cart and tax test suites/.test(t) && /Review every place totals are rounded/.test(t) ? t : null }, 6000)
  check('sample: the running strip names each thing and how long', Boolean(strip) && /in the background · [3-6]m/.test(strip) && /32s/.test(strip) && strip.includes('npm run test -- cart tax --watch=false 2>&1 | tail -20') && (await page.locator('#m-bg .run-item').count()) === 2, strip ?? await text('#m-bg'))
  const fit = await page.evaluate(() => { const box = document.getElementById('m-bg').getBoundingClientRect(); const meta = document.querySelector('.sheet-meta').getBoundingClientRect(); return { left: Math.round(box.left - meta.left), right: Math.round(box.right - meta.right), height: Math.round(box.height) } })
  check('sample: the strip lines up with the details above it and stays small', fit.left === 0 && fit.right === 0 && fit.height < 130, JSON.stringify(fit))
  await page.keyboard.press('Escape')
  // the view folds back into its card: wait until it has really gone, however slow the machine
  await until(async () => ((await page.evaluate(() => document.getElementById('sheet').hidden)) ? 'gone' : null), 15000)
  await sleep(400)
  const line = await page.evaluate(() => { const bg = document.querySelector('.cardwrap .card-bg:not([hidden])'); const time = bg.querySelector('.card-bg-time').getBoundingClientRect(); const card = bg.closest('.card').getBoundingClientRect(); return { text: bg.querySelector('.card-bg-text').textContent, time: bg.querySelector('.card-bg-time').textContent, isInside: time.right <= card.right && time.width > 0 } })
  // the step in hand comes first (its command), before the agent left working in the background
  check('sample: a card names what runs first and keeps the time in view', line.text === 'Run the cart and tax test suites' && /^\d+s · \+1$/.test(line.time) && line.isInside, JSON.stringify(line))

  // cards go by state: what needs you, then what is working, then what is done; the list beside them the same
  const statesNow = () => page.evaluate(() => [...document.querySelectorAll('.cardwrap')].sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(w => w.className.match(/\b(warn|work|done)\b/)?.[0]))
  const sideNow = () => page.evaluate(() => [...document.querySelectorAll('#side-list .side-row')].filter(li => li.offsetParent).sort((x, y) => x.getBoundingClientRect().top - y.getBoundingClientRect().top).map(li => li.querySelector('.side-name').textContent))
  check('sample: cards are ordered by state: needs you, working, done', JSON.stringify(await statesNow()) === JSON.stringify(['warn', 'work', 'work', 'done', 'done']), JSON.stringify(await statesNow()))
  const cardNames = await page.evaluate(() => [...document.querySelectorAll('.cardwrap')].sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(w => w.querySelector('.card-proj').textContent))
  check('sample: the list on the left is in the same order', JSON.stringify(await sideNow()) === JSON.stringify(cardNames), `${JSON.stringify(await sideNow())} against ${JSON.stringify(cardNames)}`)
  // the filter above the cards
  const chips = await page.locator('#filters .filter-chip').allInnerTexts()
  check('sample: above the cards, each state has a count', JSON.stringify(chips.map(c => c.replace(/\s+/g, ' ').trim())) === JSON.stringify(['All 5', 'Needs you 1', 'Working 2', 'Done 2']), JSON.stringify(chips))
  await page.locator('.filter-chip[data-filter="working"]').click()
  await sleep(700)
  check('sample: Working shows only what is working, and the counts stay whole', JSON.stringify(await statesNow()) === JSON.stringify(['work', 'work']) && (await page.locator('.filter-chip[data-filter="ready"] .filter-count').innerText()) === '2' && (await page.locator('.filter-chip[data-filter="working"]').getAttribute('aria-pressed')) === 'true' && (await sideNow()).length === 5, JSON.stringify(await statesNow()))
  check('sample: and the message box points at one of them', (await page.evaluate(() => document.querySelector('.cardwrap.col-on')?.className.includes('work'))) === true, await text('#to-name').catch(() => ''))
  await page.locator('.filter-chip[data-filter="ready"]').click()
  await sleep(700)
  check('sample: Done shows only what is done', JSON.stringify(await statesNow()) === JSON.stringify(['done', 'done']), JSON.stringify(await statesNow()))
  await page.locator('.filter-chip[data-filter="ready"]').click()
  await sleep(700)
  check('sample: a second click shows everything again', (await statesNow()).length === 5 && (await page.locator('.filter-chip[data-filter=""]').getAttribute('aria-pressed')) === 'true', JSON.stringify(await statesNow()))
  // with a conversation open, a session picked in the list on the left opens in its place, and so does an app picked
  const openName = () => page.evaluate(() => (document.getElementById('sheet').hidden ? '' : document.getElementById('sheet-proj').textContent))
  const openApp = () => page.evaluate(() => document.querySelector('#sheet-title .proj-tag, #sheet-title [class*="proj"]')?.textContent ?? document.getElementById('sheet-title').textContent)
  await page.locator('.cardwrap').first().locator('[aria-label^="Open the full"]').first().click()
  const firstOpen = await until(async () => (await openName()) || null, 6000)
  const rowNames = await page.evaluate(() => [...document.querySelectorAll('#side-list .side-row')].filter(li => li.offsetParent).map(li => li.querySelector('.side-name').textContent))
  const pickName = rowNames.find(n => n !== firstOpen) ?? ''
  await page.locator('#side-list .side-row', { hasText: pickName }).first().locator('.side-item').click()
  const switched = await until(async () => ((await openName()) === pickName ? 'ok' : null), 6000)
  const nowApp = await openApp()
  const pills = await page.evaluate(() => [...document.querySelectorAll('#scope .scope-pill')].map(b => b.textContent.trim()).filter(t => t !== 'Multi-app'))
  const otherApp = pills.find(a => !nowApp.includes(a)) ?? ''
  await page.locator('#scope .scope-pill', { hasText: otherApp }).first().click()
  const toApp = await until(async () => ((await openName()) !== '' && (await openApp()).includes(otherApp) ? 'ok' : null), 6000)
  check('sample: with a conversation open, a session or an app picked in the list on the left opens in its place', Boolean(firstOpen) && Boolean(switched) && Boolean(otherApp) && Boolean(toApp),
    JSON.stringify({ firstOpen, pickName, now: await openName(), nowApp, otherApp, app: await openApp() }))
  await page.keyboard.press('Escape')
  await until(async () => ((await openName()) === '' ? 'ok' : null), 4000)
  await page.locator('#scope .scope-pill', { hasText: 'Multi-app' }).first().click()
  await sleep(600)
  // a row that is only Claude thinking, or words with no ending written, is still mid-turn when the record writes endings
  const read = await page.evaluate(() => {
    const row = (type, content, stop) => JSON.stringify({ parentUuid: 'x', isSidechain: false, type, timestamp: new Date().toISOString(), uuid: String(Math.random()), message: type === 'user' ? { role: 'user', content } : { role: 'assistant', model: 'm', content, ...(stop === undefined ? {} : { stop_reason: stop }) } })
    const done = [row('user', 'first'), row('assistant', [{ type: 'text', text: 'Finished.' }], 'end_turn')]
    const state = rows => globalThis.fleetParse(rows.join('\n') + '\n').state
    return {
      thinking: state([...done, row('user', 'second'), row('assistant', [{ type: 'thinking', thinking: 'hm' }], null)]),
      wordsMidTurn: state([...done, row('user', 'second'), row('assistant', [{ type: 'text', text: 'Let me write that file.' }], null)]),
      ended: state([...done, row('user', 'second'), row('assistant', [{ type: 'text', text: 'All done.' }], 'end_turn')]),
      oldClaudeCode: state([row('user', 'first'), row('assistant', [{ type: 'text', text: 'Some words.' }])]),
    }
  })
  check('sample: a long step is not read as done', read.thinking === 'busy' && read.wordsMidTurn === 'busy' && read.ended === 'idle' && read.oldClaudeCode === 'unsure', JSON.stringify(read))

  // moving cards inside a state: drag the first working card past the second, and it stays there
  const namesNow = () => page.evaluate(() => [...document.querySelectorAll('.cardwrap')].sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(w => w.querySelector('.card-proj').textContent))
  const start = await namesNow()
  // the card in place i as it shows, left to right (cards are placed by state, not in the order they were made)
  const boxOf = async i => page.evaluate(n => { const card = [...document.querySelectorAll('.cardwrap')].sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left)[n].querySelector('.card'); const b = card.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } }, i)
  const clickAt = async i => { const b = await boxOf(i); await page.mouse.click(b.x + b.width / 2, b.y + 60) }
  const first = await boxOf(1)
  const third = await boxOf(2)
  const selectedBefore = await page.evaluate(() => document.querySelector('.cardwrap.col-on .card-proj').textContent)
  await page.mouse.move(first.x + first.width / 2, first.y + 60)
  const under = await page.evaluate(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit ? `${hit.tagName.toLowerCase()}.${hit.className}` : 'nothing' }, [first.x + first.width / 2, first.y + 60])
  await page.mouse.down()
  for (let step = 1; step <= 24; step += 1) { await page.mouse.move(first.x + first.width / 2 + ((third.x - first.x) * step) / 24, first.y + 60 + step / 2); await sleep(16) }
  const mid = await page.evaluate(() => ({ lifted: document.querySelectorAll('.cardwrap[data-drag="me"]').length, shifted: [...document.querySelectorAll('.cardwrap')].filter(w => !w.dataset.drag && w.style.transform).length, cols: [...document.querySelectorAll('.cardwrap')].map(w => w.style.gridColumn).join() }))
  check('sample: a dragged card lifts and the other slides aside', mid.lifted === 1 && mid.shifted === 1, `${JSON.stringify(mid)} pressed on ${under}`)
  await page.mouse.up()
  await sleep(500)
  const moved = await namesNow()
  check('sample: dropping it puts it there', moved[0] === start[0] && moved[2] === start[1] && moved[1] === start[2], moved.join(' | '))
  check('sample: nothing is left shifted after the drop', await page.evaluate(() => [...document.querySelectorAll('.cardwrap')].every(w => !w.style.transform && !w.dataset.drag) && !document.querySelector('.fleet.dragging, .fleet.settling')))
  check('sample: the drag did not count as a click', (await page.evaluate(() => document.querySelector('.cardwrap.col-on .card-proj').textContent)) === selectedBefore)
  check('sample: the order is remembered', (await page.evaluate(() => JSON.parse(localStorage.getItem('fleet-card-order') ?? '[]').length)) === moved.length)
  await page.reload()
  await page.waitForSelector('.cardwrap')
  await sleep(1200)
  check('sample: and it is the same after reopening', (await namesNow()).join() === moved.join(), (await namesNow()).join(' | '))
  // Esc puts a dragged card back
  const again = await boxOf(1)
  await page.mouse.move(again.x + again.width / 2, again.y + 60)
  await page.mouse.down()
  for (let step = 1; step <= 12; step += 1) { await page.mouse.move(again.x + again.width / 2 + step * 30, again.y + 60); await sleep(16) }
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await sleep(500)
  check('sample: Esc puts a dragged card back', (await namesNow()).join() === moved.join())
  // a card dragged out of its state goes back to it: the states stay in order
  const lone = await boxOf(0)
  const far = await boxOf(3)
  await page.mouse.move(lone.x + lone.width / 2, lone.y + 60)
  await page.mouse.down()
  for (let step = 1; step <= 24; step += 1) { await page.mouse.move(lone.x + lone.width / 2 + ((far.x - lone.x) * step) / 24, lone.y + 60 + step / 2); await sleep(16) }
  await page.mouse.up()
  await sleep(700)
  check('sample: a card dragged into another state goes back to its own', (await namesNow()).join() === moved.join() && JSON.stringify(await statesNow()) === JSON.stringify(['warn', 'work', 'work', 'done', 'done']), (await namesNow()).join(' | '))
  // and by keyboard
  await clickAt(1)
  await page.keyboard.press(`${mod}+Shift+ArrowRight`)
  await sleep(900)
  const nudged = await namesNow()
  check('sample: the keyboard moves the selected card one place', nudged[2] === moved[1] && nudged[1] === moved[2], nudged.join(' | '))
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
  // with Paper, Light and Dark are its own paper and ink
  const looks = { light: 'rgb(244, 235, 224)', dark: 'rgb(11, 12, 17)', ember: 'rgb(38, 36, 34)', amber: 'rgb(239, 232, 214)', pine: 'rgb(12, 43, 34)', mono: 'rgb(242, 242, 242)', tide: 'rgb(22, 35, 35)' }
  const got = {}
  for (const name of Object.keys(looks)) {
    await page.click(`[data-theme-pick="${name}"]`)
    await sleep(900)
    got[name] = await page.evaluate(() => { const probe = document.createElement('i'); probe.style.background = 'var(--bg)'; document.body.append(probe); const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c })
    if (process.env.FLEET_TEST_SHOTS) { await page.keyboard.press('Escape'); await sleep(700); await page.screenshot({ path: `${process.env.FLEET_TEST_SHOTS}/theme-${name}.png` }); await page.click('[data-tool="slack"]'); await page.evaluate(() => { document.getElementById('slack-set').disabled = false }) }
  }
  check('sample: each palette theme applies its own colours', Object.keys(looks).every(name => got[name] === looks[name]), JSON.stringify(got))
  // the other colours work with both themes: Paper with Night Watch's, which brings its own scene
  await page.click('[data-theme-pick="midnight"]')
  await sleep(400)
  const paperNight = await page.evaluate(() => ({ look: document.documentElement.dataset.look, bg: getComputedStyle(document.body).backgroundColor, font: getComputedStyle(document.body).fontFamily, sky: getComputedStyle(document.getElementById('sky')).display }))
  check("sample: the Paper theme takes Night Watch's colours and its scene", paperNight.look === 'flat' && paperNight.bg === 'rgb(8, 8, 10)' && /Mono/.test(paperNight.font) && paperNight.sky !== 'none', JSON.stringify(paperNight))
  await page.click('[data-style-pick="glass"]')
  await page.click('[data-theme-pick="light"]')
  await sleep(400)
  const glassSand = await page.evaluate(() => ({ look: document.documentElement.dataset.look, theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, font: getComputedStyle(document.body).fontFamily, sky: getComputedStyle(document.getElementById('sky')).display, picked: [...document.querySelectorAll('#style-pick .on, #theme .on')].map(b => b.textContent) }))
  check('sample: with the Original theme, Light is its own light glass and sky', glassSand.look === '' && glassSand.theme === 'light' && glassSand.bg === 'rgb(231, 234, 239)' && !/Mono/.test(glassSand.font) && glassSand.sky !== 'none' && JSON.stringify(glassSand.picked) === '["Original","Light"]', JSON.stringify(glassSand))
  // the moving background can be turned off and on, and Paper's can be code instead of sparks
  await page.click('[data-style-pick="flat"]')
  await page.click('[data-theme-pick="light"]')
  const layers = () => page.evaluate(() => [document.getElementById('sky').hidden ? 'no sky' : 'sky', document.getElementById('motes').hidden ? 'still' : 'moving', localStorage.getItem('fleet-motion') ?? 'unset', localStorage.getItem('fleet-bg') ?? 'unset'].join(' '))
  await page.click('[data-motion-pick="off"]')
  const turnedOff = await layers()
  await page.click('[data-motion-pick="on"]')
  await page.click('[data-bg-pick="code"]')
  const asCode = await layers()
  await page.click('[data-bg-pick="charge"]')
  check('sample: the moving background turns off and on, and can be code', turnedOff === 'no sky still off unset' && asCode === 'no sky moving on code', JSON.stringify([turnedOff, asCode, await layers()]))
  await page.click('[data-theme-pick=""]')
  const drew = await page.evaluate(() => [...(globalThis.fleetRenders ?? [])].sort((a, b) => a - b))
  check('sample: drawing the page is quick', drew.length > 5 && drew[Math.floor(drew.length / 2)] < 100, `${drew.length} drawings, usually ${drew[Math.floor(drew.length / 2)]} ms, at most ${drew[drew.length - 1]} ms`)
  check('sample: System follows the computer with the new look', await page.evaluate(() => document.documentElement.dataset.theme === 'paper' && document.documentElement.dataset.look === 'flat'))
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
const ID = { bare: 'babababa-8888-4888-8888-88888888888a', lines: 'b9b9b9b9-8888-4888-8888-888888888889', mover: 'b8b8b8b8-8888-4888-8888-888888888888', lost: 'b7b7b7b7-8888-4888-8888-888888888887', slow: 'b5b5b5b5-8888-4888-8888-888888888885', cut: 'b6b6b6b6-8888-4888-8888-888888888886', handA: 'd8d8d8d8-aaaa-4aaa-8aaa-aaaaaaaaaaa8', spendA: 'd6d6d6d6-aaaa-4aaa-8aaa-aaaaaaaaaaa6', spendB: 'd7d7d7d7-aaaa-4aaa-8aaa-aaaaaaaaaaa7', busy: 'd5d5d5d5-aaaa-4aaa-8aaa-aaaaaaaaaaa5', other: 'd4d4d4d4-aaaa-4aaa-8aaa-aaaaaaaaaaa4', pics: 'd3d3d3d3-aaaa-4aaa-8aaa-aaaaaaaaaaa3', nudge: 'd1d1d1d1-aaaa-4aaa-8aaa-aaaaaaaaaaa1', named: 'd2d2d2d2-aaaa-4aaa-8aaa-aaaaaaaaaaa2', many1: 'c1c1c1c1-9999-4999-8999-999999999991', many2: 'c2c2c2c2-9999-4999-8999-999999999992', many3: 'c3c3c3c3-9999-4999-8999-999999999993', job: 'b1b1b1b1-8888-4888-8888-888888888881', gate: 'b4b4b4b4-8888-4888-8888-888888888884', bgs: 'b2b2b2b2-8888-4888-8888-888888888882', vsterm: 'b3b3b3b3-8888-4888-8888-888888888883', fresh: 'a0a0a0a0-7777-4777-8777-777777777777', web1: 'f1f1f1f1-6666-4666-8666-666666666661', web2: 'f2f2f2f2-6666-4666-8666-666666666662', web3: 'f3f3f3f3-6666-4666-8666-666666666663', nested: 'eeeeeeee-5555-4555-8555-555555555555', shop: 'aaaaaaaa-1111-4111-8111-111111111111', blog: 'bbbbbbbb-2222-4222-8222-222222222222', docs: 'cccccccc-3333-4333-8333-333333333333', api: 'dddddddd-4444-4444-8444-444444444444' }
const live = async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-home-')))
  const logFile = path.join(home, 'stand-in.log')
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(path.join(appDir, 'test', 'stand-in-claude.js'), path.join(bin, 'claude'))
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  fs.writeFileSync(logFile, '')
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  // where the newest version is read from, and VS Code's own command, stood in for too
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nfor a; do u=$a; done\ncase "$u" in\n  *claude-code-releases/latest) echo 2.1.358 ;;\n  *claude-code-releases/stable) echo 2.1.352 ;;\n  *) exec /usr/bin/curl "$@" ;;\nesac\n', { mode: 0o755 })
  const loginFile = path.join(home, '.claude', 'stand-in-login.json')
  fs.writeFileSync(loginFile, JSON.stringify({ email: 'sam@example.com', plan: 'max' }))
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'sam@example.com', organizationName: "sam@example.com's Organization" } }))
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
  const register = (name, pid, entrypoint, folder = name, startedAt = Date.now()) => {
    fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: ID[name], cwd: path.join(home, 'work', folder), status: 'idle', startedAt, statusUpdatedAt: Date.now(), entrypoint }))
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
  // On Linux, Electron's page now and then dies in libuv's own use of io_uring (it gives up when a file it was to watch
  // has just been closed). Macs and Windows have no io_uring, so on a build machine it is switched off to check the app
  // itself. The variable covers only a part of it; the rest is a setting of the system.
  if (process.platform === 'linux' && process.env.CI) spawnSync('sudo', ['-n', 'sysctl', '-w', 'kernel.io_uring_disabled=2'], { stdio: 'ignore', timeout: 10000 })
  const app = spawn(electron, [appDir, '--no-sandbox', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(home, 'electron-data')}`], {
    env: { ...process.env, UV_USE_IO_URING: '0', HOME: home, TMUX_TMPDIR: home, SHELL: '/bin/bash', FLEET_TEST_LOG: logFile, FLEET_UPDATE_URL: 'http://127.0.0.1:9/none', PATH: `${bin}:${process.env.PATH}` },
    stdio: 'ignore',
  })
  const stop = () => {
    try { app.kill() } catch { /* gone */ }
    for (const kid of kids) { try { process.kill(-kid.pid) } catch { /* gone */ } }
    // sessions run on their own now, and would go on for a while without the app
    try {
      const liveDir = path.join(home, '.claude', 'fleet', 'live')
      for (const name of fs.readdirSync(liveDir)) for (const file of ['pid', 'hold']) { try { process.kill(Number(fs.readFileSync(path.join(liveDir, name, file), 'utf8'))) } catch { /* gone */ } }
    } catch { /* none was started */ }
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
    // what is on screen, for a check that cannot find what it looks for
    const screenNow = () => page.evaluate(() => [
      `focus: ${document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName}`,
      `open: ${document.getElementById('sheet').hidden ? 'none' : document.getElementById('sheet-proj').textContent}`,
      `tool: ${[...document.querySelectorAll('#tools button.on')].map(b => b.textContent).join(',') || 'none'}`,
      `mid: ${document.getElementById('mid').className}`,
      `filter: ${document.querySelector('.filter-chip.on')?.dataset.filter ?? '?'}`, `scope: ${localStorage.getItem('fleet-scope')}`,
      `cards: ${[...document.querySelectorAll('.cardwrap')].map(w => `${w.querySelector('.card-proj')?.textContent} [${w.className.replace('cardwrap', '').trim()}; ${getComputedStyle(w).visibility}/${getComputedStyle(w).opacity}/${getComputedStyle(w.closest('.stage')).visibility}]`).join(' | ')}`,
      `side: ${[...document.querySelectorAll('.side-row')].map(r => r.innerText.replace(/\s+/g, ' ').slice(0, 40)).join(' | ')}`,
      `hidden: ${localStorage.getItem('fleet-hidden')}`, `note: ${document.getElementById('bar-note')?.textContent}`,
      `problems: ${(localStorage.getItem('fleet-problems') ?? '').slice(-400)}`,
    ].join('\n  '))
    const pick = async name => {
      try {
        await cardOf(name).click({ timeout: 20000 })
      } catch (error) {
        console.log(`PICK FAILED for "${name}": ${error.message.split('\n').slice(0, 8).join(' / ')}\n  ${await screenNow().catch(e => e.message)}`)
        throw error
      }
      await sleep(200)
    }
    const send = async words => { await page.fill('#prompt', words); await page.keyboard.press('Enter') }
    // Opens a card's conversation and waits until it is open. Cards move as their state changes, so a double-click
    // can land on two different cards; the card's own button does not have that problem.
    // With a name, it also makes sure that conversation is the one that opened, and tries again if a card moved
    // under the click.
    const optionsOf = sel => page.evaluate(q => [...document.querySelectorAll(`${q} option`)].map(o => `${o.parentElement.label ? `${o.parentElement.label}: ` : ''}${o.textContent}`), sel)
    const openTalk = async (card, name = '') => {
      for (let turn = 0; turn < 3; turn += 1) {
        // A plain click waits until the card has stopped moving and the button is what is under the pointer. A forced
        // click on a card still sliding into its new place by state can land on the next card's close button.
        const btn = card.locator('[aria-label^="Open the full"]').first()
        await btn.click({ timeout: 6000 }).catch(async () => { await sleep(800); await btn.click({ force: true }).catch(() => {}) })
        if (!(await until(async () => ((await page.evaluate(() => !document.getElementById('sheet').hidden)) ? 'open' : null), 4000))) continue
        if (!name || (await page.evaluate(() => document.getElementById('sheet-proj')?.textContent ?? '')).includes(name)) return
        await page.keyboard.press('Escape')
        await until(async () => ((await page.evaluate(() => document.getElementById('sheet').hidden)) ? 'gone' : null), 4000)
      }
    }
    // a session that can take a message now: the box is open and the session is not at work (a message written
    // to a working session waits for it instead)
    const ready = () => until(async () => !(await page.locator('#send').isDisabled()) && !(await page.locator('#stop').isVisible()), 30000)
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
    // wait for the whole file: it can be there a moment before all of it is written
    const saved = await until(() => { const name = fs.existsSync(attachDir) && fs.readdirSync(attachDir)[0]; return name && fs.readFileSync(path.join(attachDir, name)).equals(png) ? name : null }, 10000)
    check('live: the attachment is saved, byte for byte', Boolean(saved), fs.existsSync(attachDir) ? fs.readdirSync(attachDir).join(',') : 'no folder')
    await page.click('#prompt')
    await page.keyboard.press(`${mod}+Shift+A`)
    check('live: the shortcut picks every card', new RegExp(`and ${expected - 1} more`).test(await text('#target')), await text('#target'))
    await send('Please check this picture')
    const turns = await until(() => { const rows = logged().filter(r => r.event === 'message'); return rows.length === 4 ? rows : null }, 15000)
    check('live: each editor session got one turn', Boolean(turns) && new Set(turns.map(r => r.id)).size === 4, logged().filter(r => r.event === 'message').map(r => r.id.slice(0, 4)).join(', '))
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
    await ready()
    await send('LIMIT-HIT please')
    const limitNote = await until(async () => { const note = await text('#bar-note'); return /allowance is used up/.test(note) ? note : null }, 10000)
    check('live: a used-up model is said plainly, with when it resets', Boolean(limitNote) && limitNote.includes('Fable allowance is used up until Dec 12 at 8am (Africa/Cairo)') && !limitNote.includes('ended as success'), limitNote ?? await text('#bar-note'))
    // the names come from this Claude Code itself: here one whose opus is Opus 5.5
    const liveModels = await until(async () => { const o = await optionsOf('#pick-model'); return o.some(m => /Fable 5\.2/.test(m)) && o.some(m => /Opus 5\.5/.test(m)) && !o.some(m => /Opus 5\.6/.test(m)) ? o : null }, 20000)
    check('live: the models offered, and their versions, are the ones Claude Code says it has', Boolean(liveModels), JSON.stringify(await optionsOf('#pick-model')))
    await page.selectOption('#pick-model', 'fable')
    const warned = await until(async () => /Fable 5\.2 is used up until Dec 12 at 8am/.test(await text('#bar-note')), 5000)
    check('live: a message about to go on that model is warned about', Boolean(warned), await text('#bar-note'))
    await openTalk(page.locator('.cardwrap', { hasText: 'Write the launch post' }).first())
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

    // what came of a message is said under it
    await pick('Write the launch post')
    await ready()
    await send('NO-REPLY check')
    await until(() => logged().find(r => r.event === 'message' && r.text === 'NO-REPLY check'), 10000)
    await openTalk(page.locator('.cardwrap', { hasText: 'Write the launch post' }).first())
    const howNote = await until(async () => { const t = await text('#thread'); return /Sent from Fleet at .+ as a separate turn\. That turn finished .*without Claude writing a reply/.test(t) ? t : null }, 15000)
    check('live: a message that got no reply says so under it', Boolean(howNote), (await text('#thread')).slice(-300))
    check('live: every message carries the time it was written', (await page.locator('#thread li.you time.msg-time, #thread li.claude time.msg-time').count()) >= 2 && /\d{1,2}:\d\d/.test(await page.locator('#thread time.msg-time').first().innerText()), await page.locator('#thread time.msg-time').first().innerText().catch(() => 'none'))
    check('live: a message that was answered says how it was sent', /Sent from Fleet at .+ as a separate turn\.\s/.test(howNote ?? ''))
    await page.keyboard.press('Escape')
    await sleep(700)

    // a turn Claude Code refuses: the reason is plain, it is logged, and the message can start a new session
    await pick('Tidy the install guide')
    await ready()
    await send('FAIL-TURN and carry on')
    const why = await until(async () => { const note = await text('#bar-note'); return /could not take the message/.test(note) ? note : null }, 10000)
    check('live: a refused turn says why, once', Boolean(why) && /could not find this conversation, although its file is there/.test(why) && (why.match(/could not find/g) ?? []).length === 1, why)
    await openTalk(page.locator('.cardwrap', { hasText: 'Tidy the install guide' }).first(), 'Tidy the install guide')
    const fresh = page.locator('.fail-row button', { hasText: 'Start a new session with it' })
    const hasFresh = await until(() => fresh.isVisible(), 6000)
    check('live: the failed message offers a new session', Boolean(hasFresh), hasFresh ? '' : await page.evaluate(() => `open ${document.getElementById('sheet-proj')?.textContent}; thread: ${document.getElementById('thread').innerText.replace(/\s+/g, ' ').slice(-240)}; problems: ${localStorage.getItem('fleet-problems')?.slice(-400)}`))
    if (hasFresh) await fresh.click()
    const started = await until(() => logged().find(r => r.event === 'message' && r.isResume === false), 10000)
    check('live: the new session starts in the same folder with that message', Boolean(started) && started.cwd === path.join(home, 'work', 'docs') && started.text.includes('FAIL-TURN and carry on'), JSON.stringify(started ?? null))

    // a session whose folder is gone says so before anything is typed
    fs.renameSync(path.join(home, 'work', 'shop'), path.join(home, 'work', 'shop-moved'))
    const blocked = await until(async () => (await page.locator('.cardwrap', { hasText: 'Fix the checkout rounding' }).innerText()).includes('Cannot be written to from here'), 30000)
    if (!blocked) console.log(`FOLDER-GONE CHECK FAILED\n  ${await screenNow().catch(e => e.message)}`)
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
    const ended = await until(async () => /ended mid-task/.test(await cardText()), 30000)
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
    await openTalk(freshCard)
    const nothing = await until(async () => (await text('#thread')).includes('Nothing is saved for this session yet'), 10000)
    check('live: a session with nothing said in it yet says so, not "Reading the session" for ever', Boolean(nothing), (await text('#thread')).slice(0, 200))
    await page.keyboard.press('Escape')
    await sleep(700)
    await freshCard.locator('.card').click()
    if (hasScript) {
      await send('Hello there')
      const freshWhy = await until(async () => { const note = await text('#bar-note'); return /could not take the message/.test(note) ? note : null }, 30000)
      check('live: writing to it from here says nothing is saved yet, after why typing failed', Boolean(freshWhy) && freshWhy.includes('nothing saved for this session yet') && !freshWhy.includes('no longer on this computer') && freshWhy.includes('could not be typed into its terminal (its terminal is not one'), freshWhy)
    } else {
      const blocked = await until(async () => (await page.locator('#send').isDisabled()) && /Nothing has been said in brandnew yet/.test(await text('#bar-note')), 15000)
      check('live: with nothing said in it and no terminal, it cannot be written to from here, and the bar says why', Boolean(blocked), await text('#bar-note'))
    }

    // work running in the background: on its card and in its conversation view, until it ends
    const jobDir = path.join(home, 'work', 'jobs-app')
    fs.mkdirSync(jobDir, { recursive: true })
    const jobFile = path.join(home, '.claude', 'projects', slug(jobDir), `${ID.job}.jsonl`)
    fs.mkdirSync(path.dirname(jobFile), { recursive: true })
    const jobStart = new Date(Date.now() - 120000).toISOString()
    fs.writeFileSync(jobFile, [
      { parentUuid: null, type: 'user', message: { role: 'user', content: 'Run the full test suite and report' }, uuid: 'j-u1' },
      { parentUuid: 'j-u1', type: 'assistant', message: { role: 'assistant', model: 'stand-in', content: [{ type: 'tool_use', id: 'toolu_bg1', name: 'Bash', input: { command: 'npm run test:all', description: 'Full app test suite', run_in_background: true } }] }, uuid: 'j-a1' },
      { parentUuid: 'j-a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bg1', content: 'Command running in background with ID: bash_7' }] }, uuid: 'j-u2' },
      { parentUuid: 'j-u2', type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The suite is running. I will report when it finishes.' }] }, uuid: 'j-a2' },
    ].map(row => JSON.stringify({ parentUuid: row.parentUuid, isSidechain: false, cwd: jobDir, sessionId: ID.job, ...row, timestamp: jobStart })).join('\n') + '\n')
    // the session's process, with the suite's shell under it the way Claude Code starts one
    const snapshot = path.join(home, '.claude', 'shell-snapshots', 'snapshot-bash-1.sh')
    const jobProc = spawn('bash', ['-c', `( exec -a "bash -c source ${snapshot} && eval 'npm run test:all' < /dev/null" sleep 904 ) & exec -a sleep sleep 900`], { cwd: jobDir, detached: true, stdio: 'ignore' })
    kids.push(jobProc)
    register('job', jobProc.pid, 'cli', 'jobs-app', Date.now() - 3600000)
    const jobCard = page.locator('.cardwrap', { hasText: 'Run the full test suite' })
    const jobText = async () => ((await jobCard.count()) === 1 ? jobCard.innerText() : 'no card')
    const jobLine = jobCard.locator('.card-bg')
    const bgLine = await until(async () => (await jobLine.isVisible()) && /In the background: Full app test suite · \d/.test(await jobLine.getAttribute('title')) && (await jobLine.innerText()).includes('Full app test suite'), 30000)
    check('live: work running in the background shows on its card', Boolean(bgLine), await jobText())
    await openTalk(jobCard)
    const bgSheet = await until(async () => { const t = await text('#m-bg'); return /running[\s\S]*Full app test suite[\s\S]*in the background · \d/i.test(t) && t.includes('npm run test:all') }, 20000)
    check('live: and in its conversation view', Boolean(bgSheet), await text('#m-bg'))
    await page.keyboard.press('Escape')
    await sleep(700)
    fs.appendFileSync(jobFile, `${JSON.stringify({ parentUuid: 'j-a2', isSidechain: false, cwd: jobDir, sessionId: ID.job, type: 'user', isMeta: true, message: { role: 'user', content: '<task-notification>\n<task-id>bash_7</task-id>\n<tool-use-id>toolu_bg1</tool-use-id>\n<status>completed</status>\n<summary>Background command "Full app test suite" completed (exit code 0)</summary>\n</task-notification>' }, uuid: 'j-u3', timestamp: new Date().toISOString() })}\n`)
    spawnSync('pkill', ['-f', 'snapshot-bash-1.sh'])
    const bgGone = await until(async () => (await jobCard.count()) === 1 && !(await jobLine.isVisible()), 30000)
    check('live: and it goes away once it has ended', Boolean(bgGone), await jobText())

    // a project's gates: a long check that ran past its time limit and went on in the background (in Claude Code's
    // newer wrapper), and a hook from the project's hooks folder running now. Both show, and go when they end.
    const gateDir = path.join(home, 'work', 'gate-app')
    fs.mkdirSync(path.join(gateDir, '.claude', 'hooks'), { recursive: true })
    const gateFile = path.join(home, '.claude', 'projects', slug(gateDir), `${ID.gate}.jsonl`)
    fs.mkdirSync(path.dirname(gateFile), { recursive: true })
    const gateStart = new Date(Date.now() - 180000).toISOString()
    fs.writeFileSync(gateFile, [
      { parentUuid: null, type: 'user', message: { role: 'user', content: 'Ship the checkout once the gates pass' }, uuid: 'g-u1' },
      { parentUuid: 'g-u1', type: 'assistant', message: { role: 'assistant', model: 'stand-in', content: [{ type: 'tool_use', id: 'toolu_gate1', name: 'Bash', input: { command: 'npm run gate', description: 'Run the quality gates' } }] }, uuid: 'g-a1' },
      { parentUuid: 'g-a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_gate1', content: 'Command did not complete within its 120s timeout and was moved to the background with ID: bash_12. Output is being written to: /tmp/claude/bash_12.output' }] }, uuid: 'g-u2' },
      { parentUuid: 'g-u2', type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The gates are still running. I will check on them.' }] }, uuid: 'g-a2' },
    ].map(row => JSON.stringify({ parentUuid: row.parentUuid, isSidechain: false, cwd: gateDir, sessionId: ID.gate, ...row, timestamp: gateStart })).join('\n') + '\n')
    const wrapped = `bash -c source ${snapshot} 2>/dev/null || true && { 'eval' 'case x in *) : ;; esac' 2>/dev/null || :; } && eval 'npm run gate' && pwd -P >| /tmp/claude-ab12-cwd`
    const hookFile = path.join(gateDir, '.claude', 'hooks', 'check.sh')
    const gateProc = spawn('bash', ['-c', `( exec -a "${wrapped}" sleep 906 ) & ( exec -a "sh -c ${hookFile}" sleep 907 ) & exec -a sleep sleep 900`], { cwd: gateDir, detached: true, stdio: 'ignore' })
    kids.push(gateProc)
    register('gate', gateProc.pid, 'cli', 'gate-app', Date.now() - 3600000)
    const gateCard = page.locator('.cardwrap', { hasText: 'Ship the checkout' })
    const gateText = async () => ((await gateCard.count()) === 1 ? gateCard.innerText() : 'no card')
    const gateLine = gateCard.locator('.card-bg')
    const gateShown = await until(async () => (await gateLine.isVisible()) && /^Hook: ~\/work\/gate-app\/\.claude\/hooks\/check\.sh/.test(await gateLine.innerText()) && /\+1/.test(await gateLine.innerText()) && /Run the quality gates/.test(await gateLine.getAttribute('title')), 30000)
    check('live: a hook running now shows on its card, with the gates that went on in the background', Boolean(gateShown), `${await gateText()} | ${await gateLine.getAttribute('title').catch(() => '')}`)
    await openTalk(gateCard)
    const gateSheet = await until(async () => { const t = await text('#m-bg'); return /Hook[\s\S]*check\.sh/.test(t) && /Run the quality gates[\s\S]*in the background · \d/.test(t) && t.includes('npm run gate') ? t : null }, 20000)
    check('live: and in its conversation view, each named', Boolean(gateSheet), await text('#m-bg'))
    await page.keyboard.press('Escape')
    await sleep(700)
    // the hook ends; then Claude Code's notice that the gates ended
    spawnSync('pkill', ['-f', 'hooks/check.sh'])
    const hookGone = await until(async () => /^Run the quality gates/.test(await gateLine.innerText().catch(() => '')), 20000)
    fs.appendFileSync(gateFile, `${JSON.stringify({ parentUuid: 'g-a2', isSidechain: false, cwd: gateDir, sessionId: ID.gate, type: 'user', isMeta: true, message: { role: 'user', content: '<task-notification>\n<task-id>bash_12</task-id>\n<tool-use-id>toolu_gate1</tool-use-id>\n<status>completed</status>\n<summary>Background command "Run the quality gates" completed (exit code 0)</summary>\n</task-notification>' }, uuid: 'g-u3', timestamp: new Date().toISOString() })}\n`)
    spawnSync('pkill', ['-f', 'claude-ab12-cwd'])
    const gatesGone = await until(async () => (await gateCard.count()) === 1 && !(await gateLine.isVisible()), 30000)
    check('live: the hook goes when it ends, and the gates when Claude Code says they ended', Boolean(hookGone) && Boolean(gatesGone), await gateText())

    // A command of several lines, in a folder with a long name: a Mac lists it with \012 for each line break. It is one
    // thing running, by the name Claude gave it.
    const longDir = path.join(home, 'work', `lines-app-${'long-name-'.repeat(6)}end`)
    fs.mkdirSync(longDir, { recursive: true })
    const longCommand = `cd ${longDir}\ncat > /tmp/lines.py <<E\nnpm run check:all`
    const linesFile = path.join(home, '.claude', 'projects', slug(longDir), `${ID.lines}.jsonl`)
    fs.mkdirSync(path.dirname(linesFile), { recursive: true })
    const linesProc = spawn('bash', ['-c', `( exec -a "bash -c source ${snapshot} && eval '${longCommand}' && pwd -P >| /tmp/claude-lines-cwd" sleep 908 ) & exec -a sleep sleep 900`], { cwd: longDir, detached: true, stdio: 'ignore' })
    kids.push(linesProc)
    fs.writeFileSync(linesFile, [
      { parentUuid: null, type: 'user', message: { role: 'user', content: 'Check the marks' }, uuid: 'l-u1' },
      { parentUuid: 'l-u1', type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_lines', name: 'Bash', input: { command: longCommand, description: 'Plant bugs and see which tests catch them' } }] }, uuid: 'l-a1' },
    ].map(row => JSON.stringify({ parentUuid: row.parentUuid, isSidechain: false, cwd: longDir, sessionId: ID.lines, ...row, timestamp: new Date().toISOString() })).join('\n') + '\n')
    fs.writeFileSync(path.join(home, '.claude', 'sessions', `${linesProc.pid}.json`), JSON.stringify({ pid: linesProc.pid, sessionId: ID.lines, cwd: longDir, status: 'busy', startedAt: Date.now() - 3600000, statusUpdatedAt: Date.now(), entrypoint: 'cli' }))
    await openTalk(page.locator('.cardwrap', { hasText: 'Check the marks' }))
    const linesShown = await until(async () => { const t = await text('#m-bg'); return t.includes('Plant bugs and see which tests catch them') ? t : null }, 25000)
    await sleep(6000)
    check('live: a command of several lines is one thing running, by its name', Boolean(linesShown) && (await page.locator('#m-bg .run-item').count()) === 1 && !(await text('#m-bg')).includes('012'), await text('#m-bg'))
    await page.keyboard.press('Escape')
    spawnSync('pkill', ['-f', 'claude-lines-cwd'])
    try { process.kill(-linesProc.pid) } catch { /* gone */ }
    fs.rmSync(path.join(home, '.claude', 'sessions', `${linesProc.pid}.json`), { force: true })
    await sleep(700)

    {
    // gates left running when a turn sent from here ends. The Claude Code that runs them stays until they have ended and
    // it has taken them up: closing it at the reply, as this app used to, stopped them 12 seconds later.
    const slowDir = transcript('slow', 'Label the integrations', 'The labels are in place.', 'slow-app')
    register('slow', idle(slowDir), 'claude-vscode', 'slow-app')
    const slowFile = path.join(home, '.claude', 'projects', slug(slowDir), `${ID.slow}.jsonl`)
    const slowCard = page.locator('.cardwrap', { hasText: 'Label the integrations' })
    const slowText = async () => ((await slowCard.count()) === 1 ? (await slowCard.innerText()).replace(/\s+/g, ' ') : 'no card')
    const slowRuns = () => spawnSync('pgrep', ['-f', 'eval .npm run gate:slow'], { encoding: 'utf8' }).stdout.trim() !== ''
    const slowLog = event => logged().filter(r => r.id === ID.slow && r.event === event)
    await slowCard.waitFor({ timeout: 30000 })
    await pick('Label the integrations')
    await ready()
    await send('BACKGROUND-GATE 24 and post the results')
    const gateSent = Date.now()
    const slowShown = await until(async () => { const t = await slowText(); return /\brunning\b/.test(t) && t.includes('Run the slow gates') && /replied\. Still running in the background: Run the slow gates/.test(await text('#bar-note')) ? t : null }, 20000)
    check('live: gates left running by a turn sent from here show on its card, which says running and not done', Boolean(slowShown), `${await slowText()} | ${await text('#bar-note')}`)
    await openTalk(slowCard)
    const slowSheet = await until(async () => { const t = await text('#m-bg'); return /Run the slow gates[\s\S]*in the background/.test(t) && t.includes('npm run gate:slow') ? t : null }, 15000)
    check('live: and in its conversation', Boolean(slowSheet), await text('#m-bg'))
    await send('A word while the gates run')
    const joined = await until(() => slowLog('message').find(r => String(r.text).startsWith('A word while')) ?? null, 10000)
    check('live: a message sent meanwhile goes into the same Claude Code, and the gates run on', joined?.pid === slowLog('message')[0]?.pid && slowRuns(), JSON.stringify(slowLog('message').map(r => [r.pid, r.text])))
    await sleep(Math.max(0, 18000 - (Date.now() - gateSent)))
    check('live: they are still running long after the reply', slowRuns() && slowLog('ended').length === 0 && /Run the slow gates/.test(await text('#m-bg')), JSON.stringify({ runs: slowRuns(), ended: slowLog('ended') }))
    const followed = await until(async () => (/The slow gates passed, so I carried on/.test(await text('#thread')) && (await page.locator('#m-bg').isHidden()) ? 'ok' : null), 30000)
    check('live: when they end Claude takes it up by itself, and its words show', Boolean(followed) && slowLog('gate-ended').length === 1, (await text('#thread')).slice(-300))
    const letGo = await until(() => { try { process.kill(slowLog('message')[0].pid, 0); return null } catch { return 'ok' } }, 25000)
    check('live: only then is that Claude Code closed', Boolean(letGo) && slowLog('ended').length === 0, JSON.stringify(slowLog('ended')))
    // Stop, twice, stops the gates themselves
    await ready()
    await send('BACKGROUND-GATE 300 once more')
    await until(async () => (slowRuns() && /Still running in the background/.test(await text('#bar-note')) && (await page.locator('#stop').isVisible()) ? 'ok' : null), 20000)
    // so much is said while they run that the part of the conversation read no longer holds how they were started
    fs.appendFileSync(slowFile, Array.from({ length: 400 }, (_, i) => `${JSON.stringify({ parentUuid: null, isSidechain: false, cwd: slowDir, sessionId: ID.slow, type: 'user', isMeta: true, message: { role: 'user', content: `<note>${'Much was written meanwhile. '.repeat(400)}</note>` }, uuid: `pad-${i}`, timestamp: new Date().toISOString() })}\n`).join(''))
    await sleep(7000)
    check('live: gates started long ago are still one thing running', (await page.locator('#m-bg .run-item').count()) === 1 && /Run the slow gates/.test(await text('#m-bg')), await text('#m-bg'))
    const memory = await page.evaluate(() => globalThis.fleetMemory())
    console.log(`NOTE  memory ${JSON.stringify(memory)}`)
    check('live: it can say what takes the memory: itself, the sessions it runs, and what those run', memory?.isWhole === true && memory.fleet > 100 && memory.fleet < 3000 && memory.sessions >= 1 && memory.claude > 5, JSON.stringify(memory))
    await page.click('#stop')
    const askedTwice = await until(async () => (/Run the slow gates is still running in slow-app\. Click Stop again/.test(await text('#bar-note')) ? 'ok' : null), 5000)
    const ranOn = slowRuns()
    await page.click('#stop')
    const stoppedIt = await until(async () => (!slowRuns() && slowLog('stop-task').length === 1 && (await page.locator('#m-bg').isHidden()) ? 'ok' : null), 15000)
    check('live: Stop asks once more, then stops the gates', Boolean(askedTwice) && ranOn && Boolean(stoppedIt), JSON.stringify({ askedTwice, ranOn, stoppedIt, note: await text('#bar-note') }))
    await until(() => { try { process.kill(slowLog('message').at(-1).pid, 0); return null } catch { return 'ok' } }, 25000)
    await page.keyboard.press('Escape')
    await sleep(700)
    // Long gates carry on: the switch puts the runner and its rule in place; a gate shows on the session that started it,
    // by step, whoever watches it; Stop ends the gate itself; and a session whose connection was lost is told to go on.
    await page.click('[data-tool="slack"]')
    await sleep(600)
    await page.click('#gates-on')
    const rulePath = path.join(home, '.claude', 'rules', 'claude-fleet-gates.md')
    const gateSh = path.join(home, '.claude', 'fleet', 'gate.sh')
    const gatesReady = await until(async () => (fs.existsSync(rulePath) && fs.existsSync(gateSh) && /^On/.test(await text('#gates-out')) ? 'ok' : null), 8000)
    check('live: Long gates carry on puts its rule and its script in place', Boolean(gatesReady) && fs.readFileSync(rulePath, 'utf8').includes('bash ~/.claude/fleet/gate.sh'), await text('#gates-out'))
    check('live: the lid choice is there on a Mac only', (await page.locator('#awake-lid').isVisible()) === (process.platform === 'darwin'))
    await page.keyboard.press('Escape')
    await sleep(600)
    const stepsFile = path.join(home, 'slow-steps.txt')
    fs.writeFileSync(stepsFile, '# Lint\necho fine\n# Unit tests\nsleep 200\n')
    const watcher = spawn('bash', [gateSh, stepsFile], { cwd: slowDir, env: { ...process.env, HOME: home, CLAUDE_CODE_SESSION_ID: ID.slow }, stdio: 'ignore' })
    const gateShown = await until(async () => ((await slowText()).includes('Gate: step 2 of 2, Unit tests') ? 'ok' : null), 25000)
    watcher.kill('SIGKILL')
    await sleep(7000)
    const gateRuns = () => spawnSync('pgrep', ['-f', `gate.sh --run ${home}`], { encoding: 'utf8' }).stdout.trim() !== ''
    check('live: a gate shows on its card by step, and runs on when what watched it is closed', Boolean(gateShown) && gateRuns() && (await slowText()).includes('Gate: step 2 of 2'), await slowText())
    const moving = await until(async () => { const left = await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && (a.effect?.getTiming().iterations === Infinity || a.effect?.getTiming().duration > 3000)).length); return left === 0 ? 'none' : null }, 15000)
    check('live: nothing moves on its own in the window while a gate runs', moving === 'none' && await page.evaluate(() => globalThis.fleetRest.isStill === true), JSON.stringify(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').map(a => `${a.animationName ?? 'script'} ${a.effect?.target?.className ?? ''}`))))
    check('live: its card then says running, not done', /\brunning\b/.test(await slowText()) && !/\bdone\b/.test(await slowText()), await slowText())
    await openTalk(slowCard)
    await until(async () => ((await page.locator('#stop').isVisible()) ? 'ok' : null), 8000)
    await page.click('#stop')
    await until(async () => (/Click Stop again/.test(await text('#bar-note')) ? 'ok' : null), 5000)
    await page.click('#stop')
    const gateStopped = await until(async () => (!gateRuns() && !(await slowText()).includes('Gate:') ? 'ok' : null), 20000)
    // how it went, and what took the time, stays on the session
    const quickSteps = path.join(home, 'quick-steps.txt')
    fs.writeFileSync(quickSteps, '# Lint\necho fine\n# Browser tests\nsleep 6; exit 3\n')
    spawnSync('bash', [gateSh, quickSteps], { cwd: slowDir, env: { ...process.env, HOME: home, CLAUDE_CODE_SESSION_ID: ID.slow }, timeout: 60000 })
    if (await page.locator('#sheet').isHidden()) await openTalk(slowCard)
    const lastGate = await until(async () => { const t = (await page.locator('#m-gate-row').isVisible()) ? await text('#m-gate') : ''; return /^Failed after .* ago\. Failed: Browser tests\. Longest: Browser tests/.test(t) ? t : null }, 20000)
    check('live: a session says how its last gate went and what took the longest', Boolean(lastGate), await page.evaluate(() => document.getElementById('m-gate').textContent))
    // The same piece of work, run by this test and by a session in Fleet, in turns: neither is slower.
    fs.writeFileSync(path.join(path.dirname(logFile), 'work.js'), `const c = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), t = process.hrtime.bigint()
let b = Buffer.alloc(1 << 20, 1); for (let i = 0; i < 300; i += 1) b = Buffer.concat([c.createHash('sha512').update(b).digest(), b.subarray(64)])
let n = 0; for (let i = 0; i < 2e8; i += 1) n = (n + i * 7) % 1000003
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'work-')); for (let i = 0; i < 500; i += 1) { fs.writeFileSync(path.join(d, String(i)), b.subarray(0, 20000)); fs.readFileSync(path.join(d, String(i))) } fs.rmSync(d, { recursive: true })
console.log(Number(process.hrtime.bigint() - t) / 1e6 + (n < 0 ? 1 : 0))`)
    const work = path.join(path.dirname(logFile), 'work.js')
    const alone = () => Number(spawnSync(process.execPath, [work], { encoding: 'utf8' }).stdout)
    const inFleet = async () => {
      await ready()
      const before = logged().filter(r => r.event === 'timed').length
      await send('TIMED-WORK please')
      return (await until(() => logged().filter(r => r.event === 'timed')[before] ?? null, 60000))?.ms ?? NaN
    }
    const calm = async isOn => { await page.evaluate(on => { globalThis.fleetRest.isAsked = on }, isOn); await sleep(3200) }
    const times = { outside: [], moving: [], calm: [] }
    for (let i = 0; i < 5; i += 1) {
      times.outside.push(alone())
      await calm(false); times.moving.push(await inFleet())
      await calm(true); times.calm.push(await inFleet())
    }
    await calm(false)
    const middle = list => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)])
    speeds.push(['outside Fleet', middle(times.outside)], ['in a session in Fleet, everything moving', middle(times.moving)], ['in a session in Fleet, calm as while a gate runs', middle(times.calm)])
    speedAlone = alone
    check('live: a command runs as fast in Fleet as outside it', middle(times.calm) < middle(times.outside) * 1.2, JSON.stringify(times))
    check('live: Stop, twice, stops the gate itself', Boolean(gateStopped), `${await text('#bar-note')} | ${await slowText()}`)
    if (spawnSync('curl', ['-sS', '-m', '8', '-o', '/dev/null', 'https://api.anthropic.com/']).status === 0) {
      await ready()
      await send('LOSE-NET please')
      const wentOn = await until(() => slowLog('message').find(r => String(r.text).startsWith('The internet connection was lost')) ?? null, 45000)
      check('live: a session whose connection was lost is told to carry on once it is back', Boolean(wentOn), JSON.stringify(slowLog('message').slice(-2).map(r => r.text)))
      await sleep(4000)
    } else console.log('SKIP  no way to Claude from this machine, so the lost connection is not tried')
    await page.keyboard.press('Escape')
    await sleep(700)
    // a message written while Claude is in the middle of a step: it waits at the end, saying so, and once Claude has read
    // it it stands where Claude read it, with the answer below it
    await pick('Label the integrations')
    await ready()
    await openTalk(slowCard)
    await send('TWO-STEPS through the list')
    await until(async () => (/Run the first step/.test(await text('#thread')) ? 'ok' : null), 15000)
    await send('Print the report first, then go on')
    const rowsNow = () => page.evaluate(() => [...document.querySelectorAll('#thread > li')].filter(li => !li.classList.contains('live')).map(li => li.innerText.replace(/\s+/g, ' ').trim()).slice(-7))
    const waits = await until(async () => { const r = await rowsNow(); return /Print the report first/.test(r.at(-1) ?? '') && /Claude reads it when this step ends/.test(r.at(-1)) ? r : null }, 6000)
    check('live: a message written during a step waits at the end and says Claude has not read it yet', Boolean(waits), JSON.stringify(await rowsNow()))
    const placed = await until(async () => {
      const r = await rowsNow()
      const at = r.findIndex(t => t.includes('Print the report first')), answer = r.findIndex(t => t.includes('Here is the report you asked for')), first = r.findIndex(t => t.includes('Run the first step')), second = r.findIndex(t => t.includes('Run the second step'))
      return first >= 0 && first < at && at < answer && answer < second && r.filter(t => t.includes('Print the report first')).length === 1 && !/reads it when/.test(r[at]) ? r : null
    }, 11000)
    check('live: once read it stands above the answer, once, while Claude goes on', Boolean(placed), JSON.stringify(await rowsNow()))
    const both = await until(async () => { const r = await rowsNow(); return /Stand-in reply to: TWO-STEPS/.test(r.at(-1) ?? '') ? r : null }, 25000)
    check('live: and when the turn ends neither message is said to have had no reply', Boolean(both) && !both.some(t => /without Claude writing a reply/.test(t)) && both.filter(t => /^You: Print the report first/.test(t)).length === 1, JSON.stringify(await rowsNow()))
    // a command Claude is waiting on: it moves to the background, and the message is read at once
    await ready()
    await send('LONG-COMMAND 25 and then the notes')
    await until(async () => (/Run the slow gates/.test((await rowsNow()).at(-1) ?? '') ? 'ok' : null), 15000)
    const wroteAt = Date.now()
    await send('What is the state of the labels?')
    const readAt = await until(() => (fs.readFileSync(slowFile, 'utf8').includes('and to: What is the state of the labels?') ? Date.now() : null), 12000)
    const runsOn = await until(async () => { const t = await text('#m-bg'); return slowRuns() && /Run the slow gates[\s\S]*in the background/.test(t) ? t : null }, 12000)
    check('live: a message written while a command runs is read at once, and the command runs on in the background', Boolean(readAt) && readAt - wroteAt < 9000 && Boolean(runsOn) && slowLog('interrupt').length === 0, JSON.stringify({ ms: readAt ? readAt - wroteAt : null, runs: slowRuns(), strip: await text('#m-bg'), moves: slowLog('move').length, interrupts: slowLog('interrupt').length }))
    await until(async () => (!slowRuns() && (await page.locator('#m-bg').isHidden()) ? 'ok' : null), 40000)
    // something that cannot be moved: Send now breaks it off, from the message or with the keys
    for (const way of ['the button under the message', 'Cmd or Ctrl and Enter']) {
      await ready()
      const n = slowLog('interrupt').length
      const words = way.startsWith('the') ? 'Stop that and list the labels' : 'Forget it and count the labels'
      await send('TWO-STEPS once again')
      await until(async () => (/Run the first step/.test((await rowsNow()).at(-1) ?? '') ? 'ok' : null), 15000)
      if (way.startsWith('the')) {
        await send(words)
        await page.locator('#thread .md-copy.now').last().click({ timeout: 6000 }).catch(() => {})
      } else {
        await page.fill('#prompt', words)
        await page.press('#prompt', 'Control+Enter')
      }
      const answered = await until(() => (fs.readFileSync(slowFile, 'utf8').includes(`Stand-in reply to: ${words}`) ? 'ok' : null), 7000)
      const drawn = await until(async () => { const r = await rowsNow(); return r.some(t => t.includes(`Stand-in reply to: ${words}`)) && r.some(t => /TWO-STEPS once again[\s\S]*broken off for your next message/.test(t)) ? r : null }, 10000)
      const cuts = slowLog('interrupt').slice(n)
      check(`live: Send now, by ${way}, breaks off what cannot wait and Claude answers the message`, Boolean(answered) && Boolean(drawn) && cuts.length === 1 && cuts[0].isAll === false && !(await rowsNow()).some(t => /Not delivered/.test(t)), JSON.stringify({ answered, cuts, rows: await rowsNow(), note: await text('#bar-note') }))
    }
    // Stop takes back what Claude has not read, and says so
    await ready()
    await send('TWO-STEPS and stop')
    await until(async () => (/Run the first step/.test((await rowsNow()).at(-1) ?? '') ? 'ok' : null), 15000)
    await send('Never read')
    await page.click('#stop')
    const unread = await until(async () => { const r = await rowsNow(); return r.some(t => /Never read[\s\S]*Not delivered: you pressed Stop before Claude read it/.test(t)) ? r : null }, 10000)
    check('live: Stop ends the turn, and a message Claude had not read is said not to be delivered', Boolean(unread) && slowLog('interrupt').at(-1)?.isAll === true, JSON.stringify(await rowsNow()))
    await page.locator('#thread .fail-row button', { hasText: 'Dismiss' }).first().click().catch(() => {})
    await page.keyboard.press('Escape')
    await sleep(700)
    // an update reloads the page while sessions are at work: they go on, and are taken back as they were
    if (!isWin) {
      await pick('Label the integrations')
      await ready()
      await send('BACKGROUND-GATE 40 through the update')
      await until(async () => (slowRuns() && /Still running in the background/.test(await text('#bar-note')) ? 'ok' : null), 20000)
      await send('NEEDS-PERMISSION after the update')
      await until(async () => ((await page.locator('#approve').isVisible()) ? 'ok' : null), 15000)
      const beforePid = slowLog('message').at(-1).pid
      const passedTimes = () => fs.readFileSync(slowFile, 'utf8').split('The slow gates passed, so I carried on').length
      const passedBefore = passedTimes()
      const reloadsOk = await page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return !e.defaultPrevented })
      await page.reload()
      await page.waitForSelector('.cardwrap', { timeout: 20000 })
      const asksAgain = await until(async () => ((await page.locator('#approve').isVisible()) && /slow-app/.test(await text('#approve')) ? 'ok' : null), 20000)
      check('live: an update while sessions work is not held back, and what a session asked is asked again after it', reloadsOk && Boolean(asksAgain) && slowRuns() && slowLog('ended').length === 0, JSON.stringify({ reloadsOk, asksAgain, runs: slowRuns(), ended: slowLog('ended'), ask: await text('#approve') }))
      await page.click('#approve-yes')
      const allowed = await until(() => slowLog('permission').at(-1)?.answer === 'allow' ? 'ok' : null, 10000)
      await slowCard.waitFor({ timeout: 30000 })
      await openTalk(slowCard)
      const heldAgain = await until(async () => { const t = await text('#m-bg'); return /Run the slow gates[\s\S]*in the background/.test(t) && (await page.evaluate(id => globalThis.fleetHeld().some(h => h.id === id && h.isKept), ID.slow.slice(0, 8))) ? t : null }, 20000)
      await send('Still there?')
      const samePid = await until(() => { const m = slowLog('message').at(-1); return m.text === 'Still there?' ? m.pid : null }, 10000)
      check('live: the session is taken back after an update: its gates show, the answer reaches it, and so does a message', Boolean(allowed) && Boolean(heldAgain) && samePid === beforePid, JSON.stringify({ allowed, strip: await text('#m-bg'), app: await text('#m-app'), samePid, beforePid }))
      const onAfter = await until(() => (passedTimes() > passedBefore ? 'ok' : null), 70000)
      const closedAfter = await until(() => { try { process.kill(beforePid, 0); return null } catch { return 'ok' } }, 25000)
      const liveOf = () => { const dir = path.join(home, '.claude', 'fleet', 'live'); return fs.readdirSync(dir).filter(n => n.includes('-')).map(n => { try { return `${fs.readFileSync(path.join(dir, n, 'info.json'), 'utf8')} ${fs.readdirSync(path.join(dir, n)).join(',')}` } catch { return n } }) }
      const liveLeft = await until(() => (liveOf().some(t => t.includes(ID.slow)) ? null : 'ok'), 8000)
      check('live: its gates end, Claude takes them up, and only then does it close and clear up after itself', Boolean(onAfter) && Boolean(closedAfter) && Boolean(liveLeft) && slowLog('ended').length === 0, JSON.stringify({ onAfter, closedAfter, liveLeft, held: await page.evaluate(() => globalThis.fleetHeld()) }))
      await page.keyboard.press('Escape')
      await sleep(700)
      // one Fleet started before it kept its sessions: it is known as Fleet's, and can be stopped
      const lostDir = transcript('lost', 'Count the lost ones', 'Counting them.', 'lost-app')
      const lostProc = spawn('bash', ['-c', 'exec -a "claude -p --input-format stream-json --output-format stream-json --verbose --replay-user-messages --permission-prompt-tool stdio" sleep 600'], { cwd: lostDir, detached: true, stdio: 'ignore' })
      kids.push(lostProc)
      fs.writeFileSync(path.join(home, '.claude', 'sessions', `${lostProc.pid}.json`), JSON.stringify({ pid: lostProc.pid, sessionId: ID.lost, cwd: lostDir, status: 'busy', startedAt: Date.now(), statusUpdatedAt: Date.now(), entrypoint: 'sdk-cli', kind: 'interactive' }))
      const lostCard = page.locator('.cardwrap', { hasText: 'Count the lost ones' })
      await lostCard.waitFor({ timeout: 30000 })
      await openTalk(lostCard)
      await until(async () => ((await page.locator('#stop').isVisible()) ? 'ok' : null), 10000)
      const lostApp = await text('#m-app')
      await page.click('#stop')
      const lostSaid = await until(async () => (/Fleet started .* and lost hold of it/.test(await text('#bar-note')) ? 'ok' : null), 5000)
      const wasAlive = (() => { try { process.kill(lostProc.pid, 0); return true } catch { return false } })()
      await page.click('#stop')
      const lostEnded = await until(() => { try { process.kill(lostProc.pid, 0); return null } catch { return 'ok' } }, 10000)
      check('live: a session Fleet started and lost hold of is said to be Fleet\'s, and Stop ends it when pressed twice', /^Claude Fleet, before/.test(lostApp) && Boolean(lostSaid) && wasAlive && Boolean(lostEnded), JSON.stringify({ lostApp, lostSaid, wasAlive, lostEnded, note: await text('#bar-note') }))
      await page.keyboard.press('Escape')
      await sleep(700)
    }
    // gates that were cut off, as this app did before: said plainly, with a way to carry on
    const cutDir = path.join(home, 'work', 'cut-app')
    fs.mkdirSync(cutDir, { recursive: true })
    const cutFile = path.join(home, '.claude', 'projects', slug(cutDir), `${ID.cut}.jsonl`)
    fs.mkdirSync(path.dirname(cutFile), { recursive: true })
    const cutRows = [
      { parentUuid: null, type: 'user', message: { role: 'user', content: 'Merge the cohost work' }, uuid: 'c-u1' },
      { parentUuid: 'c-u1', type: 'assistant', message: { role: 'assistant', model: 'stand-in', content: [{ type: 'tool_use', id: 'toolu_c1', name: 'Bash', input: { command: 'npm run gate:cohost', description: 'Run both gates', run_in_background: true } }, { type: 'tool_use', id: 'toolu_c2', name: 'Bash', input: { command: 'npm run lint:all', description: 'Lint everything', run_in_background: true } }] }, uuid: 'c-a1' },
      { parentUuid: 'c-a1', type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_c1', content: 'Command running in background with ID: bcut1.' }, { type: 'tool_result', tool_use_id: 'toolu_c2', content: 'Command running in background with ID: bcut2.' }] }, uuid: 'c-u2' },
      { parentUuid: 'c-u2', type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Both gates are running. When they end I will post the results.' }] }, uuid: 'c-a2' },
    ].map(row => JSON.stringify({ parentUuid: row.parentUuid, isSidechain: false, cwd: cutDir, sessionId: ID.cut, ...row, timestamp: new Date(Date.now() - 240000).toISOString() }))
    const queued = (task, status) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId: ID.cut, content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command was ${status}</summary>\n</task-notification>` })
    fs.writeFileSync(cutFile, `${[...cutRows, queued('bcut2', 'completed'), queued('bcut1', 'killed')].join('\n')}\n`)
    await page.evaluate(([id, file]) => { const had = JSON.parse(localStorage.getItem('fleet-remembered') ?? '[]'); localStorage.setItem('fleet-remembered', JSON.stringify([...had, [id, file]])) }, [ID.cut, cutFile])
    await page.reload()
    await page.waitForSelector('.cardwrap', { timeout: 20000 })
    const cutCard = page.locator('.cardwrap', { hasText: 'Merge the cohost work' })
    const cutLine = await until(async () => { const t = (await cutCard.locator('.card-bg').innerText()).trim(); return t === 'Stopped early: Run both gates' ? t : null }, 30000)
    check('live: gates cut off with their Claude Code are said to have stopped early, and ones that ended are not', Boolean(cutLine), (await cutCard.count()) === 1 ? await cutCard.innerText() : 'no card')
    await openTalk(cutCard)
    const cutSheet = await text('#m-bg')
    await page.locator('#m-bg .run-go').click({ timeout: 5000 }).catch(() => {})
    const goesOn = await until(() => logged().find(r => r.id === ID.cut && r.event === 'message') ?? null, 15000)
    const cutGone = await until(async () => ((await page.locator('#m-bg').isHidden()) ? 'ok' : null), 20000)
    check('live: Carry on asks Claude to see how far they got and run the rest', /Stopped early[\s\S]*Run both gates[\s\S]*did not finish/i.test(cutSheet) && /^"Run both gates" was still running in the background when your Claude Code was closed/.test(goesOn?.text ?? '') && Boolean(cutGone), JSON.stringify({ cutSheet, text: goesOn?.text, cutGone }))
    await page.keyboard.press('Escape')
    await sleep(700)
    }

    // a background session (claude --bg): nothing else may write to it until a window is attached to it
    const bgDir = path.join(home, 'work', 'bg-app')
    transcript('bgs', 'Watch the deploy', 'Watching the deploy.', 'bg-app')
    const bgPid = idle(bgDir)
    fs.writeFileSync(path.join(home, '.claude', 'sessions', `${bgPid}.json`), JSON.stringify({ pid: bgPid, sessionId: ID.bgs, cwd: bgDir, status: 'idle', kind: 'bg', name: 'deploy watch', startedAt: Date.now(), statusUpdatedAt: Date.now(), entrypoint: 'cli' }))
    const bgCard = page.locator('.cardwrap', { hasText: 'Watch the deploy' })
    await until(async () => (await bgCard.count()) === 1, 30000)
    await bgCard.locator('.card').click()
    const bgNote = await until(async () => (await page.locator('#send').isDisabled()) && /runs in the background \(claude --bg\)/.test(await text('#bar-note')), 15000)
    check('live: a background session cannot be written to until a window is attached, and the bar says so', Boolean(bgNote), await text('#bar-note'))
    if (hasTmux) {
      const attachedFile = path.join(home, 'attached.log')
      spawnSync('tmux', ['new-session', '-d', '-s', 'fleet-attach', `bash -c "exec -a claude bash -c 'cat > ${attachedFile}' attach ${ID.bgs.slice(0, 8)}"`], { env: tmuxEnv })
      const canSend = await until(async () => !(await page.locator('#send').isDisabled()), 20000)
      check('live: once a window is attached to it, it can be written to', Boolean(canSend), await text('#bar-note'))
      await send('Is the deploy done?')
      const throughWindow = await until(() => fs.existsSync(attachedFile) && fs.readFileSync(attachedFile, 'utf8').includes('Is the deploy done?'), 10000)
      check('live: and a message is typed into that window', Boolean(throughWindow))
    }

    if (hasScript) {
      // a session in VS Code's own terminal: Fleet cannot type there, and with nothing said yet it cannot reach it
      const vsDir = path.join(home, 'work', 'vsterm-app')
      fs.mkdirSync(vsDir, { recursive: true })
      kids.push(spawn('bash', ['-c', `exec -a "Code Helper (Plugin)" bash -c "script -qfc 'exec -a claude sleep 905' /dev/null; true"`], { cwd: vsDir, detached: true, stdio: 'ignore', env: { ...process.env, SHELL: '/bin/bash' } }))
      const vsPid = Number(await until(() => spawnSync('pgrep', ['-f', '^claude 905$'], { encoding: 'utf8' }).stdout.trim().split('\n')[0] || null, 5000))
      register('vsterm', vsPid, 'cli', 'vsterm-app')
      const vsCard = page.locator('.cardwrap', { hasText: 'vsterm-app' })
      await until(async () => (await vsCard.count()) === 1, 30000)
      await vsCard.locator('.card').click()
      const vsNote = await until(async () => (await page.locator('#send').isDisabled()) && /cannot type into VS Code's terminal/.test(await text('#bar-note')), 15000)
      check("live: a session in VS Code's terminal with nothing said yet is flagged before you write", Boolean(vsNote), await text('#bar-note'))
    }

    // cards: only sessions working or finished lately; closing one never brings up another
    const manyDir = path.join(home, 'work', 'many-app')
    const twoHoursAgo = Date.now() - 2 * 3600000
    for (const [name, ask, isOld] of [['many1', 'Old idle task one', true], ['many2', 'Old idle task two', true], ['many3', 'Fresh task three', false]]) {
      const cwd = transcript(name, ask, 'Done.', 'many-app')
      const file = path.join(home, '.claude', 'projects', slug(cwd), `${ID[name]}.jsonl`)
      if (isOld) fs.utimesSync(file, new Date(twoHoursAgo), new Date(twoHoursAgo))
      const pid = idle(manyDir)
      fs.writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: ID[name], cwd, status: 'idle', startedAt: isOld ? twoHoursAgo : Date.now(), statusUpdatedAt: isOld ? twoHoursAgo : Date.now(), entrypoint: 'cli' }))
    }
    const cardFor = ask => page.locator('.cardwrap', { hasText: ask })
    const freshShown = await until(async () => (await cardFor('Fresh task three').count()) === 1, 30000)
    await sleep(3500)
    check('live: a session finished lately gets a card, old idle ones do not', Boolean(freshShown) && (await cardFor('Old idle task').count()) === 0, `${await cardFor('Old idle task').count()} old cards`)
    await cardFor('Fresh task three').locator('[aria-label^="Close the"]').click({ force: true })
    await sleep(4000)
    check('live: closing a card brings up no other', (await cardFor('Fresh task three').count()) === 0 && (await cardFor('Old idle task').count()) === 0, `${await cardFor('Old idle task').count()} old cards`)

    // plan usage: asked of Claude Code without sending it a message
    const liveMeter = await until(async () => { const t = (await text('#usage-btn')).replace(/\s+/g, ' '); return /^\D*41%\D*87%/.test(t) ? t : null }, 40000)
    check('live: the meter shows the numbers Claude Code reports', Boolean(liveMeter) && (await page.locator('#usage-btn .um.near').count()) === 1, (await text('#usage-btn')).replace(/\s+/g, ' '))
    await page.locator('#usage-btn').click()
    const livePanel = (await text('#usage-pop')).replace(/\s+/g, ' ')
    check('live: the panel lists the session, the week, one model at its limit and extra usage',
      /Current session 41% used/.test(livePanel) && /59% left · resets/.test(livePanel) && /Current week \(all models\) 87% used/.test(livePanel) && /Current week \(Sonnet only\) 5% used/.test(livePanel)
      && /Current week \(Fable\) Limit reached/.test(livePanel) && /Extra usage \$12\.40 of \$50\.00/.test(livePanel) && /\$37\.60 left this month/.test(livePanel) && /Max plan/.test(livePanel) && (await page.locator('#usage-pop .u-who:not(.u-spend-head)').count()) === 0, livePanel)
    await page.keyboard.press('Escape')
    const usageReads = logged().filter(row => row.event === 'usage')
    check('live: two settings folders on one account are shown as one plan, not twice', usageReads.some(row => row.config === '') && usageReads.some(row => /elsewhere$/.test(row.config)) && (await page.locator('#usage-pop .u-who:not(.u-spend-head)').count()) === 0 && /Max plan/.test(livePanel) && (livePanel.match(/Current session/g) ?? []).length === 1, `folders asked: ${[...new Set(usageReads.map(row => row.config || '~/.claude'))].join(', ')}`)
    check('live: usage is read without sending any message', usageReads.length >= 1 && !logged().some(row => row.event === 'message' && /usage/i.test(row.text ?? '')), `${usageReads.length} read(s)`)

    // what sessions used: read from the replies Claude Code saved, with their usage, agents' records included
    const ago = mins => new Date(Date.now() - mins * 60000).toISOString()
    const usageRow = (name, msg, mins, u, extra = {}) => JSON.stringify({ parentUuid: 'p', isSidechain: false, message: { id: msg, type: 'message', role: 'assistant', model: 'claude-fable-5-2', content: [{ type: 'text', text: extra.text ?? 'Working on it.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: u[0], cache_creation_input_tokens: u[1], cache_read_input_tokens: u[2], output_tokens: u[3], output_tokens_details: { thinking_tokens: 0 }, cache_creation: { ephemeral_1h_input_tokens: u[4] ?? 0, ephemeral_5m_input_tokens: u[5] ?? 0 }, iterations: [] } }, type: 'assistant', uuid: `${msg}-${mins}`, timestamp: ago(mins), cwd: path.join(home, 'work', extra.folder ?? 'ledger'), sessionId: ID[name] })
    const ledgerDir = transcript('spendA', 'Reconcile the ledger exports', 'Reading the exports.', 'ledger')
    const ledgerFile = path.join(home, '.claude', 'projects', slug(ledgerDir), `${ID.spendA}.jsonl`)
    fs.appendFileSync(ledgerFile, [
      usageRow('spendA', 'msg_old', 240, [9999999, 0, 0, 0]),
      JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(2000000) }] }, uuid: 'big', timestamp: ago(42) }),
      usageRow('spendA', 'msg_1', 40, [5, 180000, 0, 300, 180000, 0], { text: 'a "usage":{"input_tokens":777} and "timestamp":"2099-01-01T00:00:00.000Z" in its words' }),
      usageRow('spendA', 'msg_1', 40, [5, 180000, 0, 900, 180000, 0]),
      usageRow('spendA', 'msg_2', 30, [3, 1000, 181000, 0, 1000, 0]),
    ].join('\n') + '\n')
    const agentDir = path.join(home, '.claude', 'projects', slug(ledgerDir), ID.spendA, 'subagents')
    fs.mkdirSync(agentDir, { recursive: true })
    fs.writeFileSync(path.join(agentDir, 'agent-t1.jsonl'), usageRow('spendA', 'msg_9', 25, [2, 20000, 50000, 100, 0, 20000]) + '\n')
    register('spendA', idle(ledgerDir), 'cli', 'ledger')
    const pebbleDir = transcript('spendB', 'Polish the pebble icons', 'Polishing them.', 'pebble')
    fs.appendFileSync(path.join(home, '.claude', 'projects', slug(pebbleDir), `${ID.spendB}.jsonl`), usageRow('spendB', 'msg_b1', 125, [10, 30000, 600000, 400, 30000, 0], { folder: 'pebble' }) + '\n')
    register('spendB', idle(pebbleDir), 'cli', 'pebble')
    const liveCtx = async name => page.locator('.cardwrap', { hasText: name }).first().locator('.card-ctx').evaluate(e => ({ text: e.textContent, cold: e.classList.contains('cold') })).catch(() => null)
    const ledgerCtx = await until(async () => { const c = await liveCtx('Reconcile the ledger exports'); return c?.text === '182k context' && !c.cold ? c : null }, 30000)
    check('live: a card says how big its conversation is, from what Claude Code saved', Boolean(ledgerCtx), JSON.stringify(await liveCtx('Reconcile the ledger exports')))
    const pebbleCtx = await until(async () => { const c = await liveCtx('Polish the pebble icons'); return c?.text === '630k · cache expired' && c.cold ? c : null }, 30000)
    check('live: one last used two hours ago says its cache expired', Boolean(pebbleCtx), JSON.stringify(await liveCtx('Polish the pebble icons')))
    await page.locator('.cardwrap', { hasText: 'Polish the pebble icons' }).first().locator('.card').click()
    const chip = await until(async () => ((await text('#ctx-chip')) === 'Context 630k · cache expired: sends it all again' ? 'ok' : null), 5000)
    check('live: and the message box says the next message sends it all again', Boolean(chip), await text('#ctx-chip'))
    await page.locator('#usage-btn').click()
    // read again now: the panel was opened a moment ago, before these records were written
    await page.locator('#usage-again').click().catch(() => {})
    if ((await page.locator('#usage-pop .u-spend-toggle').getAttribute('aria-expanded').catch(() => 'true')) === 'false') await page.locator('#usage-pop .u-spend-toggle').click()
    const spendText = async () => (await page.locator('#usage-pop').innerText()).replace(/\s+/g, ' ')
    const wentWhere = await until(async () => ((await page.locator('#usage-pop .u-spend').count()) >= 2 ? spendText() : null), 30000)
    const titles = await page.locator('#usage-pop .u-spend .u-title').allInnerTexts()
    const subs = await page.locator('#usage-pop .u-spend .u-sub').allInnerTexts()
    check('live: the usage panel says which sessions used it, biggest first', titles[0] === 'Reconcile the ledger exports' && titles[1] === 'Polish the pebble icons', JSON.stringify(titles))
    check('live: a reply saved in parts counts once, an agent counts with its session, and older work is left out', /^Fable 5\.2 · 3 requests · re-read 231k · cache writes 201k · new 10 · Claude wrote 1k$/.test(subs[0] ?? ''), subs[0] ?? '')
    check('live: and it says why, in plain words', /Most of it, \d+%, went to writing conversations into the cache/.test(wentWhere ?? '') && /Once, a session sent more than 50k tokens to the cache in one go, 180k in all/.test(wentWhere ?? ''), (wentWhere ?? '').slice(0, 500))
    // Fleet's own summaries: one small run each, saved nowhere, and counted
    const asks = logged().filter(row => row.event === 'ask' && row.isSummary)
    const lean = asks.length > 0 && asks.every(row => { const a = row.args; return a[a.indexOf('--tools') + 1] === '' && a.includes('--no-session-persistence') && a.includes('--strict-mcp-config') && a[a.indexOf('--output-format') + 1] === 'json' && a.includes('--system-prompt') && row.quiet === '1' })
    check("live: Fleet's card summaries run small: no tools, no MCP servers, nothing saved, no title", lean, JSON.stringify(asks.slice(-1)))
    check("live: and what they used is counted under Fleet itself", titles.includes('Fleet itself: card summaries and the brief'), JSON.stringify(titles))
    await page.keyboard.press('Escape')
    await sleep(400)

    // fresh start: the session writes a handoff note, and a new session in its folder starts from it, named as part 2
    const atlasDir = transcript('handA', 'Map the atlas tiles', 'Drawing the first tiles.', 'atlas')
    fs.appendFileSync(path.join(home, '.claude', 'projects', slug(atlasDir), `${ID.handA}.jsonl`), usageRow('handA', 'msg_h1', 10, [4, 2000, 198000, 0, 2000, 0], { folder: 'atlas' }) + '\n')
    register('handA', idle(atlasDir), 'cli', 'atlas')
    const atlasCard = page.locator('.cardwrap', { hasText: 'Map the atlas tiles' }).first()
    const offered = await until(async () => ((await atlasCard.locator('.card-fresh').isVisible().catch(() => false)) ? 'ok' : null), 30000)
    check('live: a big conversation offers a fresh start on its card', Boolean(offered), await atlasCard.innerText().catch(() => 'no card'))
    await atlasCard.locator('.card-fresh').click()
    await page.locator('#fresh-where button[data-where="fleet"]').click()
    check('live: the fresh start names the next part', /named "Map the atlas tiles · part 2"/.test(await text('#fresh-p')) && /read from its warm cache/.test(await text('#fresh-cost')), `${await text('#fresh-p')} | ${await text('#fresh-cost')}`)
    await page.locator('#fresh-go').click()
    // it runs on its own: the panel closes at once and the card says how it goes, while you look at other sessions
    const panelGone = await until(async () => ((await page.evaluate(() => document.getElementById('f-fresh').offsetParent === null)) ? 'gone' : null), 3000)
    const runLine = await until(async () => { const t = await atlasCard.locator('.card-fresh-run').innerText().catch(() => ''); return /^↻? ?Fresh start: writing its handoff note · \d+s$/.test(t.trim()) ? t : null }, 5000)
    check('live: a fresh start runs aside: the panel closes and the card says how it goes', Boolean(panelGone) && Boolean(runLine), `${panelGone} | ${await atlasCard.locator('.card-fresh-run').innerText().catch(() => 'no line')}`)
    await openTalk(page.locator('.cardwrap', { hasText: 'Polish the pebble icons' }).first())
    const otherOpen = await until(async () => ((await text('#sheet-title').catch(() => '')).startsWith('pebble') ? 'ok' : null), 8000)
    check('live: meanwhile another conversation can be opened', Boolean(otherOpen) && !logged().some(r => r.event === 'message' && String(r.text).startsWith('Continuing earlier work, part 2 of «Map the atlas tiles»')), await text('#sheet-title').catch(() => ''))
    await page.keyboard.press('Escape')
    await sleep(500)
    const askedNote = await until(() => logged().find(r => r.event === 'message' && r.id === ID.handA && String(r.text).startsWith('[Fleet: fresh start]')), 20000)
    check('live: the session is asked for a handoff note', Boolean(askedNote), JSON.stringify(logged().filter(r => r.event === 'message').slice(-2).map(r => String(r.text).slice(0, 60))))
    const partStart = await until(() => logged().find(r => r.event === 'message' && r.isResume === false && String(r.text).startsWith(`Continuing earlier work, part 2 of «Map the atlas tiles» (session ${ID.handA}).`)), 40000)
    check('live: a new session starts in the same folder from the note', Boolean(partStart) && partStart.cwd === atlasDir && /STAND-IN HANDOFF for the work in atlas/.test(partStart.text) && partStart.model === 'claude-fable-5-2' && /The full record of the earlier session is at .*d8d8d8d8-aaaa-4aaa-8aaa-aaaaaaaaaaa8\.jsonl/.test(partStart.text), JSON.stringify(partStart ? { cwd: partStart.cwd, model: partStart.model, text: partStart.text.slice(0, 240) } : null))
    const partTwo = await until(async () => { const names = await page.locator('.cardwrap .card-proj').allInnerTexts(); return names.includes('Map the atlas tiles · part 2') ? names : null }, 30000)
    const partTwoCard = page.locator('.cardwrap', { hasText: 'Map the atlas tiles · part 2' }).first()
    check('live: and you stay where you were: the new session is not picked for you', (await text('#target-name')).startsWith('Polish the pebble icons'), await text('#target-name'))
    check('live: it is named as part 2, says what it continues, and the old card makes way', Boolean(partTwo) && !partTwo.includes('Map the atlas tiles') && /Continues part 1/.test(await partTwoCard.locator('.card-link').innerText().catch(() => '')), JSON.stringify(partTwo ?? await page.locator('.cardwrap .card-proj').allInnerTexts()))
    const notes = fs.existsSync(path.join(home, '.claude', 'fleet', 'handoffs')) ? fs.readdirSync(path.join(home, '.claude', 'fleet', 'handoffs')) : []
    check('live: the note is kept on this computer', notes.length === 1 && /map-the-atlas-tiles-part-2\.md$/.test(notes[0]) && fs.readFileSync(path.join(home, '.claude', 'fleet', 'handoffs', notes[0]), 'utf8').includes('STAND-IN HANDOFF'), JSON.stringify(notes))
    await partTwoCard.locator('.card-link').click()
    const back = await until(async () => ((await text('#sheet-title').catch(() => '')) !== '' && (await page.evaluate(() => !document.getElementById('sheet').hidden)) && /Continued in/.test(await text('#m-link-dt')) ? await text('#m-link') : null), 10000)
    check('live: part 1 opens from it, and says where it was continued', back === 'Map the atlas tiles · part 2', back ?? await text('#m-link-dt').catch(() => ''))
    await page.keyboard.press('Escape')
    await sleep(600)

    // pictures Claude read are each one row of megabytes at the end of the record: the words before them still show
    const picsDir = transcript('pics', 'Review the draft screens I attached', 'Reading the three screens now.', 'screens')
    const picsFile = path.join(home, '.claude', 'projects', slug(picsDir), `${ID.pics}.jsonl`)
    const picture = 'iVBORw0KGgo'.padEnd(1500000, 'A')
    for (let n = 0; n < 3; n += 1) fs.appendFileSync(picsFile, `${JSON.stringify({ parentUuid: 'pics-a1', isSidechain: false, cwd: picsDir, sessionId: ID.pics, timestamp: new Date().toISOString(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_pic${n}`, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture } }] }] }, uuid: `pics-t${n}` })}\n`)
    register('pics', idle(picsDir), 'cli', 'screens')
    const picsCard = page.locator('.cardwrap', { hasText: 'screens' }).first()
    // the card shows the last words, or the summary Claude wrote from them; with nothing read it has neither
    const picsOnCard = await until(async () => { const t = (await picsCard.count()) === 1 ? await picsCard.innerText() : ''; return (t.includes('Reading the three screens now.') || t.includes('A stand-in goal')) && !t.includes('No request read yet') ? 'ok' : null }, 30000)
    check('live: a card still shows the last words when pictures follow them', Boolean(picsOnCard), (await picsCard.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200))
    await openTalk(picsCard)
    const picsTalk = await until(async () => { const t = await text('#thread'); return t.includes('Review the draft screens I attached') && t.includes('Reading the three screens now.') ? t : null }, 20000)
    check('live: and so does its conversation', Boolean(picsTalk), (await text('#thread')).replace(/\s+/g, ' ').slice(0, 200))
    await page.keyboard.press('Escape')
    await sleep(700)

    // a session at work: the conversation says what Claude is doing, and a message written meanwhile waits
    const busyDir = transcript('busy', 'Tidy the till code', 'Tidied.', 'tillwork')
    register('busy', idle(busyDir), 'cli', 'tillwork')
    await page.locator('.cardwrap', { hasText: 'tillwork' }).first().waitFor({ timeout: 30000 })
    await pick('Tidy the till code')
    await ready()
    await send('TAKES-A-WHILE first job')
    await until(() => logged().find(r => r.event === 'message' && r.text === 'TAKES-A-WHILE first job'), 15000)
    await openTalk(page.locator('.cardwrap', { hasText: 'tillwork' }).first())
    const liveNow = await until(async () => { const t = (await text('#thread .typing').catch(() => '')).replace(/\s+/g, ' ').trim(); return /^Reading checkout\.ts/.test(t) ? t : null }, 12000)
    check('live: a working conversation says what Claude is doing', Boolean(liveNow), (await text('#thread .typing').catch(() => 'no dots')).replace(/\s+/g, ' '))
    // the conversation keeps the rows it already shows: only what is new gets drawn
    await page.evaluate(() => { const first = document.querySelector('#thread li'); if (first) first.dataset.kept = 'yes' })
    // its turn runs from here, so a message written meanwhile goes into that same turn
    check('live: a session working in a turn run from here can be written to', !(await page.locator('#send').isDisabled()) && /your message goes straight in and Claude reads it right away/.test(await text('#bar-note')), await text('#bar-note'))
    await send('also check the totals')
    const both = () => logged().filter(r => r.event === 'message' && r.id === ID.busy)
    const joined = await until(() => (both().length === 2 ? both() : null), 6000)
    check('live: it goes into the running turn at once, not into a queue', Boolean(joined) && joined[0].pid === joined[1].pid && joined[1].text === 'also check the totals' && (await page.locator('#thread li.queued').count()) === 0, JSON.stringify((joined ?? both()).map(r => [r.pid, r.text])))
    const busyFile = path.join(home, '.claude', 'projects', slug(busyDir), `${ID.busy}.jsonl`)
    const oneAnswer = await until(() => (fs.readFileSync(busyFile, 'utf8').includes('Stand-in reply to: TAKES-A-WHILE first job, and to: also check the totals') ? 'ok' : null), 20000)
    const traceBoth = async () => page.evaluate(id => (JSON.parse(localStorage.getItem('fleet-deliveries') ?? '{}')[id] ?? []).map(d => `${d.state}: ${d.trace ?? ''}`), ID.busy)
    const bothDone = await until(async () => { const t = await traceBoth(); return t.length === 2 && t.every(x => x.startsWith('done')) ? t : null }, 15000)
    const rowsKept = await until(async () => page.evaluate(() => { const t = document.getElementById('thread'); return t.textContent.includes('Stand-in reply to: TAKES-A-WHILE first job') && t.querySelector('li')?.dataset.kept === 'yes' ? 'kept' : null }), 15000)
    check('live: a conversation keeps the rows it shows and adds only what is new', Boolean(rowsKept), await page.evaluate(() => `${document.querySelector('#thread li')?.dataset.kept ?? 'first row redrawn'}: ${document.getElementById('thread').textContent.slice(-160)}`))
    check('live: one turn answers both, and both are marked answered', Boolean(oneAnswer) && Boolean(bothDone) && /taken into the running turn/.test(bothDone?.[1] ?? '') && /one turn for 2 messages/.test(bothDone?.[0] ?? ''), JSON.stringify(await traceBoth()))
    await ready()
    check('live: and the session is free again afterwards', !(await page.locator('#stop').isVisible()) && (await page.locator('#thread .typing').count()) === 0)

    // a session working in a window of its own cannot be written into: there the message waits
    let busyReg = fs.readdirSync(path.join(home, '.claude', 'sessions')).map(name => path.join(home, '.claude', 'sessions', name)).find(file => fs.readFileSync(file, 'utf8').includes(ID.busy))
    const setStatus = status => fs.writeFileSync(busyReg, JSON.stringify({ ...JSON.parse(fs.readFileSync(busyReg, 'utf8')), status, statusUpdatedAt: Date.now() }))
    setStatus('busy')
    const elsewhere = await until(async () => ((await page.locator('#stop').isVisible()) && !(await page.locator('#send').isDisabled()) ? 'ok' : null), 20000)
    await send('drop this one')
    check('live: a session working in its own window keeps the message until it has finished, and says so', Boolean(elsewhere) && /tillwork is working\. Your message waits here and is sent the moment it has finished/.test(await text('#bar-note')), await text('#bar-note'))
    await page.locator('#thread li.queued').first().waitFor({ timeout: 5000 }).catch(() => {})
    await page.locator('#thread li.queued', { hasText: 'drop this one' }).locator('button', { hasText: 'Cancel' }).click()
    await send('second thought')
    const heldNote = await until(async () => { const t = (await page.locator('#thread li.queued').allInnerTexts()).join(' | ').replace(/\s+/g, ' '); return /second thought/.test(t) && /Waiting · sent when tillwork has finished/.test(t) && !/drop this one/.test(t) ? t : null }, 5000)
    check('live: a message to it waits, and one cancelled is taken out', Boolean(heldNote) && !logged().some(r => r.event === 'message' && /second thought|drop this one/.test(r.text)), (await page.locator('#thread li.queued').allInnerTexts()).join(' | ').replace(/\s+/g, ' '))
    // Send now asks once more before it ends a turn in another window: one press does nothing yet
    const nowBtn = page.locator('#thread li.queued', { hasText: 'second thought' }).locator('button.now')
    await nowBtn.click()
    const nowAsks = await until(async () => (/Sending now stops that turn and/.test(await text('#bar-note')) && /Stop it there and send/.test(await nowBtn.innerText()) ? 'ok' : null), 5000)
    check('live: Send now for a session at work in its own window asks before it stops that turn', Boolean(nowAsks) && !logged().some(r => r.event === 'message' && r.text === 'second thought'), await text('#bar-note'))
    await page.keyboard.press('Escape')
    await sleep(700)
    const onCard = await until(async () => { const t = await page.locator('.cardwrap', { hasText: 'tillwork' }).first().locator('.card-wait').innerText().catch(() => ''); return /Your message is waiting/.test(t) ? t : null }, 5000)
    check('live: its card says a message is waiting', Boolean(onCard), onCard ?? '')
    await sleep(6000)
    const stillHeld = !logged().some(r => r.event === 'message' && r.text === 'second thought')
    // with demo mode on, your own sessions are still looked after behind it: the waiting message still goes
    const setDemo = async isOn => {
      await page.keyboard.press('Escape').catch(() => {})
      await sleep(300)
      for (let i = 0; i < 3 && !(await page.locator(`[data-demo-pick="${isOn ? 'on' : 'off'}"]`).isVisible().catch(() => false)); i++) {
        if (await page.evaluate(() => document.getElementById('tool').hidden || document.getElementById('f-slack').hidden)) await page.click('[data-tool="slack"]')
        await sleep(700)
      }
      await page.click(`[data-demo-pick="${isOn ? 'on' : 'off'}"]`, { timeout: 10000 })
      const shown = await until(async () => page.evaluate(want => (document.getElementById('src-tag')?.textContent === want ? want : null), isOn ? 'Demo' : 'This computer'), 15000)
      await page.keyboard.press('Escape').catch(() => {})
      await sleep(500)
      return shown
    }
    const demoOn = await setDemo(true)
    setStatus('idle')
    const sentLater = await until(() => (fs.readFileSync(busyFile, 'utf8').includes('Stand-in reply to: second thought') ? 'ok' : null), 45000)
    const demoClean = await page.evaluate(() => ({ tag: document.getElementById('src-tag')?.textContent, real: [...document.querySelectorAll('.cardwrap .card-proj, .side-name')].map(n => n.textContent).filter(t => /tillwork|Tidy the till|launch post/.test(t)), note: document.getElementById('bar-note')?.textContent ?? '' }))
    const demoOff = await setDemo(false)
    const order = logged().filter(r => r.event === 'message' && r.id === ID.busy).map(r => r.text)
    check('live: the waiting message is sent when the session has finished, even with demo mode on, and the cancelled one never', stillHeld && demoOn === 'Demo' && Boolean(sentLater) && JSON.stringify(order) === JSON.stringify(['TAKES-A-WHILE first job', 'also check the totals', 'second thought']), JSON.stringify({ order, demoOn }))
    check('live: meanwhile the demo shows nothing of your own sessions, and turns off again', demoClean.tag === 'Demo' && demoClean.real.length === 0 && !/tillwork/.test(demoClean.note) && demoOff === 'This computer', JSON.stringify({ ...demoClean, demoOff }))
    const waitGone = await until(async () => ((await page.locator('.cardwrap', { hasText: 'tillwork' }).first().locator('.card-wait').isVisible()) ? null : 'gone'), 10000)
    // and pressed twice it ends that turn and sends the message from here
    setStatus('busy')
    await until(async () => ((await page.locator('#stop').isVisible()) && !(await page.locator('#send').isDisabled()) ? 'ok' : null), 20000)
    await openTalk(page.locator('.cardwrap', { hasText: 'tillwork' }).first())
    await until(async () => (/working in its own window/.test(await text('#bar-note')) || /its own window/.test(await page.locator('#bar-note').textContent()) ? 'ok' : null), 15000)
    await send('this one now')
    const urgent = page.locator('#thread li.queued', { hasText: 'this one now' }).locator('button.now')
    const steps = [await text('#bar-note'), String(await urgent.count())]
    await urgent.click({ timeout: 6000 }).catch(error => steps.push(String(error).slice(0, 80)))
    await sleep(500)
    steps.push(await text('#bar-note'))
    await urgent.click({ timeout: 6000 }).catch(error => steps.push(String(error).slice(0, 80)))
    await sleep(300)
    steps.push(await text('#bar-note'))
    const wentNow = await until(() => (fs.readFileSync(busyFile, 'utf8').includes('Stand-in reply to: this one now') ? 'ok' : null), 15000)
    const pidOfBusy = JSON.parse(fs.readFileSync(busyReg, 'utf8')).pid
    const isLeft = !(await until(() => { try { process.kill(pidOfBusy, 0); return null } catch { return 'gone' } }, 5000))
    const noneLeft = await until(async () => ((await page.locator('#thread li.queued').count()) === 0 ? 'ok' : null), 6000)
    check('live: pressed again, it ends that turn and Claude answers here at once', Boolean(wentNow) && !isLeft && Boolean(noneLeft), JSON.stringify({ wentNow, isLeft, steps }).slice(0, 290))
    // opened again in a window of its own, for the checks that follow
    await until(() => { const m = logged().findLast(r => r.event === 'message' && r.id === ID.busy); try { process.kill(m.pid, 0); return null } catch { return 'ok' } }, 20000)
    const again = idle(busyDir)
    register('busy', again, 'cli', 'tillwork')
    busyReg = path.join(home, '.claude', 'sessions', `${again}.json`)
    await until(async () => { const t = await page.locator('.cardwrap', { hasText: 'tillwork' }).first().innerText(); return /terminal/.test(t) ? 'ok' : null }, 20000)
    await page.keyboard.press('Escape')
    await sleep(700)
    check('live: and nothing is left waiting', Boolean(waitGone) && (await page.evaluate(() => localStorage.getItem('fleet-queued'))) === '{}', await page.evaluate(() => localStorage.getItem('fleet-queued')))

    // Pause all: one hook in Claude Code's settings holds every session before its next step while paused, and lets
    // it go on resume. The stand-in does not run hooks, so the hook is run here as Claude Code would run it.
    if (process.platform !== 'win32') {
      const fleetDir = path.join(home, '.claude', 'fleet')
      const settingsFile = path.join(home, '.claude', 'settings.json')
      await page.keyboard.press('Escape').catch(() => {})
      await page.click('#pause-btn')
      await page.locator('#pause-add').click({ timeout: 8000 })
      const pauseOn = await until(() => { try { const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); return (j.hooks?.PreToolUse ?? []).some(g => g.hooks?.some(h => /pause\.sh/.test(h.command) && h.timeout === 43200)) && fs.existsSync(path.join(fleetDir, 'paused')) ? 'ok' : null } catch { return null } }, 10000)
      const label = await text('#pause-btn')
      check('live: Pause all adds its one hook to Claude Code settings, then pauses', Boolean(pauseOn) && /Resume/.test(label), JSON.stringify({ label, settings: fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')).hooks : null }))
      setStatus('busy')
      const hold = spawn('sh', [path.join(fleetDir, 'pause.sh')], { stdio: ['pipe', 'ignore', 'ignore'] })
      let holdExit = null
      hold.on('exit', code => { holdExit = code })
      hold.stdin.end(JSON.stringify({ session_id: ID.busy, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }))
      const marked = await until(() => (fs.existsSync(path.join(fleetDir, 'held', ID.busy)) ? 'ok' : null), 8000)
      const shownPaused = await until(async () => ((await page.locator('.cardwrap', { hasText: 'tillwork' }).first().locator('.card-state').innerText().catch(() => '')).includes('paused') ? 'ok' : null), 20000)
      const safe = await until(async () => (/Safe to close|Pausing \d+ of \d+/.test(await text('#pause-state')) ? 'ok' : null), 10000)
      check('live: a session at its next step waits while paused; its card says paused, and the button says how far pausing is', Boolean(marked) && Boolean(shownPaused) && Boolean(safe) && holdExit === null, JSON.stringify({ marked, shownPaused, safe, holdExit, button: await text('#pause-btn'), status: await text('#pause-state'), card: await page.locator('.cardwrap', { hasText: 'tillwork' }).first().locator('.card-state').innerText().catch(() => '') }))
      await page.click('#pause-btn')
      const released = await until(() => (holdExit === 0 && !fs.existsSync(path.join(fleetDir, 'paused')) && !fs.existsSync(path.join(fleetDir, 'held', ID.busy)) ? 'ok' : null), 10000)
      const buttonBack = await page.evaluate(() => ({ on: document.getElementById('pause-btn').classList.contains('on'), label: document.getElementById('pause-btn').getAttribute('aria-label'), status: document.getElementById('pause-state').hidden }))
      check('live: Resume lets it carry on at once', Boolean(released) && !buttonBack.on && buttonBack.label === 'Pause all sessions' && buttonBack.status, JSON.stringify({ holdExit, buttonBack }))
      setStatus('idle')
      if (holdExit === null) hold.kill()
    }
    // Keep the Mac awake while sessions work: a caffeinate (systemd-inhibit on Linux) that waits on Fleet's own
    // process runs while a session works, and goes when none does
    // only where the command can do it here: a Linux box without a session bus cannot
    const canKeepAwake = process.platform === 'darwin' ? spawnSync('caffeinate', ['-t', '1']).status === 0 : process.platform === 'linux' && spawnSync('systemd-inhibit', ['--what=idle', '--who=probe', '--why=probe', 'true']).status === 0
    if (canKeepAwake) {
      const awakeNow = () => spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout.split('\n').some(l => (process.platform === 'darwin' ? /^caffeinate -d?i -w \d+$/.test(l.trim()) : /systemd-inhibit .*--who=Claude Fleet/.test(l)))
      const wasAwake = awakeNow()
      await page.keyboard.press('Escape').catch(() => {})
      if (await page.evaluate(() => document.getElementById('tool').hidden || document.getElementById('f-slack').hidden)) await page.click('[data-tool="slack"]')
      await sleep(600)
      await page.click('[data-awake-pick="system"]', { timeout: 8000 })
      setStatus('busy')
      const kept = await until(() => (awakeNow() ? 'ok' : null), 25000)
      await page.click('[data-awake-pick=""]', { timeout: 8000 })
      const letGo = await until(() => (!awakeNow() ? 'ok' : null), 15000)
      setStatus('idle')
      await page.keyboard.press('Escape').catch(() => {})
      check('live: Keep awake holds the computer awake while a session works, and lets go when turned off', !wasAwake && Boolean(kept) && Boolean(letGo), JSON.stringify({ wasAwake, kept, letGo }))
    }

    // A session started here on the model and effort picked for it; then another model and effort from the next message
    // on, in the same Claude Code. A model it cannot use holds the message back instead of sending it to another one.
    const engineDir = path.join(home, 'work', 'engine-app')
    fs.mkdirSync(engineDir, { recursive: true })
    await page.keyboard.press('Escape').catch(() => {})
    await sleep(500)
    await page.click('[data-tool="new"]')
    await page.locator('#new-where [data-where="fleet"]').click()
    const defaults = await until(async () => { const o = await optionsOf('#new-model'); return o[0] === 'Sonnet 5.5 (your default)' ? o : null }, 20000)
    const older = await until(async () => (/Opus 5\.6 and Sonnet 5\.6 need Claude Code 2\.1\.354 or newer; yours is 2\.1\.340/.test(await text('#new-update')) ? 'ok' : null), 8000)
    check('live: New session says the default model by version, and when Claude Code is too old for the newest', Boolean(defaults) && Boolean(older), JSON.stringify({ first: (await optionsOf('#new-model'))[0], says: await text('#new-update') }))
    // a project that sets its own model says so
    fs.mkdirSync(path.join(engineDir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(engineDir, '.claude', 'settings.json'), JSON.stringify({ model: 'claude-opus-5' }))
    await page.fill('#new-folder', engineDir)
    const ofProject = await until(async () => ((await optionsOf('#new-model'))[0] === "Opus 5 (this project's default)" ? 'ok' : null), 8000)
    check("live: a project's own model is shown as its default", Boolean(ofProject), JSON.stringify((await optionsOf('#new-model'))[0]))
    await page.selectOption('#new-model', 'opus')
    await page.selectOption('#new-effort', 'high')
    await page.fill('#new-task', 'ENGINE-ONE build the engine')
    await page.click('#new-go')
    const one = await until(() => logged().find(r => r.event === 'message' && String(r.text).startsWith('ENGINE-ONE')), 30000)
    check('live: a session starts here on the model and effort picked', one?.model === 'opus' && one?.effort === 'high', JSON.stringify(one ?? null))
    const engineCard = page.locator('.cardwrap', { hasText: 'engine-app' }).first()
    await until(async () => ((await engineCard.count()) === 1 && /done|needs you/.test(await engineCard.innerText()) ? 'ok' : null), 30000)
    await openTalk(engineCard)
    const canSwitch = await until(async () => ((await text('#target')).includes('engine') && !(await page.locator('#pick-model').isDisabled()) && !(await page.locator('#pick-effort').isDisabled()) ? 'ok' : null), 15000)
    const keptEffort = await page.locator('#pick-effort').inputValue()
    await page.selectOption('#pick-model', 'claude-opus-5')
    await page.selectOption('#pick-effort', 'low')
    await page.fill('#prompt', 'ENGINE-TWO on another model')
    await page.click('#send')
    const two = await until(() => logged().find(r => r.event === 'message' && String(r.text).startsWith('ENGINE-TWO')), 30000)
    const engineSteps = logged().filter(r => r.id === two?.id).map(r => (r.event === 'message' ? String(r.text).slice(0, 10) : `${r.event}:${r.model ?? r.effort ?? ''}`))
    check('live: a session started here can change model and effort, in the same Claude Code, before the next message', Boolean(canSwitch) && keptEffort === 'high' && two?.pid === one?.pid && two?.effort === 'low' && engineSteps.indexOf('set-model:claude-opus-5') >= 0 && engineSteps.indexOf('set-model:claude-opus-5') < engineSteps.indexOf('ENGINE-TWO'), JSON.stringify({ canSwitch, keptEffort, engineSteps, samePid: two?.pid === one?.pid }))
    await until(async () => (!/working/.test(await text('#sheet-title').catch(() => '')) && !(await page.locator('#pick-model').isDisabled()) ? 'ok' : null), 15000)
    await sleep(1500)
    await page.selectOption('#pick-model', 'claude-fable-5-1')
    await page.fill('#prompt', 'ENGINE-THREE on a model not allowed')
    await page.click('#send')
    const heldBack = await until(async () => (/Fable 5\.1 is not one your account can use here\. Pick another model/.test(await text('#thread').catch(() => '')) ? 'ok' : null), 20000)
    check('live: a model the account cannot use holds the message back, and says so', Boolean(heldBack) && !logged().some(r => r.event === 'message' && String(r.text).startsWith('ENGINE-THREE')), (await text('#thread').catch(() => '')).slice(-400))
    await page.keyboard.press('Escape')
    await sleep(600)

    // Claude Code's own updates. A newer one shows as a button at the top, where this app's own update shows; a click
    // runs Claude Code's update command, and the models it brings are there to pick at once.
    const versionFile = path.join(home, '.claude', 'stand-in-version')
    const updates = () => logged().filter(r => r.event === 'update').map(r => r.args.join(' '))
    const claudeBtn = () => page.evaluate(() => { const b = document.getElementById('claude-update'); return b.hidden || getComputedStyle(b).display === 'none' ? '' : `${b.textContent} | ${b.title}` })
    const newer = await until(async () => { const t = await claudeBtn(); return t.startsWith('Update Claude to 2.1.358 |') && /Your Claude Code is 2\.1\.340/.test(t) && /brings Opus 5\.6 and Sonnet 5\.6/.test(t) ? t : null }, 40000)
    check('live: a newer Claude Code shows as an update button at the top, with the models it brings', Boolean(newer), await claudeBtn())
    await page.click('#claude-update')
    const updated = await until(async () => ((await claudeBtn()) === '' && /Claude Code is now 2\.1\.358/.test(await text('#bar-note')) ? 'ok' : null), 30000)
    await page.click('[data-tool="new"]')
    await page.locator('#new-where [data-where="fleet"]').click()
    await page.fill('#new-folder', path.join(home, 'work', 'docs'))
    const brought = await until(async () => { const o = await optionsOf('#new-model'); return o[0] === 'Sonnet 5.6 (your default)' && o.includes('Current: Opus 5.6') ? 'ok' : null }, 20000)
    check('live: one click updates it, and the new models can be picked at once', Boolean(updated) && Boolean(brought) && updates().join() === 'update' && (await page.evaluate(() => document.getElementById('new-update').hidden)), JSON.stringify({ updated, brought, ran: updates(), note: await text('#bar-note'), models: await optionsOf('#new-model') }))
    await page.keyboard.press('Escape')
    await sleep(500)
    // on the slower channel, which is behind the newest models, it moves to the latest one; and one that fails says why
    const settingsPath = path.join(home, '.claude', 'settings.json')
    const settingsWere = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : '{}'
    fs.writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(settingsWere), autoUpdatesChannel: 'stable' }))
    fs.writeFileSync(versionFile, '2.1.340')
    const failFile = path.join(home, '.claude', 'stand-in-no-update')
    fs.writeFileSync(failFile, '')
    await page.click('[data-tool="slack"]')
    await page.click('#claude-check')
    const slow = await until(async () => { const t = await claudeBtn(); return t.startsWith('Update Claude to 2.1.358 |') && /slower channel/.test(t) && /Claude Code 2\.1\.340.*2\.1\.358 is out/.test(await text('#claude-says')) ? 'ok' : null }, 20000)
    await until(async () => ((await text('#claude-check')) === 'Update now' ? 'ok' : null), 8000)
    await page.click('#claude-check')
    const failedNote = await until(async () => { const t = await claudeBtn(); return t.startsWith('Claude did not update |') && /still 2\.1\.340\. Error: Failed to install update: no space left on device/.test(t) ? 'ok' : null }, 30000)
    check('live: Settings says the version, the slower channel is seen, and an update that fails says why', Boolean(slow) && Boolean(failedNote) && updates().at(-1) === 'install latest', JSON.stringify({ slow, failedNote, ran: updates(), btn: await claudeBtn(), says: await text('#claude-says') }))
    // by itself, once that is on and nothing is working
    fs.rmSync(failFile)
    await page.evaluate(() => { const c = document.getElementById('claude-auto'); if (!c.checked) c.click() })
    const autoPref = await page.evaluate(() => localStorage.getItem('fleet-claude-auto'))
    check('live: updating by itself can be turned on', autoPref === '1')
    await page.evaluate(() => document.getElementById('claude-auto').click())
    fs.writeFileSync(versionFile, '2.1.358')
    fs.writeFileSync(settingsPath, settingsWere)
    await page.keyboard.press('Escape')
    await sleep(500)

    // Accounts: the chip at the top says which account sessions use. More are added as codes from claude setup-token,
    // kept out of Fleet's own storage (in the Keychain on a Mac, a private file elsewhere), and a click on one puts its
    // code in Claude Code's settings, where every session reads it. On a Mac this needs a Keychain to write to.
    // Fleet keeps the codes in the login keychain of the home it runs in. The made-up home has none: on GitHub's Mac
    // one is made for it, unlocked, and taken away after (never on your own Mac)
    const kenv = { env: { ...process.env, HOME: home }, timeout: 20000, encoding: 'utf8' }
    const madeKeychain = []
    if (process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true') {
      const kc = path.join(home, 'Library', 'Keychains', 'login.keychain')
      fs.mkdirSync(path.dirname(kc), { recursive: true })
      for (const args of [['create-keychain', '-p', 'fleet-test', kc], ['unlock-keychain', '-p', 'fleet-test', kc], ['set-keychain-settings', kc]]) {
        const got = spawnSync('security', args, kenv)
        madeKeychain.push(`${args[0]}: ${got.status ?? got.error} ${String(got.stderr ?? '').trim().slice(0, 80)}`)
      }
    }
    const kcFile = ['login.keychain-db', 'login.keychain'].map(n => path.join(home, 'Library', 'Keychains', n)).filter(f => fs.existsSync(f)).slice(0, 1)
    const probe = process.platform === 'darwin' ? spawnSync('security', ['add-generic-password', '-U', '-s', 'claude-fleet-probe', '-a', 'probe', '-w', 'x', ...kcFile], kenv) : null
    const keychainHere = process.platform !== 'darwin' || (probe.status === 0 && spawnSync('security', ['delete-generic-password', '-s', 'claude-fleet-probe', '-a', 'probe', ...kcFile], kenv).status === 0)
    if (!keychainHere) console.log(`SKIP  live: accounts, as there is no Keychain to write to here (${String(probe?.stderr || probe?.error || '').trim().slice(0, 200)}; ${madeKeychain.join('; ')}; ${kcFile.join('') || 'no login keychain'})`)
    if (process.platform !== 'win32' && keychainHere) {
      const settingsFile = path.join(home, '.claude', 'settings.json')
      const listFile = path.join(home, '.claude', 'fleet', 'accounts.json')
      const codesFile = path.join(home, '.claude', 'fleet', 'account-codes.json')
      const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
      const chip = () => page.evaluate(() => { const b = document.getElementById('acct-btn'); return b && !b.hidden ? b.textContent : '' })
      const flat = async sel => (await text(sel)).replace(/\s+/g, ' ')
      const storedCode = id => (process.platform === 'darwin'
        ? (spawnSync('security', ['find-generic-password', '-s', 'claude-fleet-accounts', '-a', id, '-w', ...kcFile], kenv).stdout ?? '').trim()
        : readJson(codesFile)?.[id] ?? '')
      await page.keyboard.press('Escape').catch(() => {})
      const signedIn = await until(async () => (/sam/.test(await chip()) ? 'ok' : null), 40000)
      await page.click('#acct-btn')
      const listed = await until(async () => { const t = await flat('#acct-list'); return /sam@example\.com/.test(t) && /In use/.test(t) && /Max plan/.test(t) ? t : null }, 15000)
      // on a Mac, signing in opens Safari unless you pick another browser; elsewhere there is no choice to make
      const picker = await page.evaluate(() => ({ shown: !document.getElementById('acct-browser-row').hidden, on: document.querySelector('#acct-browser [aria-checked="true"]')?.dataset.browserPick ?? '' }))
      const pickerOk = process.platform === 'darwin' ? picker.shown && picker.on === 'safari' : !picker.shown
      check('live: the top bar says which account sessions use, and its panel lists your sign-in as in use', Boolean(signedIn) && Boolean(listed) && pickerOk, JSON.stringify({ chip: await chip(), list: await flat('#acct-list'), picker }))
      // an API key is refused; a code is taken whole, even with the line breaks a terminal puts in it
      const code = `sk-ant-oat01-${'Ab3_9xYz-'.repeat(10)}work`
      await page.click('#acct-add')
      if (process.platform === 'linux') await page.click('#acct-code')
      const told = process.platform === 'linux' ? await until(async () => (/claude setup-token/.test(await text('#acct-out')) ? 'ok' : null), 8000) : 'ok'
      await page.fill('#acct-token', `sk-ant-api03-${'x'.repeat(60)}`)
      await page.fill('#acct-name', 'Work')
      await page.click('#acct-save')
      const refused = await until(async () => (/API key/.test(await text('#acct-out')) ? 'ok' : null), 8000)
      await page.fill('#acct-token', `  ${code.slice(0, 50)}\n   ${code.slice(50)}\n`)
      await page.click('#acct-save')
      const saved = await until(async () => ((readJson(listFile)?.list ?? []).length === 1 && /Work/.test(await flat('#acct-list')) ? 'ok' : null), 20000)
      const id = readJson(listFile)?.list?.[0]?.id ?? ''
      const codeMode = process.platform === 'linux' && fs.existsSync(codesFile) ? fs.statSync(codesFile).mode & 0o777 : 0o600
      const inPage = await page.evaluate(c => Object.keys(localStorage).some(k => (localStorage.getItem(k) ?? '').includes(c)), code.slice(13, 50))
      const inList = fs.readFileSync(listFile, 'utf8').includes(code.slice(13, 50))
      check('live: an account is added from its code and kept out of Fleet\'s own storage; an API key is refused', Boolean(told) && Boolean(refused) && Boolean(saved) && storedCode(id) === code && codeMode === 0o600 && !inPage && !inList && (await page.inputValue('#acct-token')) === '',
        JSON.stringify({ told, refused, saved, stored: storedCode(id).slice(-6), codeMode: codeMode.toString(8), inPage, inList, out: await text('#acct-out') }))
      // a click on it: the code goes in Claude Code's settings, which only you can read, and the rest of them stay
      const hadHooks = JSON.stringify(readJson(settingsFile)?.hooks ?? null)
      await page.locator('.acct-pick', { hasText: 'Work' }).click()
      const used = await until(() => (readJson(settingsFile)?.env?.CLAUDE_CODE_OAUTH_TOKEN === code ? 'ok' : null), 15000)
      const settingsMode = fs.statSync(settingsFile).mode & 0o777
      const chipWork = await until(async () => (/Work/.test(await chip()) ? 'ok' : null), 15000)
      // the plan meter is read again, and Claude Code, reading its settings, reads it for that account
      const meterRead = await until(() => (logged().some(r => r.event === 'usage' && r.config === '' && r.code === 'work') ? 'ok' : null), 30000)
      check('live: a click on an account puts its code in Claude Code settings, only for you to read, keeps the rest, and the meter follows', Boolean(used) && settingsMode === 0o600 && Boolean(chipWork) && Boolean(meterRead) && JSON.stringify(readJson(settingsFile)?.hooks ?? null) === hadHooks,
        JSON.stringify({ used, mode: settingsMode.toString(8), chipWork, meterRead, chip: await chip() }))
      // each account's own numbers, side by side
      await page.click('#acct-again')
      const both = await until(async () => { const t = await flat('#acct-list'); return /sam@example\.com.*Session 41% · Week 87%/.test(t) && /Work.*Session 12% · Week 30%/.test(t) ? t : null }, 40000)
      check("live: the panel shows how much of each account's plan is used", Boolean(both), await flat('#acct-list'))
      // back to your own sign-in in one click; Remove takes two
      await page.locator('.acct-pick', { hasText: 'sam@example.com' }).click()
      const back = await until(() => { const j = readJson(settingsFile); return j && j.env?.CLAUDE_CODE_OAUTH_TOKEN === undefined ? 'ok' : null }, 15000)
      const chipBack = await until(async () => (/sam/.test(await chip()) ? 'ok' : null), 15000)
      await page.locator('.acct-row', { hasText: 'Work' }).locator('.acct-x').click()
      const stillThere = (readJson(listFile)?.list ?? []).length === 1
      await page.locator('.acct-row', { hasText: 'Work' }).locator('.acct-x').click()
      const gone = await until(() => ((readJson(listFile)?.list ?? []).length === 0 && storedCode(id) === '' ? 'ok' : null), 15000)
      check('live: back to your own sign-in in one click, and a saved account is removed in two', Boolean(back) && Boolean(chipBack) && stillThere && Boolean(gone), JSON.stringify({ back, chipBack, stillThere, gone, list: await flat('#acct-list') }))
      // signed in to another account in Terminal: the one before stays in the list, to sign in to again with a click
      // (its email filled in), or to forget
      const signInAs = (email, plan) => {
        fs.writeFileSync(loginFile, JSON.stringify({ email, plan }))
        fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email } }))
      }
      signInAs('alex@example.com', 'pro')
      await page.click('#acct-again')
      const both2 = await until(async () => { const t = await flat('#acct-list'); return /alex@example\.com Your sign-in · Pro plan.*In use/.test(t) && /sam@example\.com Signed in here before · Max plan · click to sign in again Sign in/.test(t) ? t : null }, 20000)
      const chipAlex = /alex/.test(await chip())
      let asked2 = 'ok'
      if (process.platform === 'linux') {
        await page.locator('.acct-pick', { hasText: 'sam@example.com' }).click()
        asked2 = await until(async () => (/claude auth login --email sam@example\.com/.test(await text('#acct-out')) ? 'ok' : null), 8000)
      }
      await page.locator('.acct-row', { hasText: 'sam@example.com' }).locator('.acct-x').click()
      await page.locator('.acct-row', { hasText: 'sam@example.com' }).locator('.acct-x').click()
      const forgot = await until(async () => (!/sam@example\.com/.test(await flat('#acct-list')) && !JSON.stringify(readJson(listFile)?.seen ?? []).includes('sam@') ? 'ok' : null), 10000)
      check('live: another sign-in leaves the account before it in the list, to sign in to again with a click, or forget', Boolean(both2) && chipAlex && Boolean(asked2) && Boolean(forgot),
        JSON.stringify({ both2: Boolean(both2), chipAlex, asked2, forgot, list: await flat('#acct-list'), out: await text('#acct-out') }))
      signInAs('sam@example.com', 'max')
      await page.click('#acct-again')
      await until(async () => (/sam/.test(await chip()) ? 'ok' : null), 20000)
      // Sign out asks first, then signs Claude Code out
      await page.click('#acct-logout')
      const asked = await page.locator('#acct-sure').isVisible()
      await page.click('#acct-logout-go')
      const out = await until(async () => (!fs.existsSync(loginFile) && /Signed out/.test(await chip()) ? 'ok' : null), 20000)
      check('live: Sign out asks first, then signs Claude Code out, and the top bar says so', asked && Boolean(out) && logged().some(r => r.event === 'auth-logout'), JSON.stringify({ asked, out, chip: await chip() }))
      fs.writeFileSync(loginFile, JSON.stringify({ email: 'sam@example.com', plan: 'max' }))
      await page.keyboard.press('Escape').catch(() => {})
      await page.click('#acct-again').catch(() => {})
      await sleep(1500)

      // Two tabs, two accounts: the second has a settings folder of its own, with its own sign-in, sessions and usage.
      // What is started and written in a tab goes to that account, and nothing of one shows in the other.
      const personal = path.join(home, '.claude-personal')
      const hadSettings = fs.readFileSync(settingsFile, 'utf8')
      fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(hadSettings), permissions: { allow: ['Bash(ls:*)'], additionalDirectories: ['/work-only'] }, env: { ...(JSON.parse(hadSettings).env ?? {}), WORK_KEY: 'x' } }))
      const signedOutFirst = process.platform === 'linux'
      const signInPersonal = () => { fs.mkdirSync(personal, { recursive: true }); fs.writeFileSync(path.join(personal, 'stand-in-login.json'), JSON.stringify({ email: 'sam@home.example', plan: 'pro' })) }
      // on a Mac the sign-in opens a real Terminal window, so there the folder is signed in beforehand
      if (!signedOutFirst) signInPersonal()
      if (await page.locator('#acct-pop').isHidden()) await page.click('#acct-btn')
      await page.click('#acct-two')
      await page.click('#space-save')
      const tabsNow = () => page.evaluate(() => [...document.querySelectorAll('#spaces .space-tab')].map(b => `${b.textContent.trim()}${b.classList.contains('on') ? '*' : ''}`).join(' '))
      const cardsNow = () => page.evaluate(() => [...document.querySelectorAll('.cardwrap .card-proj')].map(e => e.textContent.trim()))
      const made = await until(async () => ((await tabsNow()) === 'Work Personal*' && (await cardsNow()).length === 0 ? 'ok' : null), 15000)
      let toldOut = 'ok'
      if (signedOutFirst) {
        toldOut = await until(async () => (/CLAUDE_CONFIG_DIR='.*\.claude-personal' claude auth login/.test(await text('#acct-out')) && /Personal is not signed in/.test(await text('#src-note')) ? 'ok' : null), 8000)
        signInPersonal()
      }
      const inAs = await until(async () => (/Personal is signed in as sam@home\.example/.test(await text('#acct-out')) ? 'ok' : null), 20000)
      const ownUsage = await until(async () => { const t = await page.locator('#usage-btn').getAttribute('title'); return /9%.*17%/.test(t) ? t : null }, 25000)
      check('live: Work and Personal tabs: the second is empty, signs in by itself and shows its own usage', Boolean(made) && Boolean(toldOut) && Boolean(inAs) && Boolean(ownUsage),
        JSON.stringify({ made, toldOut, inAs, tabs: await tabsNow(), out: await text('#acct-out'), usage: await page.locator('#usage-btn').getAttribute('title') }))
      const itsSettings = readJson(path.join(personal, 'settings.json'))
      check('live: nothing of the first account goes along but what Claude may do without asking', JSON.stringify(itsSettings?.permissions) === JSON.stringify({ allow: ['Bash(ls:*)'] }) && itsSettings.env === undefined && !/WORK_KEY|work-only|sk-ant/.test(JSON.stringify(itsSettings)) && (fs.statSync(personal).mode & 0o777) === 0o700, JSON.stringify(itsSettings))
      await page.keyboard.press('Escape')
      if (await page.locator('#acct-pop').isVisible()) await page.click('#acct-btn')
      const gardenDir = path.join(home, 'home', 'garden')
      fs.mkdirSync(gardenDir, { recursive: true })
      await page.click('[data-tool="new"]')
      await sleep(600)
      const offered = await page.evaluate(() => [...document.querySelectorAll('#new-where button')].filter(b => !b.hidden).map(b => b.dataset.where).join(' '))
      const titled = await text('#tool-h')
      await page.locator('#new-where [data-where="fleet"]').click()
      await page.fill('#new-folder', gardenDir)
      await page.fill('#new-task', 'Plan the garden beds')
      await page.click('#new-go')
      const itsCard = await until(async () => { const c = await cardsNow(); return c.length === 1 && /garden/i.test(c[0]) ? 'ok' : null }, 30000)
      const went = logged().find(r => r.event === 'message' && r.text === 'Plan the garden beds')
      check('live: a session started in the Personal tab runs as that account; VS Code is not offered there', Boolean(itsCard) && went?.config === personal && offered === 'fleet terminal' && titled === 'Start a session in Personal', JSON.stringify({ itsCard, config: went?.config, offered, titled, cards: await cardsNow() }))
      const askedAs = await until(() => logged().find(r => r.event === 'ask' && r.isSummary && r.config === personal) ?? null, 40000)
      check('live: its summary is written through its own account', Boolean(askedAs), JSON.stringify(logged().filter(r => r.event === 'ask').slice(-3).map(r => r.config)))
      await page.fill('#prompt', 'a private draft')
      await page.click('[data-space=""]')
      await sleep(1200)
      const workView = { tabs: await tabsNow(), cards: await cardsNow(), box: await page.inputValue('#prompt'), usage: await page.locator('#usage-btn').getAttribute('title') }
      check('live: the Work tab shows none of it, not even what was being written', workView.tabs === 'Work* Personal' && workView.cards.length > 1 && !workView.cards.some(c => /garden/i.test(c)) && workView.box === '' && /41%/.test(workView.usage), JSON.stringify(workView))
      await page.click('[data-space="personal"]')
      await sleep(900)
      const draftBack = await page.inputValue('#prompt')
      await page.fill('#prompt', '')
      await page.locator('.cardwrap .card').first().click()
      await ready()
      await send('TAKES-A-WHILE water the beds')
      await page.click('[data-space=""]')
      const dotted = await until(async () => ((await page.locator('[data-space="personal"] .space-dot').count()) === 1 ? 'ok' : null), 10000)
      const answeredThere = await until(() => { const dirs = path.join(personal, 'projects', slug(gardenDir)); return fs.readdirSync(dirs).some(f => fs.readFileSync(path.join(dirs, f), 'utf8').includes('Stand-in reply to: TAKES-A-WHILE water')) ? 'ok' : null }, 25000)
      check('live: the other tab works on while it is out of sight, and says so with a dot', draftBack === 'a private draft' && Boolean(dotted) && Boolean(answeredThere), JSON.stringify({ draftBack, dotted, answeredThere }))
      // a chat that is not open anywhere goes to the other account
      transcript('mover', 'Sort the family photos', 'Sorted by year.', 'photos')
      const moverFile = path.join(home, '.claude', 'projects', slug(path.join(home, 'work', 'photos')), `${ID.mover}.jsonl`)
      await page.evaluate(([id, file]) => { const had = JSON.parse(localStorage.getItem('fleet-remembered') ?? '[]'); localStorage.setItem('fleet-remembered', JSON.stringify([...had, [id, file]])); localStorage.setItem('fleet-multi-kept', JSON.stringify([...JSON.parse(localStorage.getItem('fleet-multi-kept') ?? '[]'), id])) }, [ID.mover, moverFile])
      await page.reload()
      const mover = page.locator('.cardwrap', { hasText: 'Sort the family photos' })
      await mover.first().waitFor({ timeout: 30000 }).catch(() => {})
      await openTalk(mover.first())
      await until(async () => (!(await page.locator('#m-move').isDisabled()) ? 'ok' : null), 20000)
      await page.click('#m-move')
      const movedFile = moverFile.replace(`${path.sep}.claude${path.sep}`, `${path.sep}.claude-personal${path.sep}`)
      const movedOver = await until(async () => (!fs.existsSync(moverFile) && fs.existsSync(movedFile) && !(await cardsNow()).some(c => /family photos/i.test(c)) ? 'ok' : null), 12000)
      await page.click('[data-space="personal"]')
      const isThere = await until(async () => ((await cardsNow()).some(c => /family photos/i.test(c)) ? 'ok' : null), 15000)
      await mover.first().locator('.card').click()
      await ready()
      await send('and by place')
      const wentOn = await until(() => logged().find(r => r.event === 'message' && r.text === 'and by place') ?? null, 15000)
      check('live: a closed chat moves to the other tab and carries on there', Boolean(movedOver) && Boolean(isThere) && wentOn?.config === personal && wentOn.isResume === true, JSON.stringify({ movedOver, isThere, wentOn, note: await text('#bar-note') }))
      await ready()
      await page.click('#acct-btn')
      await page.locator('[data-drop-tab]').click()
      await page.locator('[data-drop-tab]').click()
      const oneAgain = await until(async () => ((await page.locator('#spaces').isHidden()) && (await cardsNow()).length > 1 && !(await cardsNow()).some(c => /garden|family photos/i.test(c)) ? 'ok' : null), 12000)
      await sleep(7000)
      check('live: removing the tab takes its chats off the screen and leaves them on the computer', Boolean(oneAgain) && fs.existsSync(movedFile) && !(await cardsNow()).some(c => /garden|family photos/i.test(c)), JSON.stringify({ oneAgain, cards: await cardsNow() }))
      fs.writeFileSync(settingsFile, hadSettings)
      await page.keyboard.press('Escape').catch(() => {})
      if (await page.locator('#acct-pop').isVisible()) await page.click('#acct-btn')
    }
    if (madeKeychain.length > 0 && kcFile.length > 0) spawnSync('security', ['delete-keychain', kcFile[0]], kenv)

    // modes: the one picked is the one the turn runs in; left alone, the session keeps its own
    await pick('Tidy the till code')
    await ready()
    const modeOf = words => logged().find(r => r.event === 'message' && r.text === words)
    await page.selectOption('#pick-mode', 'plan')
    await send('plan the next step')
    await until(() => modeOf('plan the next step'), 15000)
    await ready()
    await page.selectOption('#pick-mode', 'default')
    await send('ask me first')
    await until(() => modeOf('ask me first'), 15000)
    check('live: a message runs in the mode picked for it', modeOf('plan the next step')?.mode === 'plan' && modeOf('ask me first')?.mode === 'default', JSON.stringify([modeOf('plan the next step')?.mode, modeOf('ask me first')?.mode]))
    await ready()
    await page.selectOption('#pick-mode', 'plan')
    await send('plan again')
    await until(() => modeOf('plan again'), 15000)
    await ready()
    await page.selectOption('#pick-mode', '')
    const ownLabel = await until(async () => { const t = (await page.locator('#pick-mode option').first().innerText()); return t === "Plan (session's mode)" ? t : null }, 15000)
    await send('carry on')
    await until(() => modeOf('carry on'), 15000)
    await openTalk(page.locator('.cardwrap', { hasText: 'tillwork' }).first())
    const shownMode = await until(async () => ((await text('#m-mode')) === 'Plan' ? 'Plan' : null), 8000)
    check("live: left alone, a session keeps its own mode, which is shown", Boolean(ownLabel) && modeOf('carry on')?.mode === 'plan' && Boolean(shownMode), JSON.stringify([ownLabel, modeOf('carry on')?.mode, await text('#m-mode')]))
    await page.keyboard.press('Escape')
    await sleep(700)

    // A resumed session can have a turn of its own to finish first, such as the news that a background task ended.
    // That turn's result is not the message's: the message is answered after it, and must not be cut off.
    const otherDir = transcript('other', 'OTHER-TURN-FIRST watch the rollout', 'Watching the rollout.', 'rollout')
    register('other', idle(otherDir), 'cli', 'rollout')
    await page.locator('.cardwrap', { hasText: 'rollout' }).first().waitFor({ timeout: 30000 })
    await pick('watch the rollout')
    await ready()
    await send('published')
    const otherFile = path.join(home, '.claude', 'projects', slug(otherDir), `${ID.other}.jsonl`)
    const answered = await until(() => (fs.readFileSync(otherFile, 'utf8').includes('Stand-in reply to: published') ? 'ok' : null), 25000)
    check('live: a message is answered even when the session first ends a turn of its own', Boolean(answered), fs.readFileSync(otherFile, 'utf8').split('\n').slice(-3).join(' ').slice(0, 300))
    const traceOf = async words => page.evaluate(said => Object.values(JSON.parse(localStorage.getItem('fleet-deliveries') ?? '{}')).flat().filter(d => d.text === said).map(d => `${d.state}: ${d.trace ?? ''}`), words)
    const otherTrace = await until(async () => { const t = await traceOf('published'); return t.length === 1 && t[0].startsWith('done') ? t[0] : null }, 15000)
    check('live: and what was seen is kept for the report', /result of another turn/.test(otherTrace ?? '') && /taken up/.test(otherTrace ?? '') && /result, 1 step/.test(otherTrace ?? ''), JSON.stringify(await traceOf('published')))
    // the same words sent again are a second message, with a note of its own
    await ready()
    await sleep(1200)
    await send('published')
    await until(() => ((fs.readFileSync(otherFile, 'utf8').match(/Stand-in reply to: published/g) ?? []).length === 2 ? 'ok' : null), 25000)
    await openTalk(page.locator('.cardwrap', { hasText: 'rollout' }).first())
    const twice = await until(async () => { const notes = await page.locator('#thread li.you').evaluateAll(items => items.filter(li => li.innerText.includes('published')).map(li => li.innerText.replace(/\s+/g, ' '))); return notes.length === 2 && notes.every(n => /Sent from Fleet/.test(n) && !/without Claude writing a reply/.test(n)) ? notes : null }, 20000)
    const small = await page.evaluate(() => [...document.querySelectorAll('#thread li.you')].filter(li => li.innerText.includes('published')).map(li => ({ wide: Math.round(li.querySelector('.bubble').getBoundingClientRect().width), note: li.querySelector('.sent-how')?.textContent ?? '', isWarn: Boolean(li.querySelector('.sent-how.warn')), tip: li.querySelector('.sent-how')?.title ?? '' })))
    check('live: a one-word message is a small bubble with one quiet line under it', small.length === 2 && small.every(m => m.wide < 140 && m.note === 'Sent from Fleet' && !m.isWarn && /^Sent from Fleet at .+ as a separate turn\.$/.test(m.tip)), JSON.stringify(small))
    check('live: the same words sent twice are two messages, each answered', Boolean(twice), (await text('#thread')).replace(/\s+/g, ' ').slice(-400))
    await page.evaluate(() => { document.getElementById('report-text').textContent = ''; document.getElementById('report-go').click() })
    const report2 = (await until(async () => { const t = await page.evaluate(() => document.getElementById('report-text').textContent); return t.includes('Last messages sent from here:') ? t : null }, 30000)) ?? ''
    check('live: the report lists the last sends without their words', /Last messages sent from here:/.test(report2) && /result of another turn/.test(report2) && !/published/.test(report2.split('Last messages sent from here:')[1] ?? 'published'), (report2.split('Last messages sent from here:')[1] ?? '').slice(0, 300))
    await page.keyboard.press('Escape')
    await sleep(700)
    // a Claude Code from before results named their message: the first result ends the message, as it always did
    await pick('Write the launch post')
    await ready()
    await send('OLD-CLI hello')
    const oldDone = await until(async () => { const t = await traceOf('OLD-CLI hello'); return t.length === 1 && t[0].startsWith('done') ? t[0] : null }, 20000)
    check('live: an older Claude Code that names nothing still works', Boolean(oldDone) && /result, 1 step/.test(oldDone ?? '') && !/another turn|taken up/.test(oldDone ?? ''), JSON.stringify(await traceOf('OLD-CLI hello')))

    // names: a nudge never names a session, and Claude's short title is used when there is one
    const nudgeDir = path.join(home, 'work', 'letters')
    fs.mkdirSync(nudgeDir, { recursive: true })
    const nudgeFile = path.join(home, '.claude', 'projects', slug(nudgeDir), `${ID.nudge}.jsonl`)
    fs.mkdirSync(path.dirname(nudgeFile), { recursive: true })
    fs.writeFileSync(nudgeFile, [
      { type: 'user', message: { role: 'user', content: 'Plan the autumn newsletter' } },
      { type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Here is a first outline.' }] } },
      { type: 'user', message: { role: 'user', content: 'go on.' } },
      { type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The outline is filled in.' }] } },
    ].map((row, i) => JSON.stringify({ parentUuid: i === 0 ? null : `n-${i - 1}`, isSidechain: false, cwd: nudgeDir, sessionId: ID.nudge, ...row, uuid: `n-${i}`, timestamp: new Date().toISOString() })).join('\n') + '\n')
    register('nudge', idle(nudgeDir), 'cli', 'letters')
    // a session with nothing in it that can be read comes first: it is passed over, and the others still get a summary
    const bareDir = transcript('bare', 'Nothing here can be read', 'Nor here.', 'bare-app')
    fs.writeFileSync(path.join(home, '.claude', 'projects', slug(bareDir), `${ID.bare}.jsonl`), `${JSON.stringify({ type: 'file-history-snapshot', messageId: 'b-1', snapshot: {} })}\n`)
    register('bare', idle(bareDir), 'cli', 'bare-app')
    await page.locator('.cardwrap', { hasText: 'bare-app' }).first().waitFor({ timeout: 30000 })
    await sleep(6000)
    transcript('named', 'NAME-ME sort out the banner', 'Sorted.', 'banners')
    register('named', idle(path.join(home, 'work', 'banners')), 'cli', 'banners')
    const nameOn = async project => page.locator('.cardwrap', { hasText: project }).locator('.card-proj').first().innerText().catch(() => '')
    const nudgeName = await until(async () => ((await nameOn('letters')) === 'Plan the autumn newsletter' ? 'ok' : null), 30000)
    check('live: a session is named after what was first asked, not a later "go on."', Boolean(nudgeName), await nameOn('letters'))
    // the summary at the top calls a session by the same name as its card, even with no title of its own
    await page.locator('.cardwrap', { hasText: 'letters' }).first().hover().catch(() => {})
    const heroName = await until(async () => ((await text('#hero-title')).replace(/\s+/g, ' ').trim() === 'Plan the autumn newsletter' ? 'ok' : null), 8000)
    check('live: the summary at the top names a session as its card does', Boolean(heroName), await text('#hero-title'))
    const placeLines = await page.evaluate(() => [...document.querySelectorAll('.card-branch .kind')].map(k => ({ text: k.textContent, tall: k.getBoundingClientRect().height / parseFloat(getComputedStyle(k).fontSize) })))
    check('live: where a session runs and its model stay on one line on each card', placeLines.length > 0 && placeLines.every(k => k.tall < 2), JSON.stringify(placeLines.slice(0, 4)))
    const aiName = await until(async () => ((await nameOn('banners')) === 'Spring sale banner plan' ? 'ok' : null), 60000)
    check("live: Claude's short title names a session when there is one", Boolean(aiName), await nameOn('banners'))

    // what came of each message survives the app reloading
    await page.reload()
    await page.waitForSelector('.cardwrap', { timeout: 20000 })
    await sleep(3500)
    await openTalk(page.locator('.cardwrap', { hasText: 'Write the launch post' }).first())
    const kept = await until(async () => /without Claude writing a reply/.test(await text('#thread')), 15000)
    check('live: what came of a message still shows after the app reloads', Boolean(kept), (await text('#thread')).slice(-200))
    await page.keyboard.press('Escape')
    await sleep(700)

    // the report
    await page.click('[data-tool="doctor"]')
    await page.click('#report-go')
    const report = await until(async () => { const t = await page.locator('#report-text').innerText(); return t.includes('What went wrong') ? t : null }, 30000)
    check('live: the report carries versions, sessions and the failed send', Boolean(report) && report.includes(`App: ${version}`) && /Claude Code: \d+\.\d+\.\d+ \(Claude Code\)/.test(report) && /send.*could not find this conversation/.test(report) && report.includes('cannot be reached') && report.includes('Sessions kept from earlier looks'), (report ?? '').slice(-400))
    check('live: the report holds no message text', Boolean(report) && !report.includes('Please check this picture') && !report.includes('carry on'))
    // one look at the sessions shares one list of the computer's processes, however many sessions there are
    // (the first look after a reload reads everything, so the four that count come after it)
    await sleep(12000)
    await until(async () => ((await page.evaluate(() => globalThis.fleetScans.length)) >= 6 ? 'ok' : null), 40000)
    const looks = await page.evaluate(() => globalThis.fleetScans.slice(-4))
    check('live: reading many sessions does not list the processes once for each', looks.length === 4 && looks.every(x => x.sessions >= 12 && (x.by.ps ?? 0) <= 8 && x.runs <= 20), JSON.stringify(looks))
    check('live: the report says how long reading the sessions takes', /Reading the sessions: \d+ ms usually, \d+ ms at most/.test(report ?? ''), (report ?? '').split('\n').find(l => l.startsWith('Reading the sessions')) ?? 'not in the report')
    check('live: no page errors', errors.length === 0, errors.join(' // '))
    // Demo mode switches in place: made-up sessions only, and back to yours with the switch
    await page.keyboard.press('Escape').catch(() => {})
    await sleep(500)
    // open Slack and alerts, where the switch is, unless it is open already (its button would close it)
    for (let i = 0; i < 3 && !(await page.locator('[data-demo-pick="on"]').isVisible().catch(() => false)); i++) {
      if (await page.evaluate(() => document.getElementById('tool').hidden || document.getElementById('f-slack').hidden)) await page.click('[data-tool="slack"]')
      await sleep(700)
    }
    const demoSwitch = await page.evaluate(() => { const b = document.querySelector('[data-demo-pick="on"]'); const r = b.getBoundingClientRect(); return { box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], hidden: b.closest('[hidden]')?.id ?? null, row: document.getElementById('demo-row').hidden, tool: [...document.querySelectorAll('#tools button.on')].map(x => x.textContent).join(','), sheet: document.getElementById('sheet').hidden ? 'closed' : 'open' } })
    if (!(await page.locator('[data-demo-pick="on"]').isVisible().catch(() => false))) console.log(`DEMO SWITCH NOT SHOWN ${JSON.stringify(demoSwitch)}`)
    await page.click('[data-demo-pick="on"]', { timeout: 10000 })
    const demoShown = await until(async () => page.evaluate(() => {
      const names = [...document.querySelectorAll('.cardwrap .card-proj')].map(n => n.textContent)
      return document.getElementById('src-tag')?.textContent === 'Demo' && names.includes('Fix rounding in checkout totals') ? { names, tag: 'Demo' } : null
    }).catch(() => null), 15000)
    check('live: demo mode shows only made-up sessions', Boolean(demoShown) && !demoShown.names.some(n => /Tidy the till|launch post|install guide/.test(n)), JSON.stringify(demoShown))
    await page.click('[data-demo-pick="off"]')
    const realAgain = await until(async () => page.evaluate(() => (document.getElementById('src-tag')?.textContent === 'This computer' && [...document.querySelectorAll('.cardwrap .card-proj')].some(n => !/Fix rounding in checkout totals|Write the webhooks guide/.test(n.textContent)) ? 'back' : null)).catch(() => null), 30000)
    check('live: turning demo mode off brings your sessions back, with no restart', Boolean(realAgain))
    await browser.close()
  } finally {
    stop()
  }
}

// The two small shells that let a session outlive the window, tried on this system by themselves: with a stand-in that
// only waits for its input to end, and on a build machine with the real Claude Code, which needs no sign-in for this.
const outlives = async () => {
  const page = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8')
  const script = name => new Function(`return ${new RegExp(`const ${name} = (\`[\\s\\S]*?\\n\`)`).exec(page)[1]}`)()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-keep-')))
  fs.writeFileSync(path.join(dir, 'run.sh'), script('KEEP_SCRIPT'))
  fs.writeFileSync(path.join(dir, 'hold.sh'), script('HOLD_SCRIPT'))
  fs.writeFileSync(path.join(dir, 'waits.js'), "process.stdin.on('data', d => console.log('got ' + d)); process.stdin.on('end', () => { console.log('end'); process.exit(0) })")
  const isAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  const one = async (label, cmd, say) => {
    const at = path.join(dir, label)
    fs.writeFileSync(path.join(dir, 'alive'), String(Math.floor(Date.now() / 1000)))
    const pid = Number(spawnSync('sh', [path.join(dir, 'run.sh'), at, path.join(dir, 'alive'), path.join(dir, 'hold.sh'), ...cmd], { cwd: dir, env: { ...process.env, HOME: dir }, encoding: 'utf8', timeout: 20000 }).stdout.trim())
    const read = file => { try { return fs.readFileSync(path.join(at, file), 'utf8') } catch { return '' } }
    spawnSync('sh', ['-c', 'cat > "$1/in"', 'sh', at], { input: `${say}\n`, timeout: 15000 })
    const heard = await until(() => (read('out').length > 0 ? 'ok' : null), 30000)
    const shown = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim().slice(0, 120)
    const stayed = isAlive(pid)
    const hold = Number(read('hold').trim())
    const t = Date.now()
    try { process.kill(hold, 'SIGKILL') } catch { /* gone */ }
    const ended = await until(() => (read('code') !== '' ? 'ok' : null), 9000)
    const ms = Date.now() - t
    const left = spawnSync('sh', ['-c', `ps -axo pid,ppid,args | grep '${dir}' | grep -v grep | cut -c1-150; command -v lsof > /dev/null && lsof '${at}/in' 2>/dev/null`], { encoding: 'utf8' }).stdout
    if (!ended) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    return { ok: pid > 1 && Boolean(heard) && stayed && Boolean(ended), pid, hold, heard, stayed, ended, ms, code: read('code').trim(), shown, out: read('out').slice(0, 90), err: read('err').slice(0, 200), left: ended ? '' : left }
  }
  const plain = await one('plain', [process.execPath, path.join(dir, 'waits.js')], 'hello')
  console.log(`NOTE  ${JSON.stringify(plain)}`)
  check('a session runs on its own, hears what is written to it, and ends when its input does', plain.ok, `${plain.ms} ms`)
  if (process.env.CI) {
    const got = spawnSync('npm', ['install', '--prefix', path.join(dir, 'cc'), '--no-audit', '--no-fund', '@anthropic-ai/claude-code'], { encoding: 'utf8', timeout: 240000 })
    const bin = path.join(dir, 'cc', 'node_modules', '.bin', 'claude')
    if (!fs.existsSync(bin)) console.log(`NOTE  the real Claude Code could not be fetched: ${String(got.stderr).slice(0, 200)}`)
    else {
      const real = await one('real', [bin, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages', '--permission-prompt-tool', 'stdio'], JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } }))
      console.log(`NOTE  ${JSON.stringify(real)}`)
      check('and so does the real Claude Code', real.ok, `${real.ms} ms, listed as "${real.shown}"`)
    }
  }
  fs.rmSync(dir, { recursive: true, force: true })
}

// the same piece of work, timed in several places; the last time with Fleet closed
const speeds = []
let speedAlone = null
// The gate runner by itself, on this system's own shell and tools: what watches it is killed, the runner is killed, the
// computer sleeps (every process of the gate is held still for half a minute), and the connection goes.
const gatesGoOn = async () => {
  const page = fs.readFileSync(path.join(appDir, 'index.html'), 'utf8')
  const script = name => new Function(`return ${new RegExp(`const ${name} = (\`[\\s\\S]*?\\n\`)`).exec(page)[1]}`)()
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-gate-')))
  const gateSh = path.join(dir, 'fleet', 'gate.sh')
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(path.dirname(gateSh)); fs.mkdirSync(bin)
  fs.writeFileSync(gateSh, script('GATE_SCRIPT'))
  // the ways out of this computer, which a file turns off
  const off = path.join(dir, 'offline')
  for (const [name, does] of [['curl', `[ ! -e '${off}' ]`], ['route', `[ -e '${off}' ] || echo 'interface: en0'`], ['ip', `[ -e '${off}' ] || echo 'default via 10.0.0.1'`]]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${does}\n`, { mode: 0o755 })
  const place = (name, steps) => {
    const cwd = path.join(dir, name)
    fs.mkdirSync(cwd)
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'a\n')
    spawnSync('sh', ['-c', 'git init -q . && git add -A && git -c user.name=t -c user.email=t@t commit -qm a'], { cwd })
    const file = path.join(dir, `${name}.txt`)
    fs.writeFileSync(file, steps)
    const go = (...args) => {
      const child = spawn('bash', [gateSh, ...args, file], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CLAUDE_CODE_SESSION_ID: name } })
      const run = { child, out: '', code: null }
      child.stdout.on('data', d => { run.out += d }); child.stderr.on('data', d => { run.out += d })
      run.ends = new Promise(done => child.on('close', code => { run.code = code; done(run) }))
      return run
    }
    const own = () => { for (const n of fs.existsSync(path.join(dir, 'fleet', 'gates')) ? fs.readdirSync(path.join(dir, 'fleet', 'gates')) : []) { const d = path.join(dir, 'fleet', 'gates', n); try { if (fs.readFileSync(path.join(d, 'file'), 'utf8') === file) return f => { try { return fs.readFileSync(path.join(d, f), 'utf8').trim() } catch { return '' } } } catch { /* not a gate */ } } return () => '' }
    return { cwd, go, read: f => own()(f) }
  }
  const trace = path.join(dir, 'trace')
  const traced = () => { try { return fs.readFileSync(trace, 'utf8').trim().split('\n').join(' ') } catch { return '' } }
  const inTime = (run, ms) => Promise.race([run.ends, sleep(ms).then(() => run)])
  const atStep = (at, n) => until(() => (at.read('state').includes(`\nstep=${n}\n`) && at.read('child') !== '' ? 'ok' : null), 15000)
  const first = async () => {
    const at = place('first', `each: X=5\nalways: echo setup >> '${trace}'\n# Lint\necho lint$X >> '${trace}'\n# Tests\nsleep 4; echo tests >> '${trace}'\n# Build\nsleep 1; echo build >> '${trace}'\n`)
    const one = at.go(); await atStep(at, 3); one.child.kill('SIGKILL')
    const two = await inTime(at.go(), 40000)
    check('gate: runs on when what watches it is killed, and the same command picks it up', two.code === 0 && two.out.includes('already running') && /GATE PASSED: all 4 steps/.test(two.out) && traced() === 'setup lint5 tests build', JSON.stringify({ code: two.code, trace: traced(), out: two.out.slice(-500) }))
    fs.appendFileSync(path.join(at.cwd, 'a.txt'), 'b\n'); fs.rmSync(trace, { force: true })
    const three = at.go(); await atStep(at, 3)
    const step = Number(at.read('child')); process.kill(Number(at.read('pid')), 'SIGKILL'); try { process.kill(-step, 'SIGKILL') } catch { /* gone */ }
    await inTime(three, 15000)
    const four = await inTime(at.go(), 40000)
    check('gate: cut off in the middle, it carries on from that step', three.code === 75 && three.out.includes('The code changed since the last run (a.txt)') && four.code === 0 && four.out.includes('Carrying on: it was cut short at step 3 of 4') && traced() === 'setup lint5 setup tests build', JSON.stringify({ codes: [three.code, four.code], trace: traced(), out: four.out.slice(-600) }))
    const five = await inTime(at.go(), 20000)
    check('gate: on the same code, what passed is not run again', five.code === 0 && /3 of them kept/.test(five.out), five.out.slice(-300))
  }
  const asleep = async () => {
    const slow = path.join(dir, 'slow.sh')
    fs.writeFileSync(slow, 'last=$(date +%s); for i in 1 2 3 4 5 6; do sleep 1; n=$(date +%s); [ $((n - last)) -gt 20 ] && { echo "Test timeout"; exit 1; }; last=$n; done; echo fine\n')
    const at = place('asleep', `# Slow tests\nbash '${slow}'\necho two\n`)
    const run = at.go(); await atStep(at, 1); await sleep(2000)
    const all = [Number(at.read('pid')), -Number(at.read('watcher')), -Number(at.read('child'))]
    for (const pid of all) process.kill(pid, 'SIGSTOP')
    await sleep(34000)
    for (const pid of all) process.kill(pid, 'SIGCONT')
    await inTime(run, 40000)
    check('gate: a step that failed because the computer slept runs again by itself', run.code === 0 && /The computer was asleep for/.test(run.out) && /Running this step again: Slow tests/.test(run.out), JSON.stringify({ code: run.code, out: run.out.slice(-700) }))
  }
  const offline = async () => {
    const check1 = path.join(dir, 'net.sh')
    fs.writeFileSync(check1, `sleep 3; [ -e '${off}' ] && { echo "Error: getaddrinfo ENOTFOUND db.example.com"; exit 1; }; echo ok\n`)
    const at = place('database', `# Database checks\nbash '${check1}'\necho two\n`)
    const run = at.go(); await atStep(at, 1); fs.writeFileSync(off, '')
    const waits = await until(() => (at.read('state').includes('note=waiting for the internet') ? 'ok' : null), 20000)
    fs.rmSync(off)
    await inTime(run, 40000)
    check('gate: with no internet it waits for it, then runs that step again', Boolean(waits) && run.code === 0 && /Running this step again: Database checks/.test(run.out), JSON.stringify({ waits, code: run.code, out: run.out.slice(-700) }))
    const bad = place('failing', '# One\necho fine\n# Two\necho "expected 3, got 4"; exit 3\n# Three\necho three\n')
    const failed = await inTime(bad.go(), 20000)
    check('gate: a step that really fails ends it, with its last lines', failed.code === 1 && /GATE FAILED: 1 of 3 steps failed, 1 not run/.test(failed.out) && failed.out.includes('expected 3, got 4'), JSON.stringify({ code: failed.code, out: failed.out.slice(-500) }))
  }
  // Steps side by side: together they take as long as the longest; one that clashes with its neighbour runs again alone.
  const together = async () => {
    const lock = path.join(dir, 'lock')
    const at = place('together', `# Lint\nsleep 4\n# Types\nwith: sleep 4\n# Unit\nwith: sleep 0.5; mkdir '${lock}' && sleep 2 && rmdir '${lock}'\n# Clash\nwith: sleep 1; mkdir '${lock}' && sleep 1 && rmdir '${lock}'\n# Build\necho built\n`)
    process.env.FLEET_GATE_AT_ONCE = '4'
    const startedAt = Date.now()
    const run = await inTime(at.go(), 40000)
    const took = Date.now() - startedAt
    check('gate: steps that may run at the same time do, and one that clashes runs again alone', run.code === 0 && took < 12000 && /It failed next to other steps. Running this step again: Clash/.test(run.out) && /GATE PASSED: all 5 steps/.test(run.out), JSON.stringify({ code: run.code, took, out: run.out.slice(-700) }))
    delete process.env.FLEET_GATE_AT_ONCE
  }
  // What the runner adds to each step, on a project of 3,000 files with 40 MB that git does not follow
  const quick = async () => {
    const at = place('quick', Array.from({ length: 12 }, (_, i) => `# Step ${i}\ntrue ${i}`).join('\n'))
    for (let i = 0; i < 3000; i += 1) { const d = path.join(at.cwd, 'src', `m${i % 60}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `f${i}.ts`), `export const v${i} = ${i}\n`.repeat(40)) }
    spawnSync('sh', ['-c', 'git add -A && git -c user.name=t -c user.email=t@t commit -qm b'], { cwd: at.cwd })
    for (let i = 0; i < 40; i += 1) fs.writeFileSync(path.join(at.cwd, `shot${i}.png`), Buffer.alloc(1000000, i))
    const startedAt = Date.now()
    const run = await inTime(at.go(), 60000)
    const each = Math.round((Date.now() - startedAt) / 12)
    console.log(`NOTE  the gate runner adds ${each} ms to a step`)
    check('gate: the runner adds less than a second to a step', run.code === 0 && each < 1000, `${each} ms`)
  }
  // sleep first and by itself: the others would see a connection that comes and goes
  await Promise.all([first(), asleep()])
  await offline()
  await together()
  await quick()
  // The Mac's lid: the words the app hands to the Mac's own password window, and the keeper that switches the setting.
  // Only on a build machine, which is thrown away; the password window itself cannot be tried by a machine.
  if (process.platform === 'darwin' && process.env.CI) {
    const words = new Function('LID_RULE', `return ${/const LID_ALLOW = (`[\s\S]*?`)/.exec(page)[1]}`)('/etc/sudoers.d/claude-fleet-lid').replace('UID', String(process.getuid()))
    const allowed = spawnSync('sudo', ['sh', '-c', words], { encoding: 'utf8' })
    const parsed = spawnSync('sudo', ['visudo', '-c'], { encoding: 'utf8' })
    check('lid: the permission is one the Mac accepts', allowed.status === 0 && parsed.status === 0 && /claude-fleet-lid/.test(`${parsed.stdout}${parsed.stderr}`) && spawnSync('sudo', ['-k', '-n', '-l', '/usr/bin/pmset', '-a', 'disablesleep', '0']).status === 0, JSON.stringify([allowed.stderr, parsed.stdout, parsed.stderr]))
    const asks = [...page.matchAll(/'-e', '((?:on run argv|do shell script|end run)[^']*)'/g)].map(m => m[1]).slice(0, 3)
    const compiled = spawnSync('osacompile', ['-o', path.join(dir, 'ask.scpt'), ...asks.flatMap(line => ['-e', line])], { encoding: 'utf8' })
    check('lid: the request for the password is one the Mac understands', asks.length === 3 && /administrator/.test(asks[1]) && compiled.status === 0, `${JSON.stringify(asks)} ${compiled.stderr}`)
    const isSet = () => /SleepDisabled\s+1/.test(spawnSync('pmset', ['-g'], { encoding: 'utf8' }).stdout)
    fs.writeFileSync(path.join(dir, 'lid.sh'), script('LID_SCRIPT'))
    const before = isSet()
    const keeper = spawn('sh', [path.join(dir, 'lid.sh'), String(process.pid), path.join(dir, 'lid.pid')], { stdio: 'ignore' })
    const on = await until(() => (isSet() ? 'ok' : null), 8000)
    await sleep(1500)
    const stays = keeper.exitCode === null && isSet()
    keeper.kill('SIGTERM')
    const over = await until(() => (keeper.exitCode !== null && !isSet() ? 'ok' : null), 15000)
    console.log(`NOTE  lid ${JSON.stringify({ before, on, stays, over, pmset: spawnSync('pmset', ['-g'], { encoding: 'utf8' }).stdout.split('\n').filter(l => /sleep/i.test(l)).map(l => l.trim()), lid: spawnSync('sh', ['-c', 'ioreg -r -k AppleClamshellState -d 4 | grep Clamshell'], { encoding: 'utf8' }).stdout.trim() })}`)
    check('lid: the keeper holds the setting while it runs and puts it back after', !before && Boolean(on) && stays && Boolean(over))
    spawnSync('sudo', ['sh', '-c', '/usr/bin/pmset -a disablesleep 0; rm -f /etc/sudoers.d/claude-fleet-lid'])
  }
  fs.rmSync(dir, { recursive: true, force: true })
}

try {
  if (!isWin) await outlives()
  if (!isWin) await gatesGoOn()
  await sample()
  if (!isWin) await live()
  else console.log('SKIP  the live checks: on Windows only the page itself is checked')
  if (speedAlone) {
    await sleep(3000)
    const closed = [1, 2, 3, 4, 5].map(speedAlone).sort((a, b) => a - b)[2]
    for (const [where, ms] of [['with Fleet closed', Math.round(closed)], ...speeds]) console.log(`NOTE  the same work ${where}: ${ms} ms`)
  }
} catch (error) {
  check('the checks ran to the end', false, error?.stack ?? error)
}
console.log(fails === 0 ? '\nALL PASSED' : `\n${fails} FAILED`)
process.exit(fails === 0 ? 0 : 1)
