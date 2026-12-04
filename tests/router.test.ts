import { expect, mock, test } from 'claude-code/testing'

const COMPOSE = {
  model: 'claude-opus-5-5',
  promptModel: 'claude-opus-5-5',
  surfaces: ['terminal'],
  tools: [],
  outputStyle: { name: 'default', isKeepingCodingInstructions: true },
  traits: [],
} as const


// An account with a promo grant and console figures, as an options screen would set them.
const MINE = {
  promoBudget: 100,
  promoGranted: '2026-11-08T00:00:00Z',
  promoExpires: '2026-12-11T00:00:00Z',
  creditBalance: 50.00,
  creditAsOf: '2026-12-04T00:00:00Z',
  promoBalance: 80.00,
  promoAsOf: '2026-12-04T03:18:00Z',
} as const

const hasRouting = (r: { sections: readonly { id: string }[] }) =>
  r.sections.some(s => s.id === 'api-router:routing')

test('routing is off until turned on, then the prompt gets the routing section', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('prompt.compose', () => ({ sections: [] }))

  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(false)

  const status = await $.command.run({ command: 'api-router', args: 'on' } as never)
  expect(String((status as { text?: string }).text)).toContain('routing ON')
  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(true)

  await $.command.run({ command: 'api-router', args: 'off' } as never)
  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(false)
})

test('status shows the promo estimate and days left', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const status = await $.command.run({ command: 'api-router', args: 'status' } as never)
  const text = String((status as { text?: string }).text)
  expect(text).toContain('promo left (estimate): $80.00, D-7')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`dashboard and key panes draw on ${surface}`, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { daily: { '2026-12-03': 0.4, '2026-12-04': 1.2 }, batchSpent: 1.6 })
    mock.env(on, { HOME: '/home/test' })
    const dash = await $.ui.mount({
      plugin: 'api-router',
      surface,
      component: 'Pane',
      props: { title: 'API 라우터', isFocused: false, bodyColumns: 70, placement: 'dock' },
      requestId: 'api-router',
    } as never)
    expect(await dash.find({ type: 'Link' })).toBeDefined()
    // First run (no key): the onboarding card leads with the key Button.
    expect(await dash.find({ type: 'Button', key: 'key' })).toBeDefined()
    expect(await dash.find({ type: 'Text', text: /시작하기/ })).toBeDefined()
    await dash.press({ key: 'sec-route' })
    await dash.press({ key: 'sec-settings' })
    expect(await dash.find({ type: 'Text', text: /최근 7일 API 지출/ })).toBeDefined()
    expect((await dash.findAll({ type: 'Button' })).length).toBeGreaterThanOrEqual(6)
    await dash.unmount()
    const keyPane = await $.ui.mount({
      plugin: 'api-router',
      surface,
      component: 'Pane',
      props: { title: 'API 키 입력', isFocused: true, bodyColumns: 70, placement: 'dock' },
      requestId: 'api-router-key',
    } as never)
    expect(await keyPane.find({ type: 'Input' })).toBeDefined()
    expect(await keyPane.find({ type: 'Button', key: 'save' })).toBeDefined()
    // Typing validates inline; the typed text itself is never drawn.
    await keyPane.input({ key: 'apikey', text: 'not-a-key', kind: 'change' } as never)
    expect(await keyPane.find({ type: 'Text', text: /sk-ant- 로 시작해야 해요/ })).toBeDefined()
    await keyPane.input({ key: 'apikey', text: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz', kind: 'change' } as never)
    expect(await keyPane.find({ type: 'Text', text: /형식 OK/ })).toBeDefined()
    expect(JSON.stringify(await keyPane.drawn())).not.toContain('abcdefghijklmnopqrstuvwxyz')
    await keyPane.input({ key: 'apikey', text: 'not-a-key' } as never)
    expect(await keyPane.find({ type: 'Text', text: /sk-ant- 로 시작하는 키가 아니에요/ })).toBeDefined()
    await keyPane.unmount()
  })
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`band draws gauges and buttons on ${surface}`, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { batchSpent: 1.6 })
    mock.env(on, { HOME: '/home/test' })
    for (const bodyColumns of [140, 100, 60, 30]) {
      const band = await $.ui.mount({
        plugin: 'api-router',
        surface,
        component: 'AbovePrompt',
        props: { hasSurvey: false, bodyColumns },
      } as never)
      expect(await band.drawn()).toMatchObject({ type: 'Box' })
      expect(await band.find({ type: 'Button', key: 'band-key' })).toBeDefined()
      const buttons = await band.findAll({ type: 'Button' })
      // The switch, the key and the dashboard button are reserved at every width.
      expect(buttons.length).toBe(3)
      expect(await band.find({ type: 'Button', key: 'band-dash' })).toBeDefined()
      expect(await band.find({ type: "Button", key: "band-switch" })).toBeDefined()
      // The mascot shows once the row has room for it.
      // The status pill shows once the row has room for it.
      // Terminal marks it with ●; the desktop leads it with the Codex-drawn status GIF.
      if (bodyColumns >= 140) expect(await band.find({ type: 'Text', text: surface === 'terminal' ? /● (대기|여유|주의|초과|전환)/ : /^(대기|여유|주의|초과|전환)$/ })).toBeDefined()
      // No block glyphs: the gauges are Boxes.
      expect(JSON.stringify(await band.drawn())).not.toMatch(/[█░▇]/)
      await band.unmount()
    }
  })
}

