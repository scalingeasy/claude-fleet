#!/usr/bin/env node
// A stand-in for the `claude` command, used only by the tests. It speaks just enough of Claude Code's stream
// protocol for Claude Fleet to send a message, ask permission, stop a turn and start a session, and it writes
// transcripts where Claude Code would. Every message it gets is logged to $FLEET_TEST_LOG, one JSON line each.
//
// Words in a message make it act: NEEDS-PERMISSION asks to run a tool first, SLOW takes 60 seconds,
// BACKGROUND-GATE with a number leaves a command running for that many seconds, answers at once, and takes a turn of
// its own when the command ends, as Claude Code does; ended before that, it stops the command, as Claude Code does,
// LONG-COMMAND with a number waits on a command for that many seconds, unless asked to move it to the background,
// TWO-STEPS works through two steps that cannot be moved,
// TIMED-WORK runs a fixed piece of work as a command and notes how long it took,
// LOSE-NET ends the turn the way Claude Code does when it gives up on a connection that is gone,
// FAIL-TURN ends the turn the way Claude Code does when it cannot find the conversation, LIMIT-HIT the way it does
// when the Fable allowance is used up (unless the turn runs on Opus).
const fs = require('node:fs')
const path = require('node:path')

const args = process.argv.slice(2)
const log = row => fs.appendFileSync(process.env.FLEET_TEST_LOG, `${JSON.stringify(row)}\n`)
const at = args.indexOf('--resume')
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : ''
let mode = args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : ''
const id = at >= 0 ? args[at + 1] : `new00000-0000-4000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`
const root = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude')
const file = path.join(root, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
let parent = null
let count = 0
const add = row => {
  count += 1
  const uuid = `${String(count).padStart(8, '0')}-0000-4000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${JSON.stringify({ parentUuid: parent, isSidechain: false, cwd: process.cwd(), sessionId: id, timestamp: new Date().toISOString(), ...row, uuid })}\n`)
  parent = uuid
}
const out = message => process.stdout.write(`${JSON.stringify(message)}\n`)

