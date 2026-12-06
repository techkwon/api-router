import { expect, mock, test as baseTest } from 'claude-code/testing'
import type { TestBody, TestOptions } from 'claude-code/testing'
import { bandWidthOf, normalizeCommandArg, parseAppleLanguages, pickLang, syncPrompt } from '../hooks/register'

// Fake key built at runtime so no source line holds a full key-shaped literal (secret scanners).
const fakeKey = (tail = '') => 'sk-ant-' + 'test-FAKE-KEY-' + 'x'.repeat(20) + tail

// An in-memory disk for $.fs: the shared ledger and any other file live in `files`; a read of a path not
// there answers `fallback` (the key file text) when given, else fails as a missing file. Two tests' `$`
// handed the same `files` share one ledger, as two sessions on one computer do.
type Disk = Map<string, string>
const ledgerFs = (on: unknown, fallback?: string, files: Disk = new Map()) => {
  const hook = on as (name: string, fn: ($: unknown, e: never) => unknown) => void
  // On Windows the engine hands paths over resolved (`/home/test/x` arrives as `C:\home\test\x`):
  // the disk keys them in the POSIX form the tests write.
  const posix = (p: string) => (typeof p === 'string' ? p.replace(/^[A-Za-z]:(?=[\\/])/, '').replace(/\\/g, '/') : p)
  const arg = (e: never) => {
    const a = e as unknown as { path: string; from: string; to: string; content?: unknown; data?: unknown; text?: unknown }
    return { ...a, path: posix(a.path), from: posix(a.from), to: posix(a.to) }
  }
  hook('fs.read', (_$, e) => {
    const t = files.get(arg(e).path)
    if (t !== undefined) return { value: t }
    if (fallback !== undefined && !arg(e).path.includes('ledger.json')) return { value: fallback }
    throw new Error('ENOENT')
  })
  hook('fs.write', (_$, e) => {
    const a = arg(e)
    files.set(a.path, String(a.content ?? a.data ?? a.text ?? ''))
    return { value: undefined }
  })
  hook('fs.exists', (_$, e) => ({ value: files.has(arg(e).path) }))
  // Served here whole: beneath its hooks the engine would raise fs.write on `from` (empty) before the
  // copy reads it, which this in-memory disk would take for the content.
  hook('fs.rename', (_$, e) => {
    const a = arg(e)
    if (!files.has(a.from)) throw new Error('ENOENT')
    files.set(a.to, files.get(a.from)!)
    files.delete(a.from)
    return { value: undefined }
  })
  hook('fs.remove', (_$, e) => {
    files.delete(arg(e).path)
    return { value: undefined }
  })
  return files
}

// Shared setup: every test runs with the Korean UI unless it says otherwise (its own
// `options.uiLanguage` wins), so the Korean assertions below hold whatever the machine's locale.
const test = (name: string, ...rest: readonly [TestBody] | readonly [TestOptions, TestBody]) => {
  const [opts, body] = rest.length === 1 ? [{} as TestOptions, rest[0]] : rest
  baseTest(name, { ...opts, options: { uiLanguage: 'ko', ...opts.options } }, body)
}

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
  expect(String((status as { text?: string }).text)).toContain('라우팅 ON')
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
  expect(text).toContain('프로모 남은 금액(추정): $80.00, D-7')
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
    await keyPane.input({ key: 'apikey', text: fakeKey(), kind: 'change' } as never)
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
  expect(await status()).toContain('전환 기준 80%')
  await dash.press({ key: 'sec-usage' })
  await dash.press({ key: 'sec-settings' })
  await dash.press({ key: 'th-up' })
  expect(await status()).toContain('전환 기준 85%')
  expect(await dash.find({ type: 'Text', text: /전환 기준 85%/ })).toBeDefined()
  for (let i = 0; i < 5; i += 1) await dash.press({ key: 'th-up' })
  expect(await status()).toContain('전환 기준 95%')
  for (let i = 0; i < 12; i += 1) await dash.press({ key: 'th-down' })
  expect(await status()).toContain('전환 기준 50%')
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
    const KEY = fakeKey('0123')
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
    expect(drawn).toContain('sk-ant-tes…0123')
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
  // The dashboard button has no toggle: it is always on.
  expect(await dash.find({ type: 'Button', key: 'band-dash' })).toBeUndefined()
  expect(await dash.find({ type: 'Text', text: /대시보드 버튼은 항상 켜져 있어요/ })).toBeDefined()
  await dash.press({ key: 'band-switch' })
  b = await band()
  expect(await b.find({ type: 'Button', key: 'band-switch' })).toBeUndefined()
  expect(await b.find({ type: 'Button', key: 'band-dash' })).toBeDefined()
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
          { kind: 'session', percent: 12, resets_at: '2026-12-04T03:00:00Z' },
          { kind: 'weekly_all', percent: 86, resets_at: '2026-12-08T00:00:00Z' },
          { kind: 'weekly_scoped', percent: 93, percent_precise: 92.7, resets_at: '2026-12-05T09:00:00Z', scope: { model: { display_name: 'Fable' } } },
        ],
      }),
    } }
  })
  const out = await $.command.run({ command: 'api-router', args: 'status' } as never)
  const outText = String((out as { text?: string }).text)
  expect(outText).toContain('Fable 주간: 93%')
  // No session reading yet: the endpoint's weekly_all fills the overall weekly.
  expect(outText).toContain('주간: 86%, 초기화 2026-12-08T00:00:00Z')
  expect(outText).not.toContain('아직 못 읽었어요')
  expect(seen.map(x => x.url)).toEqual(['https://api.anthropic.com/api/oauth/usage'])
  expect(seen[0]!.auth).toBe('h-1')
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 200 },
  } as never)
  const txt = JSON.stringify(await band.drawn())
  expect(txt).toContain('Fable 93%')
  expect(txt).toContain('86%')
  expect(txt).toContain('12%')
  expect(txt.indexOf('5h')).toBeLessThan(txt.indexOf('Fable 93%'))
  await band.unmount()
})

test('a session reading wins over the usage endpoint\'s weekly_all and 5-hour', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('session.usage', () => ({ value: { rateLimits: [
    { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-12-09T00:00:00Z' },
    { kind: 'five_hour', percentUsed: 7, resetsAt: '2026-12-04T05:00:00Z' },
  ] } as never }))
  on('session.authorize', () => ({ value: { handle: 'h-1', kind: 'bearer' as const } }))
  on('http.fetch', () => ({ value: {
    status: 200, ok: true, headers: {},
    text: JSON.stringify({ limits: [
      { kind: 'session', percent: 55 },
      { kind: 'weekly_all', percent: 86 },
    ] }),
  } }))
  const h = on as never as (n: string, f: () => unknown) => void
  for (const name of ['agent.register', 'command.register', 'tool.register']) h(name, () => ({ value: undefined }))
  h('ui.status', () => ({ value: undefined }))
  h('session.start', () => ({ cwd: '/work' }))
  await ($ as unknown as { session: { start: (x: never) => Promise<unknown> } }).session.start({ cwd: '/work', surface: 'desktop', isInteractive: true } as never)
  const out = String((await $.command.run({ command: 'api-router', args: 'status' } as never) as { text?: string }).text)
  expect(out).toContain('주간: 41%')
  expect(out).not.toContain('86%')
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 200 },
  } as never)
  const txt = JSON.stringify(await band.drawn())
  expect(txt).toContain('41%')
  expect(txt).toContain('7%')
  expect(txt).not.toContain('55%')
  expect(txt).not.toContain('86%')
  await band.unmount()
})

