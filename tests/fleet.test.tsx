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
    pid: 2, sessionId: 'peer-b', cwd: '/work/beta', name: 'beta-2', status: 'idle', startedAt: 2000, statusUpdatedAt: 6000,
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
  '/cfg/fleet/slack-webhook': 'https://hooks.slack.com/services/T/B/x\n',
  '/cfg/fleet/daily.json': JSON.stringify({ at: '00:00', zone: 'UTC', lastSent: '' }),
}

test('the pane lists live peers and checks in with one', async ($, on) => {
  const sent: { to: string; text: string }[] = []
  const asked: string[] = []
  const posted: string[] = []

  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'self' }))
  on('session.info', () => ({ value: { transcriptPath: '/t', configRoot: '/cfg' } }))
  on('clock.now', () => ({ value: 10000 }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: ['1.json', '2.json', '3.json', '4.json', '5.json', '2.abc.key'].map(name => ({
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
    return { value: { size: text.length, mtimeMs: 0, kind: 'file' as const, isLink: false } }
  })
  on('process.run', (_, e: any) => ({
    value: e.argv[0] === 'ps'
      ? { exitCode: 0, stdout: '  1\n  2\n  4\n  5\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      : { exitCode: 0, stdout: 'main\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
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
    await ui.press({ key: 'check-peer-b' })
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
  expect(posted.length).toBe(1)
  expect(posted[0]).toContain('Daily update')
  expect(JSON.parse(FILES['/cfg/fleet/daily.json'] ?? '{}').lastSent).toBe('1970-01-01')
  expect(sent[0]?.text).toContain('Fleet check-in')
})