if (args.includes('--help')) {
  // the parts of the help this app reads: the options that make a short run small, and which modes there are
  console.log([
    '  --output-format <format>              Output format (only works with --print)',
    '  --tools <tools...>                    Built-in tools to make available',
    '  --strict-mcp-config                   Only use MCP servers from --mcp-config',
    '  --disable-slash-commands              Disable all skills and commands',
    "  --no-session-persistence              Don't save sessions to disk",
    '  --effort <level>                      Effort level for the current session',
    '  --system-prompt <prompt>              System prompt to use for the session',
  ].join('\n'))
  console.log('  --permission-mode <mode>              Permission mode to use for the session\n                                        (choices: "acceptEdits", "auto",\n                                        "bypassPermissions", "manual",\n                                        "dontAsk", "plan")')
  process.exit(0)
}
// its version is a file, so that `claude update` can change it; one told to fail says why and changes nothing
const versionFile = path.join(root, 'stand-in-version')
const ownVersion = () => { try { return fs.readFileSync(versionFile, 'utf8').trim() } catch { return '2.1.340' } }
if (args.includes('--version')) {
  console.log(`${ownVersion()} (Claude Code)`)
  process.exit(0)
}
if (args[0] === 'update' || args[0] === 'install') {
  log({ event: 'update', args })
  if (fs.existsSync(path.join(root, 'stand-in-no-update'))) {
    console.error('Error: Failed to install update: no space left on device')
    process.exit(1)
  }
  const was = ownVersion()
  // the stable channel is behind: only `install latest` brings the newest from there
  let isStable = false
  try { isStable = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).autoUpdatesChannel === 'stable' } catch { /* latest */ }
  const next = args[0] === 'update' && isStable ? '2.1.352' : '2.1.358'
  fs.writeFileSync(versionFile, next)
  console.log(`Successfully updated from ${was} to version ${next}`)
  process.exit(0)
}
// `claude auth status` and `claude auth logout`. The sign-in is a file, stand-in-login.json; like Claude Code, a code
// in CLAUDE_CODE_OAUTH_TOKEN shows as an oauth_token with no email.
const loginFile = path.join(root, 'stand-in-login.json')
if (args[0] === 'auth') {
  log({ event: `auth-${args[1]}` })
  if (args[1] === 'status') {
    let login = null
    try { login = JSON.parse(fs.readFileSync(loginFile, 'utf8')) } catch { /* signed out */ }
    const said = process.env.CLAUDE_CODE_OAUTH_TOKEN ? { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }
      : login ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: login.email, subscriptionType: login.plan }
        : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }
    console.log(JSON.stringify(said, null, 2))
    process.exit(said.loggedIn ? 0 : 1)
  }
  if (args[1] === 'logout') {
    fs.rmSync(loginFile, { force: true })
    console.log('Successfully logged out from your Anthropic account.')
    process.exit(0)
  }
  process.exit(1)
}
// the model and effort this run is on, as a request can change them
const engine = { model: Number(ownVersion().split('.')[2]) >= 354 ? 'claude-sonnet-5-6' : 'claude-sonnet-5-5', effort: args.includes('--effort') ? args[args.indexOf('--effort') + 1] : 'medium' }
// Which account a run is for, as Claude Code decides it: a code in the user settings comes before one in the
// environment, unless --setting-sources leaves the user settings out
const codeInUse = () => {
  const sources = args.includes('--setting-sources') ? args[args.indexOf('--setting-sources') + 1].split(',') : ['user', 'project', 'local']
  let fromSettings = ''
  if (sources.includes('user')) {
    try { fromSettings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')).env?.CLAUDE_CODE_OAUTH_TOKEN ?? '' } catch { /* none */ }
  }
  return fromSettings || process.env.CLAUDE_CODE_OAUTH_TOKEN || ''
}
// like Claude Code, a conversation that was never saved cannot be resumed
if (at >= 0 && !fs.existsSync(file)) {
  process.stderr.write(`No conversation found with session ID: ${id}\n`)
  process.exit(1)
}
if (!args.includes('stream-json')) {
  // a plain `claude -p`: used for summaries and the brief. A summary gets four plain lines; a session whose text
  // holds NAME-ME gets a name as well. Anything else gets nothing useful.
  let asked = ''
  process.stdin.on('data', chunk => { asked += chunk })
  process.stdin.on('end', () => {
    const isSummary = asked.includes('Write a summary')
    const text = !isSummary ? '{}' : `${asked.includes('NAME-ME') ? 'Name: "Spring sale banner plan."\n' : ''}Goal: A stand-in goal.\nDone: A stand-in account of progress.\nNext: Nothing waits.`
    log({ event: 'ask', config: process.env.CLAUDE_CONFIG_DIR ?? '', args, isSummary, quiet: process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? '' })
    // asked for JSON, it answers as Claude Code does: the text, and what the run used
    if (args[args.indexOf('--output-format') + 1] === 'json') {
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 80 }, modelUsage: { 'claude-sonnet-5-5': { inputTokens: 1200, outputTokens: 80 } } }))
    } else console.log(text)
    process.exit(0)
  })
  return
}