test('an empty promo expiry means no expiry: promo stays active and shows no D--', { options: { ...MINE, promoExpires: '' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const out = String((await $.command.run({ command: 'api-router', args: 'status' } as never) as { text?: string }).text)
  expect(out).toContain('프로모 남은 금액(추정): $80.00, 만료일 미설정')
  expect(out).not.toContain('D-')
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns: 200 },
  } as never)
  const txt = JSON.stringify(await band.drawn())
  expect(txt).toContain('~$80.00')
  expect(txt).not.toContain('만료"')
  expect(txt).not.toContain('D--')
  await band.unmount()
})

test('with promoBudget 0 the status command has no promo line', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const out = String((await $.command.run({ command: 'api-router', args: 'status' } as never) as { text?: string }).text)
  expect(out).not.toContain('프로모 남은')
})

test('status reports the usage endpoint\'s failure with its HTTP status', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('session.authorize', () => ({ value: { handle: 'h-1', kind: 'bearer' as const } }))
  on('http.fetch', () => ({ value: { status: 401, ok: false, headers: {}, text: '{"error":"unauthorized"}' } }))
  const out = String((await $.command.run({ command: 'api-router', args: 'status' } as never) as { text?: string }).text)
  expect(out).toContain('사용량 주소: 실패 HTTP 401 (마지막 성공: 없음)')
})

test('status reports a healthy usage endpoint with its age', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('session.authorize', () => ({ value: { handle: 'h-1', kind: 'bearer' as const } }))
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ limits: [] }) } }))
  const out = String((await $.command.run({ command: 'api-router', args: 'status' } as never) as { text?: string }).text)
  expect(out).toContain('사용량 주소: 정상 (방금)')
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
  expect(text).toContain('프로모 남은 금액(추정): $80.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  await $.command.run({ command: 'api-router', args: 'balance $80' } as never)
  text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $80.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $80.00')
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
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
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
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  // Opus input is $4 per million tokens: 5M input tokens cost $20 per call.
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 5_000_000, output_tokens: 0 } }) } }))
  const status = async () => String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  const ask = () => $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  let text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $80.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  await ask()
  text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $60.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  expect(text).toContain('즉시 호출(추정): $20.00')
  await ask()
  await ask()
  text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $20.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  // $100 spent in all: the promo's $80 is gone and the last $20 came out of purchased credit.
  await ask()
  await ask()
  text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $0.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $30.00')
})

test('after the promo expires, new spend lowers purchased credit by its full amount', { options: MINE }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  // Opus input is $4 per million tokens: 5M input tokens cost $20 per call.
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 5_000_000, output_tokens: 0 } }) } }))
  const status = async () => String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  const ask = () => $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  await ask()
  let text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $60.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  // The promo expires on 12-11 with $60 still unspent; what it had absorbed ($20) stays absorbed.
  await clock.advance(8 * 86_400_000)
  text = await status()
  expect(text).toContain('프로모 남은 금액(추정): $0.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
  await ask()
  text = await status()
  expect(text).toContain('구매 크레딧 남은 금액(추정): $30.00')
  await ask()
  text = await status()
  expect(text).toContain('구매 크레딧 남은 금액(추정): $10.00')
})

test('a baseline saved from empty options gives way once the options are filled in', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  // What an install saved when it first loaded with no options set.
  mock.store(on, { promoBase: { amount: 0, at: 0, batchAt: 0 }, balance: { amount: 0, at: 0, spentAt: 0 } })
  mock.env(on, { HOME: '/home/test' })
  const text = String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
  expect(text).toContain('프로모 남은 금액(추정): $80.00')
  expect(text).toContain('구매 크레딧 남은 금액(추정): $50.00')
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
  expect(JSON.stringify(r)).toContain('api-worker 위임: off')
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
  expect(JSON.stringify(r)).toContain('라우팅 강도: 3')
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
const workerSetup = ($: never, on: never, replies: object[], deadTimers = false, history: object[] = [{ role: 'user', content: [{ type: 'text', text: 'Edit it.' }] }]) => {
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
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  hook('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'worker-1' }))
  hook('session.messages', () => ({ value: history }))
  hook('ui.status', () => ({ value: undefined }))
  hook('ui.toast', () => ({ value: undefined }))
  let n = 0
  const bodies: Record<string, any>[] = []
  hook('http.fetch', (_$: never, e: { init?: { body?: unknown } }) => {
    if (typeof e?.init?.body === 'string') bodies.push(JSON.parse(e.init.body))
    const reply = replies[Math.min(n++, replies.length - 1)]
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ ...reply, usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }) } }
  })
  const $$ = $ as unknown as { agent: { spawn: (x: never) => Promise<unknown> }; turn: { step: (x: never) => AsyncGenerator<unknown, unknown> }; ui: { mount: (x: never) => Promise<{ find: (x: never) => Promise<unknown>; drawn: () => Promise<unknown>; unmount: () => Promise<void> }> } }
  const spawn = () => $$.agent.spawn({ prompt: 'Edit it.', description: '고치기', subagentType: 'api-router:api-worker' } as never)
  let index = 0
  const step = async () => {
    const gen = $$.turn.step({ turnId: 't1', index: index++, model: 'claude-sonnet-5-5', messageCount: 1, agentId: 'worker-1' } as never)
    for (;;) {
      const r = await gen.next()
      if (r.done) return r.value as { answer: string; stopReason: string; toolUses: unknown[] }
    }
  }
  const chip = async (width = 200) => {
    const band = await $$.ui.mount({ plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: width } } as never)
    const texts = JSON.stringify(await band.drawn()).match(/(?:⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏|✅|🛠) api-worker[^"]*/g) ?? []
    await band.unmount()
    return texts[0] ?? null
  }
  return { clock, spawn, step, chip, bodies }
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

const CUT_SENTENCE = 'Your previous reply was cut off at the output limit. Make smaller changes: use Edit with short old/new strings, never rewrite a large file in one Write.'

test('a reply cut at max_tokens is sent again with 64000 tokens and a hint, and the second answer is used', async ($, on) => {
  const w = workerSetup($ as never, on as never, [
    { content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: {} }], stop_reason: 'max_tokens' },
    { content: [{ type: 'text', text: 'small edits done' }], stop_reason: 'end_turn' },
  ])
  await w.spawn()
  const r = await w.step()
  expect(r.answer).toBe('small edits done')
  expect(r.stopReason).toBe('end_turn')
  expect(w.bodies.length).toBe(2)
  expect(w.bodies[0]!.max_tokens).toBe(16000)
  expect(w.bodies[1]!.max_tokens).toBe(64000)
  expect(JSON.stringify(w.bodies[0]!.system)).not.toContain(CUT_SENTENCE)
  expect(JSON.stringify(w.bodies[1]!.system)).toContain(CUT_SENTENCE)
  expect(JSON.stringify(w.bodies[0]!.system)).toContain('several small Edit calls')
})

