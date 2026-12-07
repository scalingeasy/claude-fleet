import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'fleet',
  component: 'Pane',
  requestId: 'fleet',
  props: {
    title: 'Fleet',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const FILES: Record<string, string> = {
  '/cfg/sessions/1.json': JSON.stringify({
    pid: 1, sessionId: 'self', cwd: '/work/alpha', name: 'alpha-1', status: 'busy', startedAt: 1000, statusUpdatedAt: 5000,
  }),
  '/cfg/sessions/2.json': JSON.stringify({
    pid: 2, sessionId: 'peer-b', cwd: '/work/beta', name: 'beta-2', status: 'idle', startedAt: 2000, statusUpdatedAt: 6000, entrypoint: 'claude-vscode',
  }),
  '/cfg/sessions/3.json': JSON.stringify({
    pid: 3, sessionId: 'gone', cwd: '/work/gamma', name: 'gamma-3', status: 'busy', startedAt: 2000,
  }),
  '/cfg/sessions/4.json': JSON.stringify({
    pid: 4, sessionId: 'peer-d', cwd: '/work/delta', name: 'delta-4', status: 'idle', startedAt: 2000, statusUpdatedAt: 7000,
  }),
  '/cfg/sessions/5.json': JSON.stringify({
    pid: 5, sessionId: 'peer-e', cwd: '/work/echo', name: 'echo-5', status: 'busy', startedAt: 2000, statusUpdatedAt: 7000,
  }),
  // Busy, with a transcript last written 33 minutes before the clock: quiet.
  '/cfg/sessions/6.json': JSON.stringify({
    pid: 6, sessionId: 'peer-f', cwd: '/work/foxtrot', name: 'foxtrot-6', status: 'busy', startedAt: 2000, statusUpdatedAt: 7000,
  }),
  '/cfg/projects/-work-foxtrot/peer-f.jsonl':
    '{"parentUuid":"f","isSidechain":false,"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"description":"Run the long job"}}]}}\n',
  '/cfg/projects/-work-delta/peer-d.jsonl':
    '{"parentUuid":"x","isSidechain":false,"type":"assistant","message":{"content":[{"type":"text","text":"The migration is written.\\n\\nShould I run it on staging now?"}]}}\n' +
    // A check-in and its status note leave the question open.
    '{"parentUuid":"c1","isSidechain":false,"type":"user","origin":{"kind":"peer","plugin":"fleet","body":"Fleet check-in. Reply to this message"},"message":{"content":"Another Claude session sent a message: Fleet check-in. Reply to this message"}}\n' +
    '{"parentUuid":"c2","isSidechain":false,"type":"assistant","message":{"content":[{"type":"tool_use","name":"SendMessage","input":{"to":"x"}}]}}\n' +
    '{"parentUuid":"c3","isSidechain":false,"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}\n' +
    '{"parentUuid":"c4","isSidechain":false,"type":"assistant","message":{"content":[{"type":"text","text":"I replied with a status note."}]}}\n',
  '/cfg/projects/-work-echo/peer-e.jsonl':
    '{"parentUuid":"x","isSidechain":false,"type":"assistant","message":{"content":[{"type":"text","text":"Which one?"}]}}\n' +
    '{"parentUuid":"y","isSidechain":false,"type":"user","message":{"content":"the first"}}\n' +
    '{"parentUuid":"z","isSidechain":false,"type":"assistant","message":{"content":[{"type":"tool_use","name":"AskUserQuestion","input":{"questions":[{"question":"Public or private repository?"}]}}]}}\n',
  '/cfg/projects/-work-beta/peer-b.jsonl':
    '{"type":"ai-title","aiTitle":"Fix the checkout bug","sessionId":"peer-b"}\n' +
    '{"parentUuid":"n","isSidechain":false,"type":"user","message":{"content":"<task-notification>background noise</task-notification>"}}\n' +
    '{"parentUuid":"x","isSidechain":false,"type":"assistant","timestamp":"1970-01-01T00:00:05.000Z","message":{"content":[{"type":"text","text":"Tests pass, ready for review."}]}}\n',
  // A session closed earlier in the day: no session file, a transcript only.
  '/cfg/projects/-work-old/old-1.jsonl':
    '{"parentUuid":"o","isSidechain":false,"type":"assistant","cwd":"/work/old","timestamp":"1970-01-01T00:00:03.000Z","message":{"content":[{"type":"text","text":"The export is finished."}]}}\n',
  '/cfg/fleet/team-webhook': 'https://hooks.slack.com/services/T/B/team\n',
  '/cfg/fleet/slack-webhook': 'https://hooks.slack.com/services/T/B/x\n',
  '/cfg/fleet/daily.json': JSON.stringify({ at: '00:00', zone: 'UTC', lastSent: '' }),
}

test('the pane lists live peers and checks in with one', async ($, on) => {
  const sent: { to: string; text: string }[] = []
  const asked: string[] = []
  const posted: string[] = []
  const filled: string[] = []
  const logged: string[] = []
  const rows: { name?: string; text: string }[] = []
  const ran: { argv: string[]; cwd?: string }[] = []

  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'self' }))
  on('session.info', () => ({ value: { transcriptPath: '/t', configRoot: '/cfg' } }))
  on('clock.now', () => ({ value: 2000000 }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: ['1.json', '2.json', '3.json', '4.json', '5.json', '6.json', '2.abc.key'].map(name => ({
      name, kind: 'file', size: 1, mtimeMs: 0, isLink: false,
    })),
  }))
  on('fs.read', (_, e: any) => {
    const text = FILES[e.path]
    if (text === undefined) throw new Error('missing')
    return { value: text }
  })
  on('fs.stat', (_, e: any) => {
    const text = FILES[e.path]
    if (text === undefined) throw new Error('missing')
    return { value: { size: text.length, mtimeMs: 1, kind: 'file' as const, isLink: false } }
  })
  on('process.run', (_, e: any) => {
    ran.push({ argv: e.argv, cwd: e.cwd ?? e.init?.cwd })
    const stdout =
      e.argv[0] === 'ps' ? '  1\n  2\n  4\n  5\n  6\n'
      : e.argv[0] === 'find' ? '/cfg/projects/-work-beta/peer-b.jsonl\n/cfg/projects/-work-old/old-1.jsonl\n'
      : e.argv[0] === 'claude' ? 'backgrounded · abc123 · fix-the-invite\n'
      : 'main\n'
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.log', (_, e: any) => {
    logged.push(e.text)
    return { value: undefined }
  })
  on('session.append', (_, e: any, next: any) => {
    if (e.message?.name === 'fleet.reply') rows.push({ name: e.message.name, text: e.message.content?.[0]?.text ?? '' })
    return next(e)
  })
  on('env.get', (_, e: any) => ({ value: e.name === 'HOME' ? '/home' : 'tester' }))
  on('prompt.fill', (_, e: any) => {
    filled.push(e.text)
    return { isFilled: true } as any
  })
  on('session.send', (_, e: any) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('fs.write', (_, e: any) => {
    FILES[e.path] = e.text ?? e.content ?? e.data ?? ''
    return { value: undefined }
  })
  on('http.fetch', (_, e: any) => {
    posted.push(String(e.body ?? e.init?.body ?? JSON.stringify(e)))
    return { value: { ok: true, status: 200 } as any }
  })
  on('model.complete', (_, e: any) => {
    asked.push(typeof e.prompt === 'string' ? e.prompt : JSON.stringify(e))
    return { value: { isAnswered: true, text: 'beta (ready)\n- About: the checkout fix', usage: {}, model: 'x' } as any }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /^beta$/ }))?.text).toBe('beta')
    expect(await ui.find({ type: 'Text', text: /gamma-3/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /checkout/ }))?.text).toBe('Fix the checkout bug')
    // A reply that ends on a question, and an open question dialog, both
    // count as needing the person; a plain finish stays ready.
    expect(await ui.find({ type: 'Text', text: /NEEDS YOU/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /2 need you/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /1 ready/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /staging/ }))?.text).toBe('Should I run it on staging now?')
    expect((await ui.find({ type: 'Text', text: /Public or private/ }))?.text).toBe('Public or private repository?')
    expect(await ui.find({ type: 'Text', text: /quiet 33m/ })).toBeDefined()
    await ui.press({ key: 'check-peer-b' })
    // The number of a session that needs the person readies an answer to it.
    await ui.press({ key: 'check-peer-d' })
    // One press writes a brief of every session and shows it in the pane.
    await ui.press({ key: 'brief' })
    expect(await ui.find({ type: 'Text', text: /About: the checkout fix/ })).toBeDefined()
    await ui.unmount()
  }

  expect(sent.length).toBe(2)
  // The brief is written from the transcripts, check-ins left out, and asks
  // no session anything.
  const brief = asked.find(p => p.includes('- About:')) ?? ''
  const day = asked.find(p => p.includes('Next:')) ?? ''
  expect(brief).toContain('Tests pass, ready for review.')
  expect(brief).toContain('Should I run it on staging now?')
  expect(brief).not.toContain('Fleet check-in')
  expect(brief).not.toContain('status note')
  expect(brief).not.toContain('background noise')
  // The daily update is due (00:00 has passed, none sent today): it is written
  // once from the day's rows and posted to Slack, and the day is recorded.
  expect(asked.filter(p => p.includes('Next:')).length).toBe(1)
  expect(day).toContain('Tests pass, ready for review.')
  expect(day).not.toContain('Should I run it on staging now?')
  // It also covers the session closed earlier, and goes to the team channel too.
  expect(day).toContain('The export is finished.')
  expect(day).toContain('project="old"')
  expect(posted.filter(p => p.includes('Daily update')).length).toBe(2)
  // The quiet session is flagged in Slack once, however many scans see it.
  expect(posted.filter(p => p.includes('nothing new written')).length).toBe(1)
  // A new session starts in the folder of the project named, on the task given.
  const made = await $.command.run({ command: 'fleet', args: 'new beta fix the invite email' })
  const start = ran.find(r => r.argv[0] === 'claude')
  expect(start?.argv).toEqual(['claude', '--bg', 'fix the invite email'])
  expect(start?.cwd).toBe('/work/beta')
  expect((made as any).text).toContain('started "fix-the-invite"')
  // A message sent from here: the session's own reply is shown here once it
  // has answered, and only once.
  await $.command.run({ command: 'fleet', args: 'tell delta the slug is aa' })
  // A command no person typed says so in what it sends.
  expect(sent[2]?.text).toContain('the slug is aa')
  expect(sent[2]?.text).toContain('The person did not type this.')
  expect(logged.length).toBe(0)
  FILES['/cfg/projects/-work-delta/peer-d.jsonl'] +=
    '{"parentUuid":"t1","isSidechain":false,"type":"user","timestamp":"1970-01-01T00:33:20.000Z","origin":{"kind":"peer","plugin":"fleet","body":"the slug is aa"},"message":{"content":"Another Claude session sent a message: the slug is aa"}}\n' +
    '{"parentUuid":"t2","isSidechain":false,"type":"assistant","timestamp":"1970-01-01T00:33:25.000Z","message":{"content":[{"type":"text","text":"Slug saved."}]}}\n'
  await $.command.run({ command: 'fleet', args: 'daily' })
  await $.command.run({ command: 'fleet', args: 'daily' })
  // The reply is a row of its own, with the session's markdown kept, and the
  // reply site draws it as a card.
  expect(logged.length).toBe(0)
  expect(rows.length).toBe(1)
  expect(rows[0]?.name).toBe('fleet.reply')
  expect(rows[0]?.text).toBe('delta replied\n\nSlug saved.')
  for (const surface of ['terminal', 'desktop'] as const) {
    const card = await $.ui.render({
      plugin: 'fleet', surface, component: 'reply', requestId: 'row:r1',
      props: { text: 'delta replied\n\n| Card | Now |\n|---|---|\n| T-9 | QA |', data: { project: 'delta', session: 'delta-4' } },
    } as any)
    expect(JSON.stringify(card)).toContain('| T-9 | QA |')
    expect(JSON.stringify(card)).toContain('"delta"," replied"')
    expect(JSON.stringify(card)).toContain('"type":"Markdown"')
  }
  // "ask" sends as "tell" does. A long answer pushes the message out of the
  // part of the transcript that is read: the reply is still found.
  await $.command.run({ command: 'fleet', args: 'ask beta how is it going' })
  expect(sent[3]?.text).toContain('how is it going')
  FILES['/cfg/projects/-work-beta/peer-b.jsonl'] =
    `${'x'.repeat(300000)}\n` +
    '{"parentUuid":"b9","isSidechain":false,"type":"assistant","timestamp":"1970-01-01T00:33:30.000Z","message":{"content":[{"type":"text","text":"Done with the long job."}]}}\n'
  await $.command.run({ command: 'fleet', args: 'daily' })
  expect(rows[1]?.text).toBe('beta replied\n\nDone with the long job.')
  // One message to several sessions: "and", a comma or a plus between names.
  const both = await $.command.run({ command: 'fleet', args: 'tell beta and delta update the board, please' })
  const idOf = (m: { to: any }): string => m.to?.sessionId ?? m.to
  expect(sent.slice(4).map(idOf)).toEqual(['peer-b', 'peer-d'])
  expect(sent[5]?.text).toContain('update the board, please')
  expect(sent[5]?.text).not.toContain('delta update')
  expect((both as any).text).toContain('sent to beta-2 and delta-4. Each reply')
  await $.command.run({ command: 'fleet', args: 'tell beta, delta+echo ship it' })
  expect(sent.slice(6).map(idOf)).toEqual(['peer-b', 'peer-d', 'peer-e'])
  // After "and", a word that names no session is the message's own.
  await $.command.run({ command: 'fleet', args: 'tell beta and then deploy' })
  expect(sent.length).toBe(10)
  expect(sent[9]?.text).toContain('and then deploy')
  // After a comma it is a mistake, and nothing is sent.
  const typo = await $.command.run({ command: 'fleet', args: 'tell beta, nosuch ship it' })
  expect((typo as any).text).toContain('no session matches "nosuch"')
  expect(sent.length).toBe(10)
  // Where each session runs is on the session, and the doctor says what each
  // step found.
  const opened = await $.command.run({ command: 'fleet', args: '' })
  expect((opened as any).text).toContain('beta-2 (ready, editor)')
  const drawn = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await drawn.find({ type: 'Text', text: /\[editor\]/ })).toBeDefined()
  await drawn.unmount()
  const doctor = await $.command.run({ command: 'fleet', args: 'doctor' })
  expect((doctor as any).text).toContain('Session files read: 6 of 6; 6 hold a session')
  expect((doctor as any).text).toContain('claude-vscode ×1')
  expect((doctor as any).text).toContain('Listed in the pane: 4 other sessions')
  // A word that is no command says so, and sends nothing.
  const odd = await $.command.run({ command: 'fleet', args: 'frobnicate beta' })
  expect((odd as any).text).toContain('"frobnicate" is not a Fleet command')
  expect(sent.length).toBe(10)
  // Extra words around "daily now" are ignored: the update is written again.
  const before = asked.filter(p => p.includes('Next:')).length
  const again = await $.command.run({ command: 'fleet', args: 'give me the daily update now please' })
  expect((again as any).text).toContain('SME Fleet daily update')
  expect(asked.filter(p => p.includes('Next:')).length).toBe(before + 1)
  expect(filled).toEqual(['/fleet tell delta-4 ', '/fleet tell delta-4 '])
  expect(JSON.parse(FILES['/cfg/fleet/daily.json'] ?? '{}').lastSent).toBe('1970-01-01')
  expect(sent[0]?.text).toContain('Fleet check-in')
})


