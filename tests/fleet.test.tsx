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
  '/cfg/projects/-work-beta/peer-b.jsonl':
    '{"type":"ai-title","aiTitle":"Fix the checkout bug","sessionId":"peer-b"}\n' +
    '{"parentUuid":"x","isSidechain":false,"type":"assistant","message":{"content":[{"type":"text","text":"Tests pass, ready for review."}]}}\n',
}

test('the pane lists live peers and checks in with one', async ($, on) => {
  const sent: { to: string; text: string }[] = []

  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'self' }))
  on('session.info', () => ({ value: { transcriptPath: '/t', configRoot: '/cfg' } }))
  on('clock.now', () => ({ value: 10000 }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.list', () => ({
    value: ['1.json', '2.json', '3.json', '2.abc.key'].map(name => ({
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
      ? { exitCode: 0, stdout: '  1\n  2\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      : { exitCode: 0, stdout: 'main\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('session.send', (_, e: any) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  on('ui.toast', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /^beta$/ }))?.text).toBe('beta')
    expect(await ui.find({ type: 'Text', text: /gamma-3/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /checkout/ }))?.text).toBe('Fix the checkout bug')
    await ui.press({ key: 'check-peer-b' })
    await ui.unmount()
  }

  expect(sent.length).toBe(2)
  expect(sent[0]?.text).toContain('Fleet check-in')
})