// Auto mode's server classifier never saw an API-key step, so it answers 'ask' (no verdict) for its tool calls.
for (const [verdict, id, want] of [
  ['ask', 'tu-api', 'person'],
  ['ask', 'tu-other', 'unchanged'],
  ['allow', 'tu-api', 'unchanged'],
  ['deny', 'tu-api', 'unchanged'],
] as const) {
  test(`tool.judge: classifier ${verdict} on ${id === 'tu-api' ? 'a call from an API step' : 'a call the subscription made'} is ${want}`, async ($, on) => {
    const w = workerSetup($ as never, on as never, [
      { content: [{ type: 'tool_use', id: 'tu-api', name: 'Bash', input: { command: 'node -v' } }], stop_reason: 'tool_use' },
    ])
    const hook = on as unknown as (name: string, fn: () => unknown) => void
    hook('tool.judge', () => ({ decision: verdict, reason: 'classifier' }))
    await w.spawn()
    const r = await w.step()
    expect(r.toolUses.length).toBe(1)
    const judge = ($ as unknown as { tool: { judge: (x: never) => Promise<{ decision: string; reason?: string }> } }).tool.judge
    const got = await judge({ tool: 'Bash', input: { command: 'node -v' }, tool_use_id: id, agentId: 'worker-1' } as never)
    expect(got.decision).toBe(verdict)
    if (want === 'person') expect(got.reason).toContain('API 키')
    else expect(got.reason).toBe('classifier')
  })
}

test('a reply cut at max_tokens twice returns a text answer, never an empty one', async ($, on) => {
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: {} }], stop_reason: 'max_tokens' }])
  await w.spawn()
  const r = await w.step()
  expect(w.bodies.length).toBe(2)
  expect(r.answer.length).toBeGreaterThan(0)
  expect(r.answer).toContain('max_tokens')
  expect(r.toolUses.length).toBe(0)
})

test('a worker history that ends on an assistant text message is sent ending on a user message', async ($, on) => {
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }], false, [
    { role: 'user', content: [{ type: 'text', text: 'Edit it.' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Working on it.' }] },
  ])
  await w.spawn()
  await w.step()
  const sent = w.bodies[0]!.messages as { role: string }[]
  expect(sent[sent.length - 1]!.role).toBe('user')
  expect(JSON.stringify(sent)).not.toContain('Working on it.')
})

test('a history with only assistant messages gets a Continue. user message', async ($, on) => {
  const w = workerSetup($ as never, on as never, [{ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }], false, [
    { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }] },
  ])
  await w.spawn()
  await w.step()
  const sent = w.bodies[0]!.messages as { role: string; content: { text?: string }[] }[]
  expect(sent.length).toBe(1)
  expect(sent[0]!.role).toBe('user')
  expect(sent[0]!.content[0]!.text).toBe('Continue.')
})

// ---- Display language (phase 1: the band, the worker chip, the status line and toasts) ----

// Starts a session the way the engine does, so session.start resolves the language once.
// Hooks are registered on the first call only (they must precede the first use of `$`).
const hooked = new WeakSet<object>()
const startSession = async ($: unknown, on: unknown, statusHooked = false) => {
  const h = on as (n: string, f: () => unknown) => void
  if (!hooked.has(on as object)) {
    hooked.add(on as object)
    h('session.usage', () => ({ value: { rateLimits: undefined } }))
    for (const name of ['agent.register', 'command.register', 'tool.register', ...(statusHooked ? [] : ['ui.status'])]) h(name, () => ({ value: undefined }))
    h('session.start', () => ({ cwd: '/work' }))
  }
  await ($ as { session: { start: (x: never) => Promise<unknown> } }).session.start({ cwd: '/work', surface: 'desktop', isInteractive: true } as never)
}
const HANGUL = /[가-힣]/
const mountBand = ($: unknown, surface: 'terminal' | 'desktop', bodyColumns: number) =>
  ($ as { ui: { mount: (x: never) => Promise<{ drawn: () => Promise<unknown>; unmount: () => Promise<void> }> } }).ui.mount({
    plugin: 'api-router', surface, component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns },
  } as never)

for (const bodyColumns of [200, 140, 60, 30]) {
  test(`with uiLanguage en the band has no Hangul at ${bodyColumns} columns`, { options: { ...MINE, uiLanguage: 'en' } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { batchSpent: 1.6 })
    mock.env(on, { HOME: '/home/test', LANG: 'ko_KR.UTF-8' })
    await startSession($, on)
    for (const state of ['off', 'on']) {
      await $.command.run({ command: 'api-router', args: state } as never)
      for (const surface of ['terminal', 'desktop'] as const) {
        const band = await mountBand($, surface, bodyColumns)
        expect(JSON.stringify(await band.drawn())).not.toMatch(HANGUL)
        await band.unmount()
      }
    }
  })
}

test('with uiLanguage en a running worker chip reads "working", then "done"; the status line and toast are English', { options: { uiLanguage: 'en' } }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'worker-1' }))
  on('turn.complete', () => ({ text: 'done' }))
  const said: string[] = []
  on('ui.status', (_$: unknown, e: { text?: string }) => (said.push(`status ${e.text ?? '(cleared)'}`), { value: undefined }))
  on('ui.toast', (_$: unknown, e: { text?: string }) => (said.push(`toast ${e.text ?? ''}`), { value: undefined }))
  await startSession($, on, true)
  await $.agent.spawn({ prompt: 'Count the files.', description: 'Count files', subagentType: 'api-router:api-worker' } as never)
  const band = await mountBand($, 'desktop', 140)
  const running = JSON.stringify(await band.drawn())
  expect(running).toContain('api-worker working · 0s · Count files · 0 steps')
  expect(running).not.toMatch(HANGUL)
  await band.unmount()
  // Narrow: the short form.
  const narrow = await mountBand($, 'desktop', 30)
  expect(JSON.stringify(await narrow.drawn())).toContain('api-worker 0 steps')
  await narrow.unmount()
  await $.turn.complete({ answer: 'done', durationMs: 10, isAborted: false, turnId: 't1', agentId: 'worker-1', reason: 'end_turn' } as never)
  const done = await mountBand($, 'desktop', 140)
  const finished = JSON.stringify(await done.drawn())
  expect(finished).toContain('✅ api-worker done')
  expect(finished).not.toMatch(HANGUL)
  await done.unmount()
  await clock.advance(5100)
  expect(said).toEqual([
    'status (cleared)', // session.start clears what a reload left behind
    'status 🛠 api-worker working · 0 steps · ~$0.00',
    'status ✅ api-worker done · 0 steps · ~$0.00',
    'toast api-worker done: 0 steps · ~$0.00',
    'status (cleared)',
  ])
})

test('several running workers read "N running" in English', { options: { uiLanguage: 'en' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `worker-${++n}` }))
  on('ui.status', () => ({ value: undefined }))
  await startSession($, on, true)
  for (const d of ['one', 'two']) await $.agent.spawn({ prompt: 'x', description: d, subagentType: 'api-router:api-worker' } as never)
  const band = await mountBand($, 'desktop', 140)
  const txt = JSON.stringify(await band.drawn())
  expect(txt).toContain('api-worker 2 running')
  expect(txt).not.toMatch(HANGUL)
  await band.unmount()
})

// ---- Display language (phase 2: the dashboard pane) ----

const EN = { ...MINE, uiLanguage: 'en' } as const
// The dashboard in English: nothing it draws may hold Hangul. `drawn()` is the whole tree, text and labels alike.
const drawnText = async (dash: { drawn: () => Promise<unknown> }) => JSON.stringify(await dash.drawn())
const SECTIONS = ['usage', 'credit', 'route', 'settings'] as const