// A `ps` that does not take Fleet's options (Git Bash's on Windows, BusyBox's)
// answers nothing. Its answer is ignored: every session in the register is
// listed, not none.
test('a ps that cannot be trusted hides no session', async ($, on) => {
  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'self' }))
  on('session.info', () => ({ value: { transcriptPath: '/t', configRoot: '/cfg' } }))
  on('clock.now', () => ({ value: 2000000 }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: ['1.json', '2.json', '4.json'].map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', (_, e: any) => {
    // No Slack here, so no daily update is started behind the test.
    const text = e.path.startsWith('/cfg/fleet/') ? undefined : FILES[e.path]
    if (text === undefined) throw new Error('missing')
    return { value: text }
  })
  on('fs.stat', (_, e: any) => {
    const text = FILES[e.path]
    if (text === undefined) throw new Error('missing')
    return { value: { size: text.length, mtimeMs: 1, kind: 'file' as const, isLink: false } }
  })
  on('process.run', (_, e: any) => ({
    value: {
      exitCode: 1, stdout: '', stderr: e.argv[0] === 'ps' ? 'ps: unknown option -- o' : '',
      isStdoutTruncated: false, isStderrTruncated: false,
    },
  }))
  on('env.get', () => ({ value: '/home' }))
  on('ui.log', () => ({ value: undefined }))

  await $.session.start({ cwd: '/work/alpha' } as any)
  const opened = await $.command.run({ command: 'fleet', args: '' } as any)
  expect((opened as any).text).toContain('2 other sessions')
  const doctor = await $.command.run({ command: 'fleet', args: 'doctor' } as any)
  expect((doctor as any).text).toContain('it does not see this session, so it is ignored')
  expect((doctor as any).text).toContain('Listed in the pane: 2 other sessions')
})