test('the dashboard changes the weekly threshold in steps of 5, within 50-95', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const dash = await $.ui.mount({
    plugin: 'api-router',
    surface: 'terminal',
    component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 70, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  const status = async () =>
    String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  expect(await status()).toContain('threshold 80%')
  await dash.press({ key: 'sec-usage' })
  await dash.press({ key: 'sec-settings' })
  await dash.press({ key: 'th-up' })
  expect(await status()).toContain('threshold 85%')
  expect(await dash.find({ type: 'Text', text: /전환 기준 85%/ })).toBeDefined()
  for (let i = 0; i < 5; i += 1) await dash.press({ key: 'th-up' })
  expect(await status()).toContain('threshold 95%')
  for (let i = 0; i < 12; i += 1) await dash.press({ key: 'th-down' })
  expect(await status()).toContain('threshold 50%')
  await dash.unmount()
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`key pane saves by Button, shows only the masked key, and can re-enter or delete on ${surface}`, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on)
    mock.env(on, { HOME: '/home/test' })
    const files = new Map<string, string>()
    const hook = on as unknown as (name: string, fn: ($: unknown, e: never) => unknown) => void
    const seen: string[] = []
    hook('fs.write', (_$, e: never) => {
      seen.push(JSON.stringify(e).replace(/sk-ant-[A-Za-z0-9_-]+/g, 'KEY'))
      const a = e as { path: string; content?: string; data?: string; text?: string }
      files.set(a.path, String(a.content ?? a.data ?? a.text ?? ''))
      return { value: undefined }
    })
    hook('fs.read', (_$, e: never) => {
      const text = files.get((e as { path: string }).path)
      if (text === undefined) throw new Error('ENOENT')
      return { value: text }
    })
    hook('http.fetch', () => ({ value: { ok: true, status: 200, text: '{"data":[]}', headers: {} } }))
    const opened: string[] = []
    hook('ui.open', (_$, e: never) => {
      opened.push((e as { id: string }).id)
      return { value: undefined }
    })
    hook('ui.close', () => ({ value: undefined }))
    hook('ui.toast', () => ({ value: undefined }))
    const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123'
    const PANE = {
      plugin: 'api-router',
      surface,
      component: 'Pane',
      props: { title: 'API 키 입력', isFocused: true, bodyColumns: 70, placement: 'dock' },
      requestId: 'api-router-key',
    }
    const pane = await $.ui.mount(PANE as never)
    await pane.input({ key: 'apikey', text: KEY, kind: 'change' } as never)
    await pane.press({ key: 'save' })
    expect([...files.values()].join('') + ' <- ' + seen.join(' | ')).toContain(KEY)
    expect(opened).toContain('api-router')
    expect(await pane.find({ type: 'Input' })).toBeUndefined()
    const drawn = JSON.stringify(await pane.drawn())
    expect(drawn).toContain('sk-ant-api…0123')
    expect(drawn).not.toContain(KEY)
    expect(await pane.find({ type: 'Text', text: /연결됐어요/ })).toBeDefined()
    await pane.press({ key: 'again' })
    expect(await pane.find({ type: 'Input' })).toBeDefined()
    await pane.press({ key: 'cancel' })
    await pane.press({ key: 'ask-wipe' })
    await pane.press({ key: 'wipe' })
    expect(await pane.find({ type: 'Input' })).toBeDefined()
    expect([...files.values()].join('')).not.toContain(KEY)
    await pane.unmount()

    const widget = await $.ui.mount({
      plugin: 'api-router',
      surface,
      component: 'Pane',
      props: { title: 'API 라우터', isFocused: false, bodyColumns: 30, placement: 'widget' },
      requestId: 'api-router',
    } as never)
    expect(await widget.drawn()).toMatchObject({ type: 'Box' })
    await widget.unmount()
  })
}