for (const surface of ['terminal', 'desktop'] as const) {
  test(`with uiLanguage en the dashboard has no Hangul, folded and with every section open, API ON and OFF, on ${surface}`, { options: EN }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { batchSpent: 1.6, askSpent: 0.4, batchCount: 3, daily: { '2026-12-03': 0.5, '2026-12-04': 1.5 } })
    mock.env(on, { HOME: '/home/test', LANG: 'ko_KR.UTF-8' })
    await startSession($, on)
    for (const state of ['on', 'off']) {
      await $.command.run({ command: 'api-router', args: state } as never)
      const dash = await $.ui.mount({
        plugin: 'api-router', surface, component: 'Pane',
        props: { title: 'API Router', isFocused: true, bodyColumns: 90, placement: 'dock' }, requestId: 'api-router',
      } as never)
      // All four sections folded.
      const folded = await drawnText(dash)
      expect(folded).not.toMatch(HANGUL)
      expect(folded).toContain('① Subscription usage')
      expect(folded).toContain('② API credit left')
      expect(folded).toContain('③ Routing (sent to the API)')
      expect(folded).toContain('④ Settings')
      expect(folded).toContain('More ▾')
      // Each one opened by its own toggle: the button turns into 'Less ▴' and the cards appear.
      for (const id of SECTIONS) {
        await dash.press({ key: `sec-${id}` })
        expect(await drawnText(dash)).not.toMatch(HANGUL)
      }
      const open = await drawnText(dash)
      expect(open).toContain('Less ▴')
      expect(open).not.toContain('More ▾')
      expect(open).toContain('Mon')
      expect(open).toMatch(/7-day total .* avg .*\/day/)
      expect(open).toContain('Subscription usage at a glance')
      expect(open).toContain('Items shown in the band above the chat')
      // Close them again for the next round (the state is shared across the loop).
      for (const id of SECTIONS) await dash.press({ key: `sec-${id}` })
      await dash.unmount()
    }
  })
}

// Promo budget > 0 (credit left, then used up), each with and without a key file (the key card, or the get-started card).
for (const [label, promoBalance, haveKey] of [
  ['promo credit left, key set', 80, true],
  ['promo credit used up, key set', 0, true],
  ['promo credit left, no key', 80, false],
  ['promo credit used up, no key', 0, false],
] as const) {
  test(`with uiLanguage en the dashboard has no Hangul: ${label}`, { options: { ...EN, promoBalance } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { batchSpent: 1.6, askSpent: 0.4, batchCount: 3, daily: { '2026-12-04': 2 } })
    mock.env(on, { HOME: '/home/test' })
    ledgerFs(on, haveKey ? fakeKey() : undefined)
    await startSession($, on)
    for (const state of ['on', 'off']) {
      await $.command.run({ command: 'api-router', args: state } as never)
      const dash = await mountPane($)
      const folded = await drawnText(dash)
      expect(folded).not.toMatch(HANGUL)
      expect(folded).toContain(promoBalance > 0 ? 'Promo' : 'promo used up')
      for (const id of SECTIONS) {
        await dash.press({ key: `sec-${id}` })
        expect(await drawnText(dash)).not.toMatch(HANGUL)
      }
      const open = await drawnText(dash)
      expect(open).toContain(haveKey ? 'API key' : 'Get started')
      expect(open).toContain('Promo credit')
      // Fold them again: the open state is shared by the next round.
      for (const id of SECTIONS) await dash.press({ key: `sec-${id}` })
      await dash.unmount()
    }
  })
}

test('with uiLanguage en the dashboard shows a promo with no expiry date, and an expired one, without Hangul', { options: { ...EN, promoExpires: '' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await startSession($, on)
  const dash = await mountPane($)
  await dash.press({ key: 'sec-credit' })
  const txt = await drawnText(dash)
  expect(txt).not.toMatch(HANGUL)
  expect(txt).toContain('no expiry set')
  await dash.unmount()
})

test('with uiLanguage ko the dashboard keeps its Korean section titles and buttons', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await startSession($, on)
  const dash = await mountPane($)
  const txt = await drawnText(dash)
  for (const ko of ['① 구독 사용량', '② 남은 API 크레딧', '③ 라우팅 (API로 보낸 일)', '④ 설정', '자세히 ▾']) expect(txt).toContain(ko)
  await dash.press({ key: 'sec-route' })
  expect(await drawnText(dash)).toMatch(/7일 합계 .* 하루 평균/)
  await dash.unmount()
})

// pickLang reads the JS locale (Intl's resolved locale, then navigator.language) before any env var, so a PC whose
// JS locale is ko decides Korean whatever LANG says. The test engine freezes Intl and the hook module reads it directly,
// so it cannot be stubbed here; the expectation follows the same source instead and stays right on every machine.
const jsLocaleIsKorean = () => {
  const intl = Intl.DateTimeFormat().resolvedOptions().locale
  const nav = (globalThis as { navigator?: { language?: string } }).navigator?.language
  return [intl, nav].some(v => /^ko([-_.@]|$)/i.test(String(v ?? '').trim()))
}

// Auto detection reads LC_ALL, LC_MESSAGES, LANG through $.env.get; mock.env answers those.
// The machine's own time zone is the last source, so the empty-env case pins the cached OS language (en-US) to stay machine-independent.
for (const [vars, want, store] of [
  [{ LANG: 'ko_KR.UTF-8' }, 'ko', {}],
  [{ LANG: 'en_US.UTF-8' }, 'en', {}],
  [{ LC_ALL: 'en_US.UTF-8', LANG: 'ko_KR.UTF-8' }, 'en', {}],
  [{ LC_ALL: 'ko_KR.UTF-8', LANG: 'en_US.UTF-8' }, 'ko', {}],
  [{}, 'en', { osLang: 'en-US' }],
  // Empty environment, as in the app on a Korean Mac: the OS language read at an earlier session.start decides.
  [{}, 'ko', { osLang: 'ko-KR' }],
] as const) {
  test(`uiLanguage auto with ${JSON.stringify(vars)} and store ${JSON.stringify(store)} gives ${want === 'ko' ? 'Korean' : 'English'}`, { options: { uiLanguage: 'auto' } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, store)
    mock.env(on, { HOME: '/home/test', ...vars })
    await startSession($, on)
    const band = await mountBand($, 'terminal', 140)
    const txt = JSON.stringify(await band.drawn())
    await band.unmount()
    if (want === 'ko' || jsLocaleIsKorean()) expect(txt).toMatch(HANGUL)
    else expect(txt).not.toMatch(HANGUL)
  })
}