// A command left running in the background. What is written and said is what Claude Code 2.1.358 writes and says.
let gate = null
const noticeOf = (g, status, summary) => `<task-notification>\n<task-id>${g.task}</task-id>\n<tool-use-id>${g.use}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`
const queue = (operation, content) => fs.appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation, timestamp: new Date().toISOString(), sessionId: id, content })}\n`)
const saysTasks = () => out({ type: 'system', subtype: 'background_tasks_changed', session_id: id, tasks: gate ? [{ task_id: gate.task, task_type: 'local_bash', description: 'Run the slow gates', start_time: gate.at }] : [] })
const gateOver = g => {
  if (gate !== g || g.isKilled) return
  gate = null
  log({ event: 'gate-ended', id, pid: process.pid })
  const notice = noticeOf(g, 'completed', 'Background command "Run the slow gates" completed (exit code 0)')
  out({ type: 'system', subtype: 'task_notification', session_id: id, task_id: g.task, status: 'completed' })
  saysTasks()
  queue('enqueue', notice)
  add({ type: 'user', message: { role: 'user', content: notice } })
  out({ type: 'system', subtype: 'init', session_id: id })
  out({ type: 'assistant', session_id: id, message: { role: 'assistant', model: 'stand-in', content: [{ type: 'text', text: 'The slow gates passed, so I carried on.' }] } })
  setTimeout(() => {
    add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: 'The slow gates passed, so I carried on.' }] } })
    out({ type: 'result', subtype: 'success', is_error: false, session_id: id, num_turns: 1, result: 'The slow gates passed, so I carried on.' })
    if (isInputOver) process.exit(0)
  }, 1500)
}
// a command Claude waits on: it can be moved to the background a second after it starts, as Claude Code allows
let moveCommand = null
const runLong = (text, secs) => {
  const g = { task: `blong${process.pid}`, use: `toolu_long${Date.now()}`, at: Date.now() }
  add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: g.use, name: 'Bash', input: { command: 'npm run gate:slow', description: 'Run the slow gates' } }] } })
  g.kid = require('node:child_process').spawn('bash', ['-c', `exec -a "bash -c source ${root}/shell-snapshots/snapshot-bash-1.sh && eval 'npm run gate:slow' && pwd -P" sleep ${secs}`], { stdio: 'ignore' })
  g.kid.on('exit', () => {
    if (gate === g) return gateOver(g)
    if (g.isKilled) return
    moveCommand = null
    add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: g.use, content: 'ok' }] } })
    finish(text)
  })
  g.stop = () => { g.isKilled = true; g.kid.kill() }
  front = g
  setTimeout(() => {
    if (g.isKilled) return
    moveCommand = () => {
      moveCommand = null
      front = null
      gate = g
      add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: g.use, content: `Command was manually backgrounded by user with ID: ${g.task}. Output is being written to: /tmp/${g.task}.output.` }] } })
      saysTasks()
      out({ type: 'system', subtype: 'task_updated', session_id: id, task_id: g.task, patch: { is_backgrounded: true } })
      takeUp()
      timer = setTimeout(() => finish(text), 700)
    }
  }, 1000)
}
let front = null
const startGate = (text, secs) => {
  const g = { task: `bgate${process.pid}`, use: `toolu_gate${Date.now()}`, at: Date.now() }
  add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: g.use, name: 'Bash', input: { command: 'npm run gate:slow', description: 'Run the slow gates', run_in_background: true } }] } })
  g.kid = require('node:child_process').spawn('bash', ['-c', `exec -a "bash -c source ${root}/shell-snapshots/snapshot-bash-1.sh && eval 'npm run gate:slow' && pwd -P" sleep ${secs}`], { stdio: 'ignore' })
  g.kid.on('exit', () => gateOver(g))
  gate = g
  add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: g.use, content: `Command running in background with ID: ${g.task}. You will be notified when it completes.` }] } })
  saysTasks()
  out({ type: 'system', subtype: 'task_started', session_id: id, task_id: g.task, tool_use_id: g.use, description: 'Run the slow gates', is_backgrounded: true, task_type: 'local_bash' })
  timer = setTimeout(() => finish(text), 500)
}
const endGate = summary => {
  const g = gate
  if (!g) return
  g.isKilled = true
  gate = null
  g.kid.kill()
  queue('enqueue', noticeOf(g, 'killed', summary))
  saysTasks()
}
process.on('SIGTERM', () => { log({ event: 'ended', id, pid: process.pid, hadGate: Boolean(gate) }); endGate('Background command "Run the slow gates" was stopped'); process.exit(143) })
let isInputOver = false
let pending = null
let timer = null
// Like Claude Code, it says which message each result belongs to, and says when it takes a message up, unless the
// message holds OLD-CLI: then it behaves as a Claude Code from before that, which names nothing.
const speaksIds = args.includes('--replay-user-messages')
let current = ''
let hasRunOther = false
// One turn can answer several messages: one written while a turn runs is taken into it, and the result lists them all.
let isBusy = false
let turnIds = []
let folded = []
const result = (extra = {}) => {
  out({ type: 'result', subtype: 'success', is_error: false, session_id: id, ...(current ? { user_message_uuid: current, user_message_uuids: turnIds } : {}), ...extra })
  isBusy = false
  turnIds = []
  folded = []
}
// A message written while a turn runs is queued, and noted as queued at the point where the turn takes it up, not as a
// message: as Claude Code 2.1.358 saves it.
let waiting = []
const takeUp = () => {
  for (const w of waiting) {
    if (w.isNamed) {
      out({ type: 'user', uuid: w.uuid, isReplay: true, session_id: id, message: w.message })
      out({ type: 'command_lifecycle', command_uuid: w.uuid, state: 'started', session_id: id })
      turnIds.push(w.uuid)
    }
    folded.push(w.text.slice(0, 60))
    fs.appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: new Date().toISOString(), sessionId: id, reason: 'absorbed_mid_turn', commandUuid: w.uuid })}\n`)
    add({ type: 'attachment', timestamp: w.at, attachment: { type: 'queued_command', prompt: [{ type: 'text', text: w.text }], source_uuid: w.uuid, commandMode: 'prompt', rowSource: 'local', timestamp: w.at } })
  }
  waiting = []
}
const finish = text => {
  takeUp()
  const reply = `Stand-in reply to: ${text.slice(0, 60)}${folded.length > 0 ? `, and to: ${folded.join('; ')}` : ''}`
  add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', content: [{ type: 'text', text: reply }] } })
  result({ num_turns: 1, result: reply })
}
// takes one message up and runs its turn
const take = (got, text) => {
  const uuid = speaksIds && typeof got.uuid === 'string' && !text.includes('OLD-CLI') ? got.uuid : ''
  if (isBusy) {
    // a turn is running: this message waits for its next step
    if (uuid) out({ type: 'command_lifecycle', command_uuid: uuid, state: 'queued', session_id: id })
    waiting.push({ uuid: uuid || got.uuid || '', isNamed: uuid !== '', message: got.message, text, at: new Date().toISOString() })
    fs.appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId: id })}\n`)
    return
  }
  if (uuid) out({ type: 'user', uuid, isReplay: true, session_id: id, message: got.message })
  isBusy = true
  current = uuid
  turnIds = uuid ? [uuid] : []
  if (text.includes('FAIL-TURN')) {
    result({ subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${id}`] })
    return
  }
  add({ type: 'user', ...(mode ? { permissionMode: mode } : {}), message: { role: 'user', content: text } })
  if (text.includes('LIMIT-HIT') && model !== 'opus') {
    const limit = "You've hit your Fable limit · resets Dec 12 at 8am (Africa/Cairo). Switch to another model to continue."
    add({ type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: limit }] } })
    result({ is_error: true, result: limit })
    return
  }
  if (text.includes('TIMED-WORK')) {
    const done = require('node:child_process').spawnSync(process.execPath, [path.join(path.dirname(process.env.FLEET_TEST_LOG), 'work.js')], { encoding: 'utf8' })
    log({ event: 'timed', ms: Number(done.stdout) })
    finish(text)
    return
  }
  if (text.includes('LOSE-NET')) {
    for (const attempt of [1, 2, 3]) out({ type: 'system', subtype: 'api_retry', attempt, max_retries: 3, retry_delay_ms: 500, error_status: null, error: 'unknown', session_id: id })
    const lost = 'API Error: Unable to connect to API (ENOTFOUND)'
    add({ type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: lost }] } })
    out({ type: 'assistant', session_id: id, message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: lost }] } })
    result({ is_error: true, terminal_reason: 'api_error', result: lost })
    return
  }
  if (text.includes('NO-REPLY')) {
    // ends the turn without a word, as a turn can when it is cut short
    result()
    return
  }
  if (text.includes('BACKGROUND-GATE')) {
    startGate(text, Number(/BACKGROUND-GATE (\d+)/.exec(text)?.[1] ?? 20))
  } else if (text.includes('LONG-COMMAND')) {
    runLong(text, Number(/LONG-COMMAND (\d+)/.exec(text)?.[1] ?? 20))
  } else if (text.includes('NEEDS-PERMISSION')) {
    pending = text
    out({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hello', description: 'Say hello' } } })
  } else if (text.includes('[Fleet: fresh start]')) {
    // asked for a handoff note: it writes one, long enough to carry the work on from
    timer = setTimeout(() => {
      const note = `HANDOFF NOTE\nGoal: STAND-IN HANDOFF for the work in ${process.cwd().split(/[\\/]/).pop()}: keep the tiles in the same grid and do not rename the files.\nDone: the first four tiles are drawn and checked against the source map; the colour table is fixed.\nIn progress: the fifth tile, half drawn.\nLeft: tiles six to nine, then the legend.\nErrors: the source map had a wrong scale once; it was fixed by reading the header.`
      add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'end_turn', content: [{ type: 'text', text: note }] } })
      result({ num_turns: 1, result: note })
    }, 7000)
  } else if (text.includes('TWO-STEPS')) {
    // a turn of two steps: what is written during the first is taken up when it ends, and answered before the second
    const step = (n, words, about) => add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'tool_use', content: [...(words ? [{ type: 'text', text: words }] : []), { type: 'tool_use', id: `toolu_step${n}`, name: 'Bash', input: { command: `npm run step-${n}`, description: about } }] } })
    const ends = n => add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_step${n}`, content: 'ok' }] } })
    step(1, '', 'Run the first step')
    timer = setTimeout(() => {
      ends(1)
      takeUp()
      step(2, 'Here is the report you asked for.', 'Run the second step')
      timer = setTimeout(() => { ends(2); finish(text) }, 12000)
    }, 8000)
  } else if (text.includes('TAKES-A-WHILE')) {
    // a turn with a step in it: Claude reads a file, and answers some seconds later
    add({ type: 'assistant', message: { role: 'assistant', model: 'stand-in', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_read1', name: 'Read', input: { file_path: `${process.cwd()}/src/checkout.ts` } }] } })
    timer = setTimeout(() => finish(text), 9000)
  } else if (text.includes('SLOW')) {
    timer = setTimeout(() => finish(text), 60000)
  } else {
    timer = setTimeout(() => finish(text), 500)
  }
}
let buffer = ''
process.stdin.on('data', chunk => {
  buffer += chunk
  let nl = buffer.indexOf('\n')
  while (nl >= 0) {
    const line = buffer.slice(0, nl)
    buffer = buffer.slice(nl + 1)
    nl = buffer.indexOf('\n')
    let got = null
    try { got = JSON.parse(line) } catch { continue }
    if (got.type === 'control_request') {
      if (got.request?.subtype === 'interrupt') {
        // what waits is kept and started on, unless the request takes it back too
        clearTimeout(timer)
        log({ event: 'interrupt', id, isAll: got.request.cancel_queued === true })
        const kept = got.request.cancel_queued === true ? [] : waiting
        if (got.request.cancel_queued === true && !waiting.some(w => w.text.includes('Never read'))) for (const w of waiting) out({ type: 'command_lifecycle', command_uuid: w.uuid, state: 'cancelled', session_id: id })
        waiting = []
        front?.stop()
        front = null
        moveCommand = null
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { still_queued: kept.map(w => w.uuid) } } })
        if (isBusy) add({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } })
        result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' })
        for (const w of kept) take({ uuid: w.uuid, message: w.message }, w.text)
      } else if (got.request?.subtype === 'background_tasks') {
        log({ event: 'move', id, did: Boolean(moveCommand) })
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: {} } })
        moveCommand?.()
      } else if (got.request?.subtype === 'stop_task') {
        log({ event: 'stop-task', id, task: got.request.task_id })
        if (gate?.task === got.request.task_id) endGate('Task "Run the slow gates" was stopped by the user or by the app connected to this session')
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: {} } })
      } else if (got.request?.subtype === 'set_permission_mode') {
        mode = got.request.mode
        log({ event: 'mode', id, mode })
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { mode } } })
      } else if (got.request?.subtype === 'initialize') {
        const all = ['low', 'medium', 'high', 'xhigh', 'max']
        const offer = (value, id, name, about) => ({ value, resolvedModel: id, displayName: name, description: about, supportsEffort: true, supportedEffortLevels: all })
        // 2.1.354 and later have Opus 5.6 and Sonnet 5.6 behind the same names
        const v = Number(ownVersion().split('.')[2]) >= 354 ? 6 : 5
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { commands: [], models: [
          offer('default', `claude-sonnet-5-${v}`, 'Default (recommended)', `Sonnet 5.${v} · Most efficient for simpler tasks`),
          offer('sonnet', `claude-sonnet-5-${v}`, 'Sonnet', `Sonnet 5.${v} · Most efficient for simpler tasks`),
          offer('fable', 'claude-fable-5-2', 'Fable', 'Fable 5.2 · For your toughest challenges'),
          offer('opus', `claude-opus-5-${v}`, 'Opus', `Opus 5.${v} · For complex work and everyday tasks`),
          offer('haiku', 'claude-haiku-5-5', 'Haiku', 'Haiku 5.5 · Fastest for quick answers'),
        ] } } })
      } else if (got.request?.subtype === 'get_settings') {
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { effective: {}, sources: [], applied: { model: engine.model, effort: engine.effort, apiProvider: 'firstParty' } } } })
      } else if (got.request?.subtype === 'set_model') {
        const asked = got.request.model ?? ''
        log({ event: 'set-model', id, model: asked })
        // one name this account may not use, as Claude Code words it
        if (/fable-5-1/.test(asked)) out({ type: 'control_response', response: { subtype: 'error', request_id: got.request_id, error: `There's an issue with the selected model (${asked}). It may not exist or you may not have access to it.` } })
        else {
          const v = Number(ownVersion().split('.')[2]) >= 354 ? 6 : 5
          engine.model = { sonnet: `claude-sonnet-5-${v}`, opus: `claude-opus-5-${v}`, fable: 'claude-fable-5-2', haiku: 'claude-haiku-5-5' }[asked] ?? asked
          out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { model: engine.model } } })
        }
      } else if (got.request?.subtype === 'apply_flag_settings') {
        engine.effort = got.request.settings?.effortLevel ?? 'medium'
        log({ event: 'set-effort', id, effort: got.request.settings?.effortLevel ?? '' })
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id } })
      } else if (got.request?.subtype === 'get_usage') {
        // what Claude Code answers for /usage: a plan with its windows. Every settings folder is signed in to the
        // same account, so each gives the same numbers, a moment apart; a folder named "signed-out" has no plan
        // a saved account's code gets that account's own numbers: one whose code ends "work" has used 12% and 30%
        const code = codeInUse()
        log({ event: 'usage', config: process.env.CLAUDE_CONFIG_DIR ?? '', code: code.slice(-4) })
        const soon = ms => new Date(Date.now() + ms).toISOString()
        const session = { total_cost_usd: 0, total_api_duration_ms: 0, total_duration_ms: 1, total_lines_added: 0, total_lines_removed: 0, model_usage: {} }
        const isOther = /claude-personal$/.test(process.env.CLAUDE_CONFIG_DIR ?? '')
        const response = /signed-out$/.test(process.env.CLAUDE_CONFIG_DIR ?? '') || (isOther && !fs.existsSync(loginFile))
          ? { session, subscription_type: null, rate_limits_available: false, rate_limits: null, behaviors: null }
          // the folder of a second tab, signed in to an account of its own
          : isOther ? { session, subscription_type: 'pro', rate_limits_available: true, behaviors: null, rate_limits: {
            five_hour: { utilization: 9, resets_at: soon(3600000) },
            seven_day: { utilization: 17, resets_at: soon(2 * 86400000) },
          } }
          : code ? { session, subscription_type: 'pro', rate_limits_available: true, behaviors: null, rate_limits: {
            five_hour: { utilization: code.endsWith('work') ? 12 : 66, resets_at: soon(3600000) },
            seven_day: { utilization: code.endsWith('work') ? 30 : 80, resets_at: soon(2 * 86400000) },
          } }
          : { session, subscription_type: 'max', rate_limits_available: true, behaviors: null, rate_limits: {
            five_hour: { utilization: 41, utilization_precise: 41.4, resets_at: soon(2 * 3600000) },
            seven_day: { utilization: 87, utilization_precise: 87.2, resets_at: soon(3 * 86400000) },
            seven_day_oauth_apps: null, seven_day_opus: null,
            seven_day_sonnet: { utilization: 5, resets_at: soon(3 * 86400000) },
            model_scoped: [{ display_name: 'Fable', utilization: 100, utilization_precise: 99.9, resets_at: soon(3 * 86400000) }],
            extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1240, utilization: 24.8, currency: 'USD' },
          } }
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response } })
      } else {
        out({ type: 'control_response', response: { subtype: 'success', request_id: got.request_id, response: { commands: [] } } })
      }
      continue
    }
    if (got.type === 'control_response' && pending) {
      const answer = got.response?.response?.behavior ?? 'none'
      log({ event: 'permission', id, answer })
      const text = pending
      pending = null
      finish(`${text} (permission: ${answer})`)
      continue
    }
    if (got.type !== 'user') continue
    const text = got.message.content.map(block => block.text).join('')
    log({ event: 'message', id, pid: process.pid, isResume: at >= 0, cwd: process.cwd(), config: process.env.CLAUDE_CONFIG_DIR ?? '', model, mode, effort: engine.effort, text })
    // A session whose record holds OTHER-TURN-FIRST has something of its own to finish when it is resumed, as when
    // a background task ended while it was closed: that turn ends with its own result, which names no message,
    // and only then is the message taken up. Closing the process at that first result loses the reply.
    if (!hasRunOther && at >= 0 && fs.readFileSync(file, 'utf8').includes('OTHER-TURN-FIRST')) {
      hasRunOther = true
      out({ type: 'command_lifecycle', command_uuid: got.uuid ?? '', state: 'queued', session_id: id })
      out({ type: 'assistant', session_id: id, message: { role: 'assistant', model: 'stand-in', content: [{ type: 'text', text: 'The background task has ended.' }] } })
      out({ type: 'result', subtype: 'success', is_error: false, session_id: id, num_turns: 1, result: 'The background task has ended.' })
      setTimeout(() => take(got, text), 3000)
      continue
    }
    take(got, text)
  }
})
process.stdin.on('end', () => { isInputOver = true; if (!gate) process.exit(0) })