test('the band switch turns API routing on and off by hand', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('prompt.compose', () => ({ sections: [] }))
  const hook = on as unknown as (name: string, fn: () => unknown) => void
  hook('ui.toast', () => ({ value: undefined }))
  const band = await $.ui.mount({
    plugin: 'api-router',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 140 },
  } as never)
  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(false)
  await band.press({ key: 'band-switch' })
  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(true)
  expect(JSON.stringify(await band.drawn())).toContain('API ON')
  await band.press({ key: 'band-switch' })
  expect(hasRouting(await $.prompt.compose(COMPOSE))).toBe(false)
  expect(JSON.stringify(await band.drawn())).toContain('API OFF')
  await band.unmount()
})

test('remaining credit shows on the band and can be set from the dashboard', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { balance: { amount: 50.00, at: 1, spentAt: 0 } })
  mock.env(on, { HOME: '/home/test' })
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 140 },
  } as never)
  expect(await band.find({ type: 'Text', text: /^~\$50\.00$/ })).toBeDefined()
  await band.unmount()
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 70, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  expect(await dash.find({ type: 'Text', text: /남은 API 크레딧/ })).toBeDefined()
  await dash.press({ key: 'sec-credit' })
  await dash.press({ key: 'balance-edit' })
  await dash.input({ key: 'balance', text: '$42.00' } as never)
  expect(await dash.find({ type: 'Text', text: /~\$42\.00/ })).toBeDefined()
  await dash.unmount()
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the dashboard shows the weekly tile and all usage windows on ${surface}`, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on)
    mock.env(on, { HOME: '/home/test' })
    const dash = await $.ui.mount({
      plugin: 'api-router', surface, component: 'Pane',
      props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
      requestId: 'api-router',
    } as never)
    expect(await dash.find({ type: 'Text', text: surface === 'terminal' ? /● 대기/ : /^대기$/ })).toBeDefined()
    await dash.press({ key: 'sec-usage' })
    await dash.press({ key: 'sec-settings' })
    expect(await dash.find({ type: 'Text', text: /남은 양이 20% 이하/ })).toBeDefined()
    expect(await dash.find({ type: 'Text', text: /구독 사용량 한눈에/ })).toBeDefined()
    expect(await dash.find({ type: 'Text', text: /5시간/ })).toBeDefined()
    expect(await dash.find({ type: 'Text', text: /Fable 주간/ })).toBeDefined()
    const drawn = JSON.stringify(await dash.drawn())
    expect(drawn).not.toMatch(/[ᴗ﹏ᗜ]|Mochi/)
    if (surface === 'desktop') expect(drawn).toContain('data:image/gif;base64,')
    // The desktop leaves a drawing of ~250K characters undrawn: stay well under it.
    expect(drawn.length).toBeLessThan(200_000)
    await dash.unmount()
  })
}

test('the dashboard chooses which items the band shows', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  const band = async () => $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 160 },
  } as never)
  await dash.press({ key: 'sec-settings' })
  let b = await band()
  expect(await b.find({ type: 'Button', key: 'band-switch' })).toBeDefined()
  expect(await b.find({ type: 'Button', key: 'band-dash' })).toBeDefined()
  await b.unmount()
  await dash.press({ key: 'band-switch' })
  await dash.press({ key: 'band-dash' })
  b = await band()
  expect(await b.find({ type: 'Button', key: 'band-switch' })).toBeUndefined()
  expect(await b.find({ type: 'Button', key: 'band-dash' })).toBeUndefined()
  expect(await b.find({ type: 'Button', key: 'band-key' })).toBeDefined()
  await b.unmount()
  await dash.press({ key: 'band-switch' })
  b = await band()
  expect(await b.find({ type: 'Button', key: 'band-switch' })).toBeDefined()
  await b.unmount()
  await dash.unmount()
})

test('API ON puts the API money first; OFF puts the plan usage first; auto shows its switch point', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const mount = () => $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 200 },
  } as never)
  let b = await mount()
  let txt = JSON.stringify(await b.drawn())
  expect(txt).toContain('주간 20% 남으면 API')
  expect(txt.indexOf('–')).toBeLessThan(txt.indexOf('~$50.00'))
  await b.press({ key: 'band-switch' })
  await b.unmount()
  b = await mount()
  txt = JSON.stringify(await b.drawn())
  expect(txt).toContain('API ON')
  expect(txt).not.toContain('남으면 API')
  expect(txt.indexOf('~$50.00')).toBeLessThan(txt.indexOf('5h'))
  await b.unmount()
})

test('Fable weekly comes from the sign-in usage endpoint through an authorize handle', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const seen: { url: string; auth?: string }[] = []
  on('session.authorize', () => ({ value: { handle: 'h-1', kind: 'bearer' as const } }))
  on('http.fetch', (_$, e) => {
    seen.push({ url: e.url, auth: (e.init as { auth?: string } | undefined)?.auth })
    return { value: {
      status: 200, ok: true, headers: {},
      text: JSON.stringify({
        limits: [
          { kind: 'weekly_all', percent: 86 },
          { kind: 'weekly_scoped', percent: 93, percent_precise: 92.7, resets_at: '2026-12-05T09:00:00Z', scope: { model: { display_name: 'Fable' } } },
        ],
      }),
    } }
  })
  const out = await $.command.run({ command: 'api-router', args: 'status' } as never)
  expect(String((out as { text?: string }).text)).toContain('Fable 주간: 93%')
  expect(seen.map(x => x.url)).toEqual(['https://api.anthropic.com/api/oauth/usage'])
  expect(seen[0]!.auth).toBe('h-1')
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 200 },
  } as never)
  const txt = JSON.stringify(await band.drawn())
  expect(txt).toContain('Fable 93%')
  expect(txt.indexOf('5h')).toBeLessThan(txt.indexOf('Fable 93%'))
  await band.unmount()
})

test('with API OFF the batch tool refuses and sends nothing', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  let fetched = 0
  on('http.fetch', () => {
    fetched += 1
    return { deny: 'no network in tests' }
  })
  await $.command.run({ command: 'api-router', args: 'off' } as never)
  const r = await $.tool.call({ tool: 'mcp__api-router__api_batch_submit', items: [{ id: 'a', prompt: 'hi' }] } as never)
  expect(JSON.stringify(r)).toContain('OFF')
  expect(fetched).toBe(0)
})

test('console figures set both baselines, and setting one leaves the other', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const status = async () => String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  await $.command.run({ command: 'api-router', args: 'balance 50.00 80.00' } as never)
  let text = await status()
  expect(text).toContain('promo left (estimate): $80.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  await $.command.run({ command: 'api-router', args: 'balance $80' } as never)
  text = await status()
  expect(text).toContain('promo left (estimate): $80.00')
  expect(text).toContain('purchased credit left (estimate): $80.00')
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 120, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  await dash.press({ key: 'sec-credit' })
  expect(JSON.stringify(await dash.drawn())).toContain('콘솔 $80.00 (12/04)')
  await dash.unmount()
})

test('commands reach the API with no model turn, even with routing OFF', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const urls: string[] = []
  const bodies: string[] = []
  on('fs.read', () => ({ value: 'sk-ant-PLACEHOLDER-여기에-키-입력' }))
  on('http.fetch', (_$, e) => {
    urls.push(e.url)
    bodies.push(String((e.init as { body?: unknown } | undefined)?.body ?? ''))
    if (e.url.endsWith('/messages/batches')) return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ id: 'msgbatch_abc123' }) } }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } }) } }
  })
  await $.command.run({ command: 'api-router', args: 'off' } as never)
  const ask = String(((await $.command.run({ command: 'api-router', args: 'ask haiku ping' } as never)) as { text?: string }).text)
  expect(ask).toContain('pong')
  expect(bodies[0]).toContain('claude-haiku-5-5')
  const batch = String(((await $.command.run({ command: 'api-router', args: 'batch hello there' } as never)) as { text?: string }).text)
  expect(batch).toContain('/api-router result msgbatch_abc123')
  expect(urls).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages/batches'])
})

test('immediate calls draw on the promo first; only the overflow lowers purchased credit', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('fs.read', () => ({ value: 'sk-ant-PLACEHOLDER-여기에-키-입력' }))
  // Opus input is $4 per million tokens: 5M input tokens cost $20 per call.
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 5_000_000, output_tokens: 0 } }) } }))
  const status = async () => String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  const ask = () => $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  let text = await status()
  expect(text).toContain('promo left (estimate): $80.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  await ask()
  text = await status()
  expect(text).toContain('promo left (estimate): $60.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  expect(text).toContain('immediate calls (est.): $20.00')
  await ask()
  await ask()
  text = await status()
  expect(text).toContain('promo left (estimate): $20.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  // $100 spent in all: the promo's $80 is gone and the last $20 came out of purchased credit.
  await ask()
  await ask()
  text = await status()
  expect(text).toContain('promo left (estimate): $0.00')
  expect(text).toContain('purchased credit left (estimate): $30.00')
})

test('after the promo expires, new spend lowers purchased credit by its full amount', { options: MINE }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('fs.read', () => ({ value: 'sk-ant-PLACEHOLDER-여기에-키-입력' }))
  // Opus input is $4 per million tokens: 5M input tokens cost $20 per call.
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 5_000_000, output_tokens: 0 } }) } }))
  const status = async () => String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  const ask = () => $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  await ask()
  let text = await status()
  expect(text).toContain('promo left (estimate): $60.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  // The promo expires on 12-11 with $60 still unspent; what it had absorbed ($20) stays absorbed.
  await clock.advance(8 * 86_400_000)
  text = await status()
  expect(text).toContain('promo left (estimate): $0.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
  await ask()
  text = await status()
  expect(text).toContain('purchased credit left (estimate): $30.00')
  await ask()
  text = await status()
  expect(text).toContain('purchased credit left (estimate): $10.00')
})

test('a baseline saved from empty options gives way once the options are filled in', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  // What an install saved when it first loaded with no options set.
  mock.store(on, { promoBase: { amount: 0, at: 0, batchAt: 0 }, balance: { amount: 0, at: 0, spentAt: 0 } })
  mock.env(on, { HOME: '/home/test' })
  const text = String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  expect(text).toContain('promo left (estimate): $80.00')
  expect(text).toContain('purchased credit left (estimate): $50.00')
})

test('delegate setting changes the routing note and survives as the override', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  on('prompt.compose', () => ({ sections: [] }))
  await $.command.run({ command: 'api-router', args: 'on' } as never)
  const facts = { model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: ['Agent'], outputStyle: null, traits: [] } as never
  await $.command.run({ command: 'api-router', args: 'delegate auto' } as never)
  let sections = (await $.prompt.compose(facts)).sections.map(x => x.text).join('\n')
  expect(sections).toContain('do not ask')
  await $.command.run({ command: 'api-router', args: 'delegate off' } as never)
  sections = (await $.prompt.compose(facts)).sections.map(x => x.text).join('\n')
  expect(sections).toContain('do not hand it to api-worker')
  const r = await $.command.run({ command: 'api-router', args: 'status' } as never)
  expect(JSON.stringify(r)).toContain('delegate to api-worker: off')
})

test('routing level changes how much the routing note sends to the API', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  on('prompt.compose', () => ({ sections: [] }))
  const facts = { model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: ['Agent'], outputStyle: null, traits: [] } as never
  await $.command.run({ command: 'api-router', args: 'on' } as never)
  const note = async () => (await $.prompt.compose(facts)).sections.map(x => x.text).join('\n')
  expect(await note()).toContain('Routing level 2')
  await $.command.run({ command: 'api-router', args: 'level 1' } as never)
  expect(await note()).toContain('Routing level 1')
  await $.command.run({ command: 'api-router', args: 'level 3' } as never)
  expect(await note()).toContain('Routing level 3')
  expect(await note()).toContain('operator mode')
  expect(await note()).toContain('never to Explore')
  const r = await $.command.run({ command: 'api-router', args: 'status' } as never)
  expect(JSON.stringify(r)).toContain('routing level: 3')
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  await dash.press({ key: 'sec-settings' })
  await dash.press({ key: 'level-2' })
  expect(await note()).toContain('Routing level 2')
  await dash.unmount()
})

test('a running api-worker shows as a chip on the band, then as finished for 5 seconds', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'worker-1' }))
  on('turn.complete', () => ({ text: 'done' }))
  // What the mod said on the status line and in toasts, as the engine was handed it.
  const said: string[] = []
  on('ui.status', (_$: unknown, e: { text?: string }) => (said.push(`status ${e.text ?? '(cleared)'}`), { value: undefined }))
  on('ui.toast', (_$: unknown, e: { text?: string }) => (said.push(`toast ${e.text ?? ''}`), { value: undefined }))
  const mount = () =>
    $.ui.mount({
      plugin: 'api-router',
      surface: 'desktop',
      component: 'AbovePrompt',
      props: { hasSurvey: false, bodyColumns: 140 },
    } as never)

  let band = await mount()
  expect(JSON.stringify(await band.drawn())).not.toMatch(/api-worker/)
  await band.unmount()

  await $.agent.spawn({ prompt: 'Count the files.', description: '파일 세기', subagentType: 'api-router:api-worker' } as never)
  band = await mount()
  expect(JSON.stringify(await band.drawn())).toMatch(/api-worker/)
  expect(await band.find({ type: 'Text', text: /⠋ api-worker 작업 중 · 0초 · 파일 세기 · 0단계/ })).toBeDefined()
  // The controls stay where they were.
  expect(await band.find({ type: 'Button', key: 'band-switch' })).toBeDefined()
  expect(await band.find({ type: 'Button', key: 'band-key' })).toBeDefined()
  await band.unmount()

  // Narrow: the chip keeps its short form.
  const narrow = await $.ui.mount({
    plugin: 'api-router',
    surface: 'desktop',
    component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 30 },
  } as never)
  expect(await narrow.find({ type: 'Text', text: /^⠋ api-worker 0단계$/ })).toBeDefined()
  await narrow.unmount()

  const done = await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't1', agentId: 'worker-1', reason: 'end_turn' } as never)
  expect((done as { text: string }).text).toBe('done')
  band = await mount()
  expect(await band.find({ type: 'Text', text: /✅ api-worker 끝/ })).toBeDefined()
  await band.unmount()
  // Still there just before 5 seconds, gone once they pass.
  await clock.advance(4900)
  band = await mount()
  expect(await band.find({ type: 'Text', text: /✅ api-worker 끝/ })).toBeDefined()
  await band.unmount()
  await clock.advance(200)
  expect(said).toEqual([
    'status 🛠 api-worker 작업 중 · 0단계 · ~$0.00',
    'status ✅ api-worker 끝 · 0단계 · ~$0.00',
    'toast api-worker 끝: 0단계 · ~$0.00',
    'status (cleared)',
  ])
  band = await mount()
  expect(JSON.stringify(await band.drawn())).not.toMatch(/api-worker/)
  await band.unmount()
})

// A worker's model request answered by a fake API: each reply is one step of the worker's loop.
// deadTimers: the clock moves but no $.clock.after ever fires, as after a hot reload that dropped them.
const workerSetup = ($: never, on: never, replies: object[], deadTimers = false) => {
  const base = Date.parse('2026-12-04T00:00:00Z')
  let t = base
  const clock = deadTimers ? { advance: async (ms: number) => void (t += ms) } : mock.clock(on, { now: base })
  if (deadTimers) {
    const h = on as (name: string, fn: () => unknown) => void
    h('clock.now', () => ({ value: t }))
    h('clock.after', () => ({ deny: 'reloaded' }))
  }
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const hook = on as (name: string, fn: (...a: never[]) => unknown) => void
  hook('fs.read', () => ({ value: 'sk-ant-PLACEHOLDER-여기에-키-입력' }))
  hook('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'worker-1' }))
  hook('session.messages', () => ({ value: [{ role: 'user', content: [{ type: 'text', text: 'Edit it.' }] }] }))
  hook('ui.status', () => ({ value: undefined }))
  hook('ui.toast', () => ({ value: undefined }))
  let n = 0
  hook('http.fetch', () => {
    const reply = replies[Math.min(n++, replies.length - 1)]
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ...reply, usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }) } }
  })
  const $$ = $ as unknown as { agent: { spawn: (x: never) => Promise<unknown> }; turn: { step: (x: never) => AsyncGenerator<unknown, unknown> }; ui: { mount: (x: never) => Promise<{ find: (x: never) => Promise<unknown>; drawn: () => Promise<unknown>; unmount: () => Promise<void> }> } }
  const spawn = () => $$.agent.spawn({ prompt: 'Edit it.', description: '고치기', subagentType: 'api-router:api-worker' } as never)
  let index = 0
  const step = async () => {
    const gen = $$.turn.step({ turnId: 't1', index: index++, model: 'claude-sonnet-5-5', messageCount: 1, agentId: 'worker-1' } as never)
    for (;;) if ((await gen.next()).done) break
  }
  const chip = async (width = 140) => {
    const band = await $$.ui.mount({ plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: width } } as never)
    const texts = JSON.stringify(await band.drawn()).match(/(?:⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏|✅|🛠) api-worker[^"]*/g) ?? []
    await band.unmount()
    return texts[0] ?? null
  }
  return { clock, spawn, step, chip }
}

test('a worker that ends with end_turn alone, with no turn.complete, still disappears after 5 seconds', async ($, on) => {
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'text', text: 'finished' }], stop_reason: 'end_turn' }])
  await w.spawn()
  expect(await w.chip()).toMatch(/api-worker 작업 중/)
  await w.step()
  expect(await w.chip()).toMatch(/^✅ api-worker 끝/)
  await w.clock.advance(4900)
  expect(await w.chip()).toMatch(/^✅ api-worker 끝/)
  await w.clock.advance(200)
  expect(await w.chip()).toBeNull()
})

test('a finished entry hides at render once 5 seconds pass, even if no timer removed it', async ($, on) => {
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'text', text: 'finished' }], stop_reason: 'end_turn' }], true)
  await w.spawn()
  await w.step()
  expect(await w.chip()).toMatch(/^✅/)
  // The removal timer is refused (as a reload would), so only the render's own check hides it.
  await w.clock.advance(5000)
  expect(await w.chip()).toBeNull()
})

test('entries a reload left behind are dropped by session.start', async ($, on) => {
  // A reload kills pending timers: here none ever fires, so nothing removes an entry.
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'text', text: 'finished' }], stop_reason: 'end_turn' }], true)
  const h = on as never as (n: string, f: () => unknown) => void
  h('session.usage', () => ({ value: { rateLimits: undefined } }))
  for (const name of ['agent.register', 'command.register', 'tool.register']) h(name, () => ({ value: undefined }))
  h('session.start', () => ({ cwd: '/work' }))
  const start = () => ($ as unknown as { session: { start: (x: never) => Promise<unknown> } }).session.start({ cwd: '/work', surface: 'desktop', isInteractive: true } as never)
  await w.spawn()
  // It runs, then 10 minutes pass with no step and no timer: a leftover that still draws as running.
  await w.clock.advance(10 * 60_000)
  expect(await w.chip()).toMatch(/api-worker 작업 중/)
  await start()
  expect(await w.chip()).toBeNull()
  // A finished one, caught within its 5 seconds: the reload drops it too.
  await w.spawn()
  await w.step()
  expect(await w.chip()).toMatch(/^✅ api-worker 끝/)
  await start()
  expect(await w.chip()).toBeNull()
})

test('a running worker spins and shows what it is doing', async ($, on) => {
  const w = workerSetup($ as never, on as never, [
    { content: [{ type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: '/a/b/register.tsx', old_string: 'x', new_string: 'y' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' },
  ])
  await w.spawn()
  const first = await w.chip()
  await w.clock.advance(850)
  const second = await w.chip()
  expect(first).toMatch(/^⠋ api-worker 작업 중 · 0초/)
  expect(second).toMatch(/^⠙ api-worker 작업 중 · 0초|^⠙ api-worker 작업 중 · 1초/)
  expect(second).not.toBe(first)
  await w.step()
  expect(await w.chip()).toContain('Edit register.tsx')
  // Narrow: the chip steps down to its short form, but the three controls stay.
  const narrow = await $.ui.mount({ plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 40 } } as never)
  expect((await narrow.findAll({ type: 'Button' })).length).toBe(3)
  expect(await narrow.find({ type: 'Button', key: 'band-dash' })).toBeDefined()
  expect(await narrow.find({ type: 'Button', key: 'band-key' })).toBeDefined()
  expect(await narrow.find({ type: 'Button', key: 'band-switch' })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /api-worker \d+단계$/ })).toBeDefined()
  await narrow.unmount()
  // Finished: no spinner, and the loop stops (the chip is gone five seconds later).
  await w.step()
  expect(await w.chip()).toMatch(/^✅ api-worker 끝/)
  await w.clock.advance(5100)
  expect(await w.chip()).toBeNull()
})

test('the dashboard reads usage, then credit, then routing, with the settings last', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  for (const arg of ['off', 'on']) {
    await $.command.run({ command: 'api-router', args: arg } as never)
    const dash = await $.ui.mount({
      plugin: 'api-router', surface: 'desktop', component: 'Pane',
      props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
      requestId: 'api-router',
    } as never)
    // The open state is an atom, so the second round starts with every section already open.
    if (arg === 'off') for (const id of ['usage', 'credit', 'route', 'settings']) await dash.press({ key: `sec-${id}` })
    const txt = JSON.stringify(await dash.drawn())
    const at = (s: string) => txt.indexOf(s)
    for (const s of ['① 구독 사용량', '② 남은 API 크레딧', '③ 라우팅', '④ 설정']) expect(at(s)).toBeGreaterThan(-1)
    expect(at('① 구독 사용량')).toBeLessThan(at('② 남은 API 크레딧'))
    expect(at('② 남은 API 크레딧')).toBeLessThan(at('③ 라우팅'))
    expect(at('③ 라우팅')).toBeLessThan(at('④ 설정'))
    // The settings rows sit under ④, not in the top card.
    expect(at('ON일 때 보낼 양')).toBeGreaterThan(at('④ 설정'))
    expect(at('자동 전환 기준')).toBeGreaterThan(at('④ 설정'))
    if (arg === 'off') expect(txt).toContain('API 남은 돈')
    await dash.unmount()
  }
})

test('folded sections keep one graph and a summary line; the button opens and folds the details', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  const has = async (text: RegExp) => (await dash.find({ type: 'Text', text })) !== undefined
  // Folded by default: summary lines and one graph per section are there, the details are not.
  expect(await has(/5시간 – · 주간 –/)).toBe(true)
  expect(await has(/⏱ 5시간/)).toBe(true)
  expect(await has(/라우팅 요약/)).toBe(true)
  expect(await has(/최근 7일 API 지출/)).toBe(false)
  expect(await has(/남은 API 크레딧/)).toBe(true)
  expect(await has(/Fable 주간/)).toBe(false)
  expect(await has(/7일 합계/)).toBe(false)
  expect(await has(/콘솔 잔액/)).toBe(false)
  // MINE has promo left, so the folded ② leads with the promo card and hides the purchased-credit card.
  expect(await has(/^프로모 크레딧$/)).toBe(true)
  expect(await has(/^남은 API 크레딧$/)).toBe(false)
  expect(await has(/ON일 때 보낼 양/)).toBe(false)
  expect(await dash.find({ type: 'Button', key: 'sec-usage' })).toBeDefined()
  await dash.press({ key: 'sec-usage' })
  expect(await has(/Fable 주간/)).toBe(true)
  expect(await has(/⏱ 5시간/)).toBe(true)
  expect(await has(/ON일 때 보낼 양/)).toBe(false)
  await dash.press({ key: 'sec-credit' })
  expect(await has(/콘솔 잔액/)).toBe(true)
  await dash.press({ key: 'sec-route' })
  expect(await has(/최근 7일 API 지출/)).toBe(true)
  expect(await has(/7일 합계/)).toBe(true)
  expect(await has(/라우팅 요약/)).toBe(true)
  await dash.press({ key: 'sec-usage' })
  expect(await has(/Fable 주간/)).toBe(false)
  expect(await has(/⏱ 5시간/)).toBe(true)
  await dash.unmount()
})

const mountPane = ($: any) =>
  $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)

test('folded ② leads with the promo while it is left', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.env(on, { HOME: '/home/test' })
  mock.store(on)
  const dash = await mountPane($)
  const has = async (text: RegExp) => (await dash.find({ type: 'Text', text })) !== undefined
  expect(await has(/^프로모 크레딧$/)).toBe(true)
  expect(await has(/^~\$80\.00$/)).toBe(true)
  expect(await has(/프로모 ~\$80\.00 · API ~\$50\.00/)).toBe(true)
  expect(await has(/콘솔 잔액/)).toBe(false)
  expect(await has(/^남은 API 크레딧$/)).toBe(false)
  expect(await has(/배치는 프로모부터/)).toBe(false)
  expect(await has(/D-\d+/)).toBe(false)
  // Opened: the full promo card comes first, then the purchased-credit card.
  await dash.press({ key: 'sec-credit' })
  const txt = JSON.stringify(await dash.drawn())
  expect(txt.indexOf('프로모 크레딧')).toBeGreaterThan(-1)
  expect(txt.indexOf('프로모 크레딧')).toBeLessThan(txt.indexOf('콘솔 잔액'))
  await dash.unmount()
})

test('folded ② switches to the API credit once the promo is used up', { options: { ...MINE, promoBalance: 0 } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.env(on, { HOME: '/home/test' })
  // The console reads $0.00 of promo left; the purchased credit is still $50.
  mock.store(on)
  const dash = await mountPane($)
  const has = async (text: RegExp) => (await dash.find({ type: 'Text', text })) !== undefined
  expect(await has(/^남은 API 크레딧$/)).toBe(true)
  expect(await has(/^~\$50\.00$/)).toBe(true)
  expect(await has(/API ~\$50\.00 · 프로모 소진/)).toBe(true)
  expect(await has(/^프로모 크레딧$/)).toBe(false)
  expect(await has(/콘솔 잔액/)).toBe(false)
  await dash.unmount()
})