test('uiLanguage auto reads the OS language through $.process when nothing else decides, and keeps it in the store', { options: { uiLanguage: 'auto' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const ran: string[][] = []
  on('process.run', (_$, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '(\n    "ko-KR",\n    "en-KR"\n)\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await startSession($, on)
  const band = await mountBand($, 'terminal', 140)
  const txt = JSON.stringify(await band.drawn())
  await band.unmount()
  // The empty environment gave nothing, so the command ran once and its first entry decided.
  expect(ran).toEqual([['defaults', 'read', '-g', 'AppleLanguages']])
  expect(txt).toMatch(HANGUL)
  // Cached in the store: a second session.start does not run it again.
  await startSession($, on)
  expect(ran.length).toBe(1)
})

test('the OS command does not run when the environment already says a language', { options: { uiLanguage: 'auto' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test', LANG: 'en_US.UTF-8' })
  let ran = 0
  on('process.run', () => (ran += 1, { value: { exitCode: 0, stdout: '"ko-KR"', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await startSession($, on)
  expect(ran).toBe(0)
})

test('pickLang follows the order: setting, JS locale, env, OS language, time zone, English', () => {
  // (1) the Claude Code setting beats everything
  expect(pickLang({ setting: 'English', intlLocale: 'ko-KR', env: ['ko_KR.UTF-8'], timeZone: 'Asia/Seoul' })).toBe('en')
  expect(pickLang({ setting: 'korean', env: ['en_US.UTF-8'] })).toBe('ko')
  expect(pickLang({ setting: '  ', env: ['en_US.UTF-8'] })).toBe('en')
  // (2) a Korean JS locale decides; an English one is no evidence
  expect(pickLang({ intlLocale: 'ko-KR', env: ['en_US.UTF-8'] })).toBe('ko')
  expect(pickLang({ navLang: 'ko', env: [] })).toBe('ko')
  expect(pickLang({ intlLocale: 'en-US', osLang: 'ko-KR' })).toBe('ko')
  // (3) env: the first one set wins
  expect(pickLang({ env: [undefined, '', 'ko_KR.UTF-8'], osLang: 'en-US' })).toBe('ko')
  expect(pickLang({ env: ['en_US.UTF-8', undefined, 'ko_KR.UTF-8'] })).toBe('en')
  // (4) the OS language, before the time zone
  expect(pickLang({ env: [], osLang: 'ko-KR', timeZone: 'America/New_York' })).toBe('ko')
  expect(pickLang({ env: [], osLang: 'en-US', timeZone: 'Asia/Seoul' })).toBe('en')
  expect(pickLang({ env: [undefined, undefined, undefined], osLang: 'en-KR', timeZone: 'Asia/Seoul' })).toBe('en')
  // (5) the time zone
  expect(pickLang({ env: [], timeZone: 'Asia/Seoul' })).toBe('ko')
  expect(pickLang({ timeZone: 'Asia/Tokyo' })).toBe('en')
  // (6) nothing at all
  expect(pickLang({})).toBe('en')
})

test('parseAppleLanguages takes the first entry', () => {
  expect(parseAppleLanguages('(\n    "ko-KR",\n    "en-KR"\n)\n')).toBe('ko-KR')
  expect(parseAppleLanguages('(\n    en,\n    ko\n)\n')).toBe('en')
  expect(parseAppleLanguages('')).toBe('')
})

test('/api-router lang overrides the option, is stored, and a new session reads it back', { options: { uiLanguage: 'ko' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await startSession($, on)
  let band = await mountBand($, 'terminal', 140)
  expect(JSON.stringify(await band.drawn())).toMatch(HANGUL)
  await band.unmount()
  const r = await $.command.run({ command: 'api-router', args: 'lang en' } as never)
  expect(String((r as { text?: string }).text)).toContain('English')
  band = await mountBand($, 'terminal', 140)
  expect(JSON.stringify(await band.drawn())).not.toMatch(HANGUL)
  await band.unmount()
  // A restart (session.start again) keeps the stored choice over the option.
  await startSession($, on)
  band = await mountBand($, 'terminal', 140)
  expect(JSON.stringify(await band.drawn())).not.toMatch(HANGUL)
  await band.unmount()
  // auto goes back to the option (ko here).
  await $.command.run({ command: 'api-router', args: 'lang auto' } as never)
  band = await mountBand($, 'terminal', 140)
  expect(JSON.stringify(await band.drawn())).toMatch(HANGUL)
  await band.unmount()
})

// ---- Display language (phase 3: command outputs and the key pane) ----

const runCmd = async ($: { command: { run: (x: never) => Promise<unknown> } }, args: string) =>
  String(((await $.command.run({ command: 'api-router', args } as never)) as { text?: string }).text)

test('with uiLanguage en every /api-router command answers without Hangul; lang ko answers in Korean', { options: { ...MINE, uiLanguage: 'en' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test', LANG: 'ko_KR.UTF-8' })
  ledgerFs(on, fakeKey())
  const opened: string[] = []
  on('ui.open', ((_$: unknown, e: unknown) => { opened.push(JSON.stringify(e)); return { value: undefined } }) as never)
  on('http.fetch', (_$, e) => {
    if (e.url.endsWith('/messages/batches')) return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ id: 'msgbatch_abc123' }) } }
    return { value: { status: 500, ok: false, headers: {}, text: JSON.stringify({ error: { type: 'api_error', message: 'boom' } }) } }
  })
  await startSession($, on)
  const outs: Record<string, string> = {}
  for (const args of ['status', 'help', 'bogus', 'on', 'off', 'auto', 'level 2', 'delegate ask', 'delegate auto', 'delegate off', 'main on', 'main off', 'main auto', 'balance 50.00 80.00', 'balance abc', 'balance 50.00 x.y', 'key', 'ask haiku ping', 'batch hello', 'result msgbatch_abc123', 'lang en']) {
    outs[args] = await runCmd($, args)
    expect(outs[args], `output of "${args}"`).not.toMatch(HANGUL)
    expect(outs[args].length, `output of "${args}"`).toBeGreaterThan(0)
  }
  expect(outs.status).toContain('promo left (estimate)')
  expect(outs.status).toContain('Fable weekly: no reading yet')
  expect(outs.help).toContain('lang auto|ko|en')
  expect(outs.bogus).toContain('Unknown command')
  expect(opened.join('')).toContain('Enter API key')
  expect(outs['balance abc']).toContain('as a number')
  // Switching to Korean answers in Korean, and the status line follows.
  const ko = await runCmd($, 'lang ko')
  expect(ko).toMatch(HANGUL)
  expect(ko).toContain('한국어')
  expect(await runCmd($, 'status')).toContain('프로모 남은 금액(추정)')
  expect(await runCmd($, 'help')).toMatch(HANGUL)
})

test('with uiLanguage en the key pane has no Hangul in any view', { options: { uiLanguage: 'en' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await startSession($, on)
  const pane = () =>
    $.ui.mount({
      plugin: 'api-router', surface: 'desktop', component: 'Pane',
      props: { title: 'Enter API key', isFocused: true, bodyColumns: 70, placement: 'dock' },
      requestId: 'api-router-key',
    } as never)
  // Entering view: no key yet, with each format verdict.
  let keyPane = await pane()
  expect(JSON.stringify(await keyPane.drawn())).not.toMatch(HANGUL)
  await keyPane.input({ key: 'apikey', text: 'not-a-key', kind: 'change' } as never)
  expect(JSON.stringify(await keyPane.drawn())).not.toMatch(HANGUL)
  await keyPane.input({ key: 'apikey', text: 'sk-ant-short', kind: 'change' } as never)
  expect(JSON.stringify(await keyPane.drawn())).not.toMatch(HANGUL)
  await keyPane.input({ key: 'apikey', text: fakeKey(), kind: 'change' } as never)
  expect(JSON.stringify(await keyPane.drawn())).not.toMatch(HANGUL)
  await keyPane.unmount()
})

test('with uiLanguage en the key pane has no Hangul once a key is on file: saved, checked, failed, confirm', { options: { uiLanguage: 'en' } }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, fakeKey())
  let ok = true
  on('http.fetch', () => ({ value: ok ? { status: 200, ok: true, headers: {}, text: '{}' } : { status: 401, ok: false, headers: {}, text: JSON.stringify({ error: { type: 'authentication_error', message: 'bad key' } }) } }))
  await startSession($, on)
  const keyPane = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'Enter API key', isFocused: true, bodyColumns: 70, placement: 'dock' },
    requestId: 'api-router-key',
  } as never)
  const clean = async (label: string) => expect(JSON.stringify(await keyPane.drawn()), label).not.toMatch(HANGUL)
  await clean('saved')
  await keyPane.press({ key: 'retry' })
  await clean('checked ok')
  ok = false
  await keyPane.press({ key: 'retry' })
  await clean('check failed')
  await keyPane.press({ key: 'ask-wipe' })
  await clean('confirm')
  expect(await keyPane.find({ type: 'Text', text: /Delete the saved key/ })).toBeDefined()
  await keyPane.unmount()
})

// api_set_balance / /api-router sync. Figures are made up (12.34 / 56.78) and built at runtime.
const SETTING = { credit: 12.34, promo: 56.78, promoTotal: 100, promoExpires: '2026-12-11T00:00:00+09:00' } as const
const callSet = ($: { tool: { call: (x: never) => Promise<unknown> } }, input: Record<string, unknown>) =>
  $.tool.call({ tool: 'mcp__api-router__api_set_balance', ...input } as never)

test('api_set_balance sets both baselines, the promo total and expiry; status, band and dashboard use them', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  // No promoBudget / promoExpires options: the tool's values stand in for them.
  const before = await runCmd($, 'status')
  expect(before).not.toContain('프로모 남은 금액')
  const r = await callSet($, SETTING)
  const out = JSON.stringify(r)
  expect(out).toContain('$12.34')
  expect(out).toContain('$56.78')
  expect(out).toContain('$100.00')
  expect(out).toContain('D-7')
  const status = await runCmd($, 'status')
  expect(status).toContain('프로모 남은 금액(추정): $56.78, D-7')
  expect(status).toContain('구매 크레딧 남은 금액(추정): $12.34')
  const band = await $.ui.mount({ plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 160 } } as never)
  expect(JSON.stringify(await band.drawn())).toContain('12.34')
  await band.unmount()
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  await dash.press({ key: 'sec-credit' })
  expect(await dash.find({ type: 'Text', text: /콘솔 잔액 \$12\.34/ })).toBeDefined()
  expect(await dash.find({ type: 'Text', text: /프로모 ~\$56\.78 · D-7/ })).toBeDefined()
  expect(await dash.find({ type: 'Text', text: /\/api-router sync/ })).toBeDefined()
  await dash.unmount()
})

test('api_set_balance beats the options and works with only credit', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await callSet($, { credit: 12.34 })
  let status = await runCmd($, 'status')
  expect(status).toContain('구매 크레딧 남은 금액(추정): $12.34')
  expect(status).toContain('D-7')
  await callSet($, { credit: 12.34, promo: 56.78, promoExpires: '2026-12-20T00:00:00+09:00' })
  status = await runCmd($, 'status')
  expect(status).toContain('프로모 남은 금액(추정): $56.78, D-16')
})

test('the second api_set_balance reports actual vs estimated spend since the first (ko and en)', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  // Opus input is $4 per million tokens: 1M input tokens cost $4 per call.
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 1_000_000, output_tokens: 0 } }) } }))
  const first = JSON.stringify(await callSet($, { credit: 50, promo: 40 }))
  // No earlier sync: no comparison line yet, in the tool result or in status.
  expect(first).not.toContain('지난 동기화')
  expect(first).not.toContain('Since last sync')
  expect(await runCmd($, 'status')).not.toContain('지난 동기화')
  // $8 of ask spend the mod sees (2 x $4); the console then shows $10 less (50/40 -> 45/35).
  await $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  await $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  const second = JSON.stringify(await callSet($, { credit: 45, promo: 35 }))
  expect(second).toContain('지난 동기화 이후: 실제 ~$10.00 · 추정 ~$8.00 (추정이 20% 적음)')
  const status = await runCmd($, 'status')
  expect(status).toContain('지난 동기화 이후: 실제 ~$10.00 · 추정 ~$8.00 (추정이 20% 적음)')
  await runCmd($, 'lang en')
  expect(await runCmd($, 'status')).toContain('Since last sync: actual ~$10.00 · estimated ~$8.00 (estimate 20% low)')
  // A third sync with $4 more estimated spend but only $2 gone on the console: the estimate is high.
  await runCmd($, 'lang ko')
  await $.command.run({ command: 'api-router', args: 'ask opus ping' } as never)
  await runCmd($, 'balance 44 34')
  expect(await runCmd($, 'status')).toContain('지난 동기화 이후: 실제 ~$2.00 · 추정 ~$4.00 (추정이 100% 많음)')
})

test('api_set_balance rejects bad input and changes nothing', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  await callSet($, { credit: 12.34 })
  const bads: Record<string, unknown>[] = [
    {},
    { credit: -1 },
    { credit: Number.NaN },
    { credit: Number.POSITIVE_INFINITY },
    { credit: '12.34' },
    { credit: 12.34, promo: -5 },
    { credit: 12.34, promo: Number.NaN },
    { credit: 12.34, promoTotal: -100 },
    { credit: 12.34, promo: 60, promoTotal: 50 },
    { credit: 12.34, promoExpires: 'not a date' },
    { credit: 99, promoExpires: '' },
    { credit: 99, promoExpires: 20261211 },
  ]
  for (const bad of bads) {
    const r = JSON.stringify(await callSet($, bad))
    expect(r, JSON.stringify(bad)).toMatch(/Nothing was set/)
  }
  const status = await runCmd($, 'status')
  expect(status).toContain('구매 크레딧 남은 금액(추정): $12.34')
  expect(status).not.toContain('$99.00')
})

test('/api-router sync: the prompt for the model, and the answer in ko and en', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  // The prompt text the command hands to the model.
  const kp = syncPrompt('ko')
  const ep = syncPrompt('en')
  for (const p of [kp, ep]) {
    expect(p).toContain('api_set_balance')
    expect(p).toContain('platform.claude.com/settings/billing')
  }
  expect(kp).toMatch(HANGUL)
  expect(ep).not.toMatch(HANGUL)
  expect(ep).toContain('read only the purchased credit balance')
  // A command run by a plugin is not typed by the person, so the host refuses the prompt and the
  // command answers with what to say to Claude; typed by the person it answers that Claude was asked.
  const ko = await runCmd($, 'sync')
  expect(ko).toMatch(HANGUL)
  expect(ko).toMatch(/콘솔 잔액 맞춰줘|Claude에게/)
  await runCmd($, 'lang en')
  const en = await runCmd($, 'sync')
  expect(en).not.toMatch(HANGUL)
  expect(en).toMatch(/sync my API balance from the console|Asked Claude/)
  expect(await runCmd($, 'help')).toContain('sync')
})

test('command words are case-insensitive and trimmed; free text is kept as typed', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const bodies: string[] = []
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  on('http.fetch', (_$, e) => {
    bodies.push(String((e.init as { body?: unknown } | undefined)?.body ?? ''))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } }) } }
  })
  const plain = await runCmd($, 'status')
  expect(plain).not.toContain('알 수 없는 명령')
  expect(await runCmd($, 'STATUS')).toBe(plain)
  expect(await runCmd($, ' Status ')).toBe(plain)
  // The fixed option words too.
  expect(await runCmd($, 'LANG EN')).toContain('English')
  expect(await runCmd($, '  Level 3 ')).toContain('Routing level: 3')
  expect(await runCmd($, 'DELEGATE AUTO')).toContain('Delegate to api-worker')
  expect(await runCmd($, 'Main Off')).toContain('stays on the subscription')
  expect(await runCmd($, 'bogus')).toContain('Unknown command')
  // The question text of ask is not lowercased, and the model word is.
  const ask = await runCmd($, 'ask OPUS Hello World')
  expect(ask).toContain('pong')
  expect(bodies[0]).toContain('claude-opus')
  expect(bodies[0]).toContain('Hello World')
  expect(bodies[0]).not.toContain('hello world')
  // Pure helper: keeps the text, ids and numbers untouched.
  expect(normalizeCommandArg(' ASK Opus  Mixed CASE text ')).toBe('ask opus  Mixed CASE text')
  expect(normalizeCommandArg('Batch Hello There')).toBe('batch Hello There')
  expect(normalizeCommandArg('RESULT msgbatch_AbC123')).toBe('result msgbatch_AbC123')
  expect(normalizeCommandArg('Balance $50.00 80')).toBe('balance $50.00 80')
  expect(normalizeCommandArg('')).toBe('')
})

// ---- Routing summary card: instant first, two-segment split, and status/dashboard agree ----

for (const lang of ['ko', 'en'] as const) {
  test(`routing summary (${lang}): instant spend first, 90%/10% split, and status shows the same figures`, { options: { ...MINE, uiLanguage: lang } }, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    // No startSession: the atoms were never loaded, so only the store holds the totals.
    mock.store(on, { askSpent: 9, batchSpent: 1, askCount: 42, batchCount: 3, daily: { '2026-12-04': 10 } })
    mock.env(on, { HOME: '/home/test' })
    if (lang === 'en') await $.command.run({ command: 'api-router', args: 'lang en' } as never)
    const status = String(((await $.command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
    const dash = await $.ui.mount({
      plugin: 'api-router', surface: 'desktop', component: 'Pane',
      props: { title: 'API Router', isFocused: true, bodyColumns: 90, placement: 'dock' }, requestId: 'api-router',
    } as never)
    const card = await drawnText(dash)
    const flat = card.replace(/"/g, '')
    if (lang === 'ko') {
      expect(status).toContain('배치 지출(추정): $1.00 / 즉시 호출(추정): $9.00')
      expect(card).toContain('즉시 호출 42회')
      expect(card).toContain('배치 3건')
      expect(card).toContain('즉시 90% · 배치 10%')
      expect(card).toContain('아낀 돈 = 배치를 정가 대비 반값으로 보낸 만큼 · 모두 추정, 실제 청구는 콘솔 기준')
    } else {
      expect(status).toContain('batch spent (est.): $1.00 / immediate calls (est.): $9.00')
      expect(card).toContain('Instant 42 calls')
      expect(card).toContain('Batch 3')
      expect(card).toContain('Instant 90% · Batch 10%')
      expect(card).toContain('Saved = half price on batch vs list price · all estimates; the Console is the source of truth')
      expect(card).not.toMatch(HANGUL)
    }
    // Instant is written before batch in the bold row.
    expect(flat.indexOf('~$9.00')).toBeGreaterThan(-1)
    expect(flat.indexOf('~$9.00')).toBeLessThan(flat.indexOf('~$1.00'))
    expect(card).not.toContain('배치 지출')
    await dash.unmount()
  })
}

test('instant calls are counted per ask and per api-worker run, not per step', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, 'sk-ant-PLACEHOLDER-여기에-키-입력')
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 10 } }) } }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'worker-1' }))
  await $.command.run({ command: 'api-router', args: 'ask haiku one' } as never)
  await $.command.run({ command: 'api-router', args: 'ask haiku two' } as never)
  await $.agent.spawn({ prompt: 'x', description: 'job', subagentType: 'api-router:api-worker' } as never)
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' }, requestId: 'api-router',
  } as never)
  expect(await drawnText(dash)).toContain('즉시 호출 3회')
  await dash.unmount()
})

test('the routing summary draws its bar and legend at zero spend, in ko and en', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const card = async (lang: string) => {
    await $.command.run({ command: 'api-router', args: `lang ${lang}` } as never)
    const dash = await $.ui.mount({
      plugin: 'api-router', surface: 'desktop', component: 'Pane',
      props: { title: 'API', isFocused: true, bodyColumns: 90, placement: 'dock' },
      requestId: 'api-router',
    } as never)
    await dash.press({ key: 'sec-route' })
    const drawn = JSON.stringify(await dash.drawn())
    await dash.unmount()
    return drawn
  }
  const ko = await card('ko')
  expect(ko).toContain('즉시 0% · 배치 0%')
  const en = await card('en')
  expect(en).toContain('Instant 0% · Batch 0%')
})

for (const stored of [{ credit: true }, { dash: false }, { dash: true, credit: true }]) {
  test(`a stored band list ${JSON.stringify(stored)} still shows the dashboard button`, async ($, on) => {
    mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
    mock.store(on, { bandHidden: stored })
    mock.env(on, { HOME: '/home/test' })
    const h = on as never as (n: string, f: () => unknown) => void
    h('session.usage', () => ({ value: { rateLimits: undefined } }))
    for (const name of ['agent.register', 'command.register', 'tool.register']) h(name, () => ({ value: undefined }))
    h('session.start', () => ({ cwd: '/work' }))
    await ($ as unknown as { session: { start: (x: never) => Promise<unknown> } }).session.start({ cwd: '/work', surface: 'desktop', isInteractive: true } as never)
    for (const surface of ['terminal', 'desktop'] as const) {
      const b = await $.ui.mount({ plugin: 'api-router', surface, component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 40 } } as never)
      expect(await b.find({ type: 'Button', key: 'band-dash' })).toBeDefined()
      await b.unmount()
    }
  })
}

test('desktop at a narrow width keeps the switch, key and dashboard button', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { bandHidden: { dash: true } })
  mock.env(on, { HOME: '/home/test' })
  for (const bodyColumns of [20, 30, 40]) {
    const b = await $.ui.mount({ plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns } } as never)
    for (const key of ['band-switch', 'band-key', 'band-dash']) expect(await b.find({ type: 'Button', key })).toBeDefined()
    await b.unmount()
  }
})

test('on the desktop the switch leads the band and the key then the dashboard end it at every width', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { batchSpent: 1.6 })
  mock.env(on, { HOME: '/home/test' })
  for (const bodyColumns of [40, 60, 80]) {
    const band = await $.ui.mount({
      plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt',
      props: { hasSurvey: false, bodyColumns },
    } as never)
    const keys = (await band.findAll({ type: 'Button' })).map(b => (b as { key?: string }).key)
    expect(keys[0]).toBe('band-switch')
    expect(keys.slice(-2)).toEqual(['band-key', 'band-dash'])
    await band.unmount()
  }
})

test('on the desktop at 60 columns the estimated width of the band fits the row', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { batchSpent: 1.6 })
  mock.env(on, { HOME: '/home/test' })
  const bodyColumns = 60
  const band = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'AbovePrompt',
    props: { hasSurvey: false, bodyColumns },
  } as never)
  // Walk the drawn tree with the same width helper: a Button is its label plus chrome (4) and the
  // hotkey-badge padding (5); a Text is its string plus 3; a gauge Box counts its width; each gap is 2.
  type Node = { type?: string; text?: string; label?: string; children?: Node[]; props?: { width?: number; label?: string; children?: unknown } }
  const sum = (n: Node | string | undefined): number => {
    if (n === undefined || n === null) return 0
    if (typeof n === 'string') return bandWidthOf(n) + 3
    const t = n.type
    const label = n.label ?? n.props?.label
    if (t === 'Button') return bandWidthOf(String(label ?? '')) + 4 + 5
    if (t === 'Text') return bandWidthOf(String(n.text ?? '')) + 3
    if (t === 'Box' && typeof n.props?.width === 'number' && !(n.children ?? []).length) return n.props.width
    return (n.children ?? []).reduce((a, c) => a + sum(c), 0)
  }
  const total = sum((await band.drawn()) as Node)
  expect(total).toBeGreaterThan(0)
  expect(total).toBeLessThanOrEqual(bodyColumns)
  await band.unmount()
})

// The key button in the band: shown only while a key is needed (no key, or the check failed).
const bandKeys = async ($: unknown, surface: 'terminal' | 'desktop', bodyColumns: number) => {
  const b = await ($ as { ui: { mount: (x: never) => Promise<{ findAll: (q: never) => Promise<unknown[]>; unmount: () => Promise<void> }> } }).ui.mount({
    plugin: 'api-router', surface, component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns },
  } as never)
  const keys = (await b.findAll({ type: 'Button' } as never)).map(x => (x as { key?: string }).key)
  await b.unmount()
  return keys
}

test('with a saved valid key the band has no key button and the dashboard button is last', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { batchSpent: 1.6 })
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, fakeKey())
  await startSession($, on)
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const bodyColumns of [30, 60, 140]) {
      const keys = await bandKeys($, surface, bodyColumns)
      expect(keys, `${surface} ${bodyColumns}`).not.toContain('band-key')
      expect(keys[0]).toBe('band-switch')
      expect(keys.at(-1)).toBe('band-dash')
    }
  }
})

test('with no key the key button sits right before the dashboard button', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on, { batchSpent: 1.6 })
  mock.env(on, { HOME: '/home/test' })
  await startSession($, on)
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const bodyColumns of [30, 60, 140]) {
      const keys = await bandKeys($, surface, bodyColumns)
      expect(keys.slice(-2), `${surface} ${bodyColumns}`).toEqual(['band-key', 'band-dash'])
    }
  }
})

test('when the key check fails the band shows the key button again', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T00:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  ledgerFs(on, fakeKey())
  let ok = true
  on('http.fetch', () => ({ value: ok ? { status: 200, ok: true, headers: {}, text: '{}' } : { status: 401, ok: false, headers: {}, text: JSON.stringify({ error: { type: 'authentication_error', message: 'bad key' } }) } }))
  await startSession($, on)
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' },
    requestId: 'api-router',
  } as never)
  await dash.press({ key: 'sec-settings' })
  await dash.press({ key: 'retry' })
  expect(await bandKeys($, 'desktop', 80)).not.toContain('band-key')
  ok = false
  await dash.press({ key: 'retry' })
  for (const surface of ['terminal', 'desktop'] as const) {
    expect((await bandKeys($, surface, 80)).slice(-2)).toEqual(['band-key', 'band-dash'])
  }
  // The key card stays on the dashboard so the key can be fixed there.
  expect(await dash.find({ type: 'Button', key: 'retry' })).toBeDefined()
  await dash.unmount()
})

// ── Shared ledger (~/.claude/api-router/ledger.json) ────────────────────────────────────────────
const LEDGER = '/home/test/.claude/api-router/ledger.json'
const ledgerOf = (files: Disk) => JSON.parse(files.get(LEDGER) ?? '{}') as Record<string, unknown>
const statusText = async ($: unknown) =>
  String(((await ($ as { command: { run: (x: never) => Promise<unknown> } }).command.run({ command: 'api-router', args: 'status' } as never)) as { text?: string }).text)
const PONG = JSON.stringify({ content: [{ type: 'text', text: 'pong' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 10 } })

test('spend one instance records lands in the shared ledger file, and what another wrote there is shown', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const files = ledgerFs(on, fakeKey())
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: PONG } }))
  await startSession($, on)
  await $.command.run({ command: 'api-router', args: 'ask haiku one' } as never)
  // This instance's spend is in the file, where a second instance (another session, a dev copy) reads it.
  const mine = ledgerOf(files)
  expect(mine.askCount).toBe(1)
  expect(Number(mine.askSpent)).toBeGreaterThan(0)
  // A second instance on the same computer writes the file; this one shows its figures, not a stale copy.
  files.set(LEDGER, JSON.stringify({ ...mine, batchSpent: 2.5, batchCount: 4 }))
  expect(await statusText($)).toContain('배치 지출(추정): $2.50')
  const dash = await $.ui.mount({
    plugin: 'api-router', surface: 'desktop', component: 'Pane',
    props: { title: 'API 라우터', isFocused: true, bodyColumns: 90, placement: 'dock' }, requestId: 'api-router',
  } as never)
  expect(await drawnText(dash)).toContain('배치 4건')
  await dash.unmount()
})

test('a missing ledger file is seeded once from this plugin\'s store; an existing one wins over the store', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on, { batchSpent: 1.6, askSpent: 0.4, batchCount: 3, askCount: 7, daily: { '2026-12-04': 2 }, lang: 'ko' })
  mock.env(on, { HOME: '/home/test' })
  const files = ledgerFs(on, fakeKey())
  expect(files.has(LEDGER)).toBe(false)
  await startSession($, on)
  const seeded = ledgerOf(files)
  expect(seeded.batchSpent).toBe(1.6)
  expect(seeded.askCount).toBe(7)
  expect(seeded.daily).toEqual({ '2026-12-04': 2 })
  // Preferences stay in the store, not the ledger.
  expect('lang' in seeded).toBe(false)
  // Now the file exists: the store's (older) figures are ignored.
  files.set(LEDGER, JSON.stringify({ batchSpent: 5, askSpent: 1, batchCount: 9, askCount: 11 }))
  await startSession($, on)
  expect(ledgerOf(files).batchSpent).toBe(5)
  expect(await statusText($)).toContain('배치 지출(추정): $5.00 / 즉시 호출(추정): $1.00')
})

test('interleaved increments all land: parallel calls here and a write from another instance in between', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on)
  mock.env(on, { HOME: '/home/test' })
  const files = ledgerFs(on, fakeKey())
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: PONG } }))
  await startSession($, on)
  const run = $.command.run as unknown as (x: never) => Promise<unknown>
  await Promise.all([
    run({ command: 'api-router', args: 'ask haiku one' } as never),
    run({ command: 'api-router', args: 'ask haiku two' } as never),
  ])
  const two = ledgerOf(files)
  expect(two.askCount).toBe(2)
  const one = Number(two.askSpent) / 2
  // Another instance adds 3 calls and $1 to the file; the next increment here starts from that, not from memory.
  files.set(LEDGER, JSON.stringify({ ...two, askCount: 5, askSpent: Number(two.askSpent) + 1 }))
  await run({ command: 'api-router', args: 'ask haiku three' } as never)
  const after = ledgerOf(files)
  expect(after.askCount).toBe(6)
  expect(Math.abs(Number(after.askSpent) - (one * 3 + 1)) < 1e-9).toBe(true)
})

test('a corrupt ledger file is moved aside and the router starts again from empty without crashing', { options: MINE }, async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-04T03:00:00Z') })
  mock.store(on, { batchSpent: 1.6 })
  mock.env(on, { HOME: '/home/test' })
  const files = ledgerFs(on, fakeKey())
  files.set(LEDGER, '{ not json')
  await startSession($, on)
  expect(await statusText($)).toContain('배치 지출(추정): $0.00')
  const aside = [...files.keys()].filter(k => k.startsWith(`${LEDGER}.bad-`))
  expect(aside.length).toBe(1)
  expect(files.get(aside[0] ?? "")).toBe('{ not json')
  // The store is not used again once the file existed; the new file parses.
  expect(() => JSON.parse(files.get(LEDGER) ?? '{}')).not.toThrow()
  expect(ledgerOf(files).batchSpent).toBeUndefined()
})
