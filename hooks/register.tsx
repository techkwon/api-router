import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepResult, TurnUsage } from 'claude-code'

import type { BandItem, Balance, PromoBase, KeyCheck, KeyStatus, KeyView, RouteMode, Weekly, WorkerRun } from '../types'
import { ICONS, type IconName, gifSvg } from './icons'

const weekly = atom({ plugin: 'api-router', key: 'weekly' } as const, null as Weekly)
const mode = atom({ plugin: 'api-router', key: 'mode' } as const, 'auto' as RouteMode)
const batchSpent = atom({ plugin: 'api-router', key: 'batchSpent' } as const, 0)
const askSpent = atom({ plugin: 'api-router', key: 'askSpent' } as const, 0)
const daily = atom({ plugin: 'api-router', key: 'daily' } as const, {} as Record<string, number>)
const keyStatus = atom({ plugin: 'api-router', key: 'keyStatus' } as const, {
  state: 'none',
  hint: '',
  message: '',
} as KeyStatus)
// The text typed into the key field lives only in this module, never in
// $.state (which other plugins can read), and is dropped on save or cancel.
let keyDraft = ''
const keyCheck = atom({ plugin: 'api-router', key: 'keyCheck' } as const, 'empty' as KeyCheck)
const keyView = atom({ plugin: 'api-router', key: 'keyView' } as const, 'auto' as KeyView)
const batchCount = atom({ plugin: 'api-router', key: 'batchCount' } as const, 0)
const thresholdOverride = atom({ plugin: 'api-router', key: 'thresholdOverride' } as const, null as number | null)
const routedAt = atom({ plugin: 'api-router', key: 'routedAt' } as const, 0)
const balance = atom({ plugin: 'api-router', key: 'balance' } as const, { amount: 0, at: 0, spentAt: 0 } as Balance)
const limits = atom({ plugin: 'api-router', key: 'limits' } as const, {} as Record<string, { percentUsed: number; resetsAt?: string }>)
const bandHidden = atom({ plugin: 'api-router', key: 'bandHidden' } as const, {} as Partial<Record<BandItem, boolean>>)
const BAND_ITEMS: { id: BandItem; label: string; icon: IconName }[] = [
  { id: 'status', label: '상태', icon: 'weekly' },
  { id: 'weekly', label: '주간 사용량', icon: 'weekly' },
  { id: 'fivehour', label: '5시간', icon: 'fivehour' },
  { id: 'fable', label: 'Fable', icon: 'fable' },
  { id: 'credit', label: '남은 크레딧', icon: 'credit' },
  { id: 'promo', label: '프로모', icon: 'promo' },
  { id: 'routing', label: '라우팅 상태', icon: 'routing' },
  { id: 'switch', label: 'API ON/OFF', icon: 'apion' },
  { id: 'key', label: '키 버튼', icon: 'key' },
  { id: 'dash', label: '대시보드 버튼', icon: 'dashboard' },
]
// The band's figures in the mode's order: API ON leads with the API money left,
// OFF with the Claude plan's usage (5-hour, weekly, Fable, as the dashboard lists them).
const bandFigures = (routing: boolean): BandItem[] =>
  routing
    ? ['promo', 'credit', 'weekly', 'fivehour', 'fable', 'status']
    : ['fivehour', 'weekly', 'fable', 'status', 'credit', 'promo']
// The whole row as it reads left to right: the switch, the figures, the routing chip, the buttons.
const bandOrder = (routing: boolean): BandItem[] => ['switch', ...bandFigures(routing), 'routing', 'key', 'dash']
const promoBase = atom({ plugin: 'api-router', key: 'promoBase' } as const, { amount: 0, at: 0, batchAt: 0 } as PromoBase)
const mainRoute = atom({ plugin: 'api-router', key: 'mainRoute' } as const, 'auto' as 'auto' | 'on' | 'off')
const balanceEdit = atom({ plugin: 'api-router', key: 'balanceEdit' } as const, false)
/** Which dashboard sections show their full cards (default: only the summary line). */
type DashSection = 'usage' | 'credit' | 'route' | 'settings'
const dashOpen = atom({ plugin: 'api-router', key: 'dashOpen' } as const, { usage: false, credit: false, route: false, settings: false } as Record<DashSection, boolean>)


const DASH = 'api-router'
const KEYPANE = 'api-router-key'
const KEYS_URL = 'https://platform.claude.com/settings/keys'
const BILLING_URL = 'https://platform.claude.com/settings/billing'

const API = 'https://api.anthropic.com/v1'
const VERSION = '2026-10-21'
const DEFAULT_MODEL = 'claude-opus-5-5'

// Standard USD per 1M tokens [input, output, cache read] (claude-api skill table, 2026-11-03);
// the Batch API bills half, a cache write 1.25x input. Haiku 5.5 doubles past 100K input
// ($0.50 / $2.50); its cache-read rate is not in the table, so 10% of input is assumed.
const PRICE: Record<string, [number, number, number]> = {
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
  'claude-fable-5-2': [8, 40, 0.2],
}
const MODELS = Object.keys(PRICE)

type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

const costOf = (model: string, u: Usage | undefined, factor: number): number => {
  let [inp, out, hit] = PRICE[model] ?? PRICE[DEFAULT_MODEL]!
  const fresh = u?.input_tokens ?? 0
  const written = u?.cache_creation_input_tokens ?? 0
  const read = u?.cache_read_input_tokens ?? 0
  if (model === 'claude-haiku-5-5' && fresh + written + read > 100_000) [inp, out, hit] = [0.5, 2.5, 0.05]
  return (((fresh + written * 1.25) * inp + read * hit + (u?.output_tokens ?? 0) * out) / 1e6) * factor
}

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter((b: { type?: string }) => b?.type === 'text')
        .map((b: { text?: string }) => b.text ?? '')
        .join('')
    : ''

const usd = (n: number) => `$${n.toFixed(2)}`

const dayKey = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10)

const clamp01 = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0))

// Pastel fills. Text drawn on one is always INK, so it reads in light and dark;
// text on the page itself keeps theme colors, which a pastel would wash out on white.
const PINK = '#F9A8D4'
const MINT = '#86EFAC'
const SKY = '#93C5FD'
const BUTTER = '#FDE68A'
const LAVENDER = '#C4B5FD'
const PEACH = '#FDBA74'
const INK = '#3F3F46'
// The empty part of a gauge: a light lavender-grey, so a bar reads as a soft pill, not a dark slab.
const TRACK = '#E9E7F2'

type Level = 'none' | 'calm' | 'near' | 'over'
type Mood = Level | 'party'

const levelOf = (hasReading: boolean, pct: number, threshold: number): Level =>
  !hasReading ? 'none' : pct >= threshold ? 'over' : pct >= threshold * 0.75 ? 'near' : 'calm'

const moodOf = (hasReading: boolean, pct: number, threshold: number, fresh: boolean): Mood =>
  fresh ? 'party' : levelOf(hasReading, pct, threshold)

// The status pill: one word for where the weekly window stands.
const FACE: Record<Mood, string> = {
  none: '대기',
  calm: '여유',
  near: '주의',
  over: '초과',
  party: '전환',
}
// The three windows shown: 5-hour, weekly, and Fable's own (any kind naming fable).
type Win = { id: string; icon: string; short: string; label: string; reading: { percentUsed: number; resetsAt?: string } | null }
const windowsOf = (all: Record<string, { percentUsed: number; resetsAt?: string }>): Win[] => {
  const fableKind = Object.keys(all).find(k => /fable/i.test(k))
  const others = Object.keys(all).filter(k => k !== 'five_hour' && k !== 'seven_day' && k !== fableKind && k !== 'spend_limit')
  return [
    { id: 'five_hour', icon: '⏱', short: '5h', label: '5시간', reading: all.five_hour ?? null },
    { id: 'seven_day', icon: '📅', short: '주간', label: '주간 (전체)', reading: all.seven_day ?? null },
    { id: fableKind ?? 'fable', icon: '🪶', short: 'Fable', label: 'Fable 주간', reading: fableKind ? all[fableKind]! : null },
    ...others.map(k => ({ id: k, icon: '📎', short: k, label: k, reading: all[k]! })),
  ]
}
const winFill = (pct: number) => (pct >= 90 ? PEACH : pct >= 70 ? BUTTER : MINT)
const winText = (pct: number) => (pct >= 90 ? 'error' : pct >= 70 ? 'warning' : 'success')

const STATUS_ICON: Record<Mood, IconName> = {
  none: 'status-none',
  calm: 'status-calm',
  near: 'status-near',
  over: 'status-over',
  party: 'status-party',
}
const LEVEL_EMOJI: Record<Level, string> = { none: '💤', calm: '🌱', near: '🌤', over: '🔥' }
const LEVEL_FILL: Record<Level, string> = { none: LAVENDER, calm: MINT, near: BUTTER, over: PEACH }
const LEVEL_TEXT: Record<Level, string> = { none: 'inactive', calm: 'success', near: 'warning', over: 'error' }

// Terminal cells a string takes, erring wide: Hangul, emoji and the symbol
// blocks emoji come from count two; a variation selector counts none.
const cellWidth = (s: string) => {
  let n = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0xfe0f || cp === 0x200d) continue
    n += cp > 0x2e7f || (cp >= 0x2600 && cp <= 0x27bf) ? 2 : 1
  }
  return n
}

const resetMs = (resetsAt: string | undefined): number => {
  if (!resetsAt) return Number.NaN
  if (/^\d+$/.test(resetsAt)) {
    const n = Number(resetsAt)
    return n < 1e12 ? n * 1000 : n
  }
  return Date.parse(resetsAt)
}

const countdown = (resetsAt: string | undefined, now: number): string => {
  const ms = resetMs(resetsAt) - now
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const min = Math.ceil(ms / 60_000)
  if (min < 60) return `${min}분 후`
  const hours = Math.round(min / 60)
  if (hours < 48) return `${hours}시간 후`
  return `${Math.round(hours / 24)}일 후`
}

const kst = (ms: number) => new Date(ms + 9 * 3_600_000)

const resetClock = (resetsAt: string | undefined): string => {
  const ms = resetMs(resetsAt)
  if (!Number.isFinite(ms)) return ''
  const iso = kst(ms).toISOString()
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)} ${iso.slice(11, 16)}`
}

const dayLabel = (day: string) => `${day.slice(5, 7)}/${day.slice(8, 10)} ${'일월화수목금토'[new Date(`${day}T00:00:00Z`).getUTCDay()]}`

const checkDraft = (raw: string): KeyCheck => {
  const v = raw.trim()
  if (v === '' || 'sk-ant-'.startsWith(v)) return 'empty'
  if (!v.startsWith('sk-ant-')) return 'bad'
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(v) ? 'ok' : /^sk-ant-[A-Za-z0-9_-]*$/.test(v) ? 'short' : 'bad'
}

type Elements = ReturnType<EngineInterface['ui']['resolve']>

// A gauge drawn with Boxes: a track `width` cells wide, a pastel fill, an
// optional one-cell marker (the threshold) laid over both, and an optional
// emoji cap right after the fill where the track has room for it.
function gauge(
  Box: Elements['Box'],
  fraction: number,
  width: number,
  color: string,
  marker?: number,
  Text?: Elements['Text'],
  cap?: string,
) {
  const full = Math.round(clamp01(fraction) * width)
  const mk = marker === undefined ? -1 : Math.min(width - 1, Math.max(0, Math.round(clamp01(marker) * width)))
  const capFits = Text !== undefined && cap !== undefined && full > 0 && full + 3 <= width && (mk < full || mk > full + 2)
  return (
    <Box position="relative" flexDirection="row" flexShrink={0} width={width} height={1} backgroundColor={TRACK}>
      {full > 0 ? <Box width={full} height={1} backgroundColor={color} /> : null}
      {capFits && Text ? <Text>{cap}</Text> : null}
      {mk >= 0 ? <Box position="absolute" top={0} left={mk} width={1} height={1} backgroundColor={INK} /> : null}
    </Box>
  )
}

const maskKey = (key: string) => `${key.slice(0, 10)}…${key.slice(-4)}`

type Cfg = {
  threshold: number
  promoBudget: number
  promoExpires: string
  keyFile: string
  creditBalance: number
  creditAsOf: string
  promoBalance: number
  promoAsOf: string
  promoGranted: string
  delegate: Delegate
  level: Level3
}
type Level3 = 1 | 2 | 3
type Delegate = 'ask' | 'auto' | 'off'
type Limit = { kind: string; percentUsed: number; resetsAt?: string }

async function keyPath($: EngineInterface, cfg: Cfg) {
  if (cfg.keyFile) return cfg.keyFile
  const home = await $.env.get('HOME')
  return `${home ?? ''}/.claude/api-router/key`
}

async function apiKey($: EngineInterface, cfg: Cfg): Promise<string> {
  const path = await keyPath($, cfg)
  let raw = ''
  try {
    raw = await $.fs.read(path)
  } catch {
    throw new Error(`API key file not found: ${path}. Run /api-router key`)
  }
  const key = raw.trim()
  if (!key.startsWith('sk-ant-')) throw new Error(`No sk-ant- key in ${path}. Run /api-router key`)
  return key
}

async function call(
  $: EngineInterface,
  cfg: Cfg,
  method: string,
  url: string,
  body?: unknown,
  opts: { key?: string; timeoutMs?: number } = {},
) {
  // The key goes only to the Anthropic API, never to another host a response names.
  if (!url.startsWith(`${API}/`)) throw new Error(`Refusing to send the API key to ${url.split('?')[0]}`)
  const key = opts.key ?? (await apiKey($, cfg))
  const res = await $.http.fetch(url, {
    method,
    headers: {
      'x-api-key': key,
      'anthropic-version': VERSION,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: opts.timeoutMs ?? 120_000,
  })
  if (!res.ok) {
    let detail = res.text.slice(0, 300)
    try {
      const j = JSON.parse(res.text)
      detail = `${j?.error?.type ?? ''}: ${j?.error?.message ?? ''}`
    } catch {}
    throw new Error(`API ${res.status} ${detail}`)
  }
  return res.text
}

async function isRouting($: EngineInterface, cfg: Cfg) {
  const m = await read($, mode)
  if (m !== 'auto') return m === 'on'
  const w = await read($, weekly)
  return w !== null && w.percentUsed >= (await thresholdOf($, cfg))
}

async function thresholdOf($: EngineInterface, cfg: Cfg) {
  const t = (await read($, thresholdOverride)) ?? cfg.threshold
  return Number.isFinite(t) ? Math.min(95, Math.max(50, t)) : 80
}

async function bumpThreshold($: EngineInterface, cfg: Cfg, delta: number) {
  const cur = await thresholdOf($, cfg)
  const value = Math.min(95, Math.max(50, Math.round((cur + delta) / 5) * 5))
  await update($, thresholdOverride, () => value)
  await $.store.set('thresholdOverride', value)
}

const daysLeft = (cfg: Cfg, now: number) => {
  const ms = Date.parse(cfg.promoExpires) - now
  return !Number.isFinite(ms) || ms <= 0 ? -1 : Math.ceil(ms / 86_400_000)
}

async function addSpent($: EngineInterface, cfg: Cfg, which: 'batch' | 'ask', amount: number) {
  // Fix the promo baseline before this spend lands, so it counts against it (a hot reload skips session.start).
  await ensurePromoBase($, cfg)
  const storeKey = which === 'batch' ? 'batchSpent' : 'askSpent'
  const total = Number((await $.store.get(storeKey)) ?? 0) + amount
  await $.store.set(storeKey, total)
  if (which === 'batch') await update($, batchSpent, () => total)
  else await update($, askSpent, () => total)
  const day = dayKey(await $.clock.now())
  const days = ((await $.store.get('daily')) ?? {}) as Record<string, number>
  const merged = { ...days, [day]: (days[day] ?? 0) + amount }
  const kept = Object.fromEntries(Object.entries(merged).sort().slice(-30))
  await $.store.set('daily', kept)
  await update($, daily, () => kept)
}

// Per-model weekly windows (Fable) are not in the session's rateLimits. Claude Code's
// own /usage reads them from this claude.ai endpoint; the engine attaches the sign-in
// itself through an authorize() handle, so the mod never holds the token.
const PLAN_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const PLAN_EVERY_MS = 5 * 60_000
let planPulledAt = 0
async function pullPlanUsage($: EngineInterface, force = false) {
  const now = await $.clock.now()
  if (!force && now - planPulledAt < PLAN_EVERY_MS) return
  planPulledAt = now
  try {
    const auth = await $.session.authorize()
    if (!auth || auth.kind !== 'bearer') return
    const res = await $.http.fetch(PLAN_USAGE_URL, {
      method: 'GET',
      headers: { 'anthropic-beta': 'oauth-2025-04-20' },
      auth: auth.handle,
      timeoutMs: 15_000,
    })
    if (!res.ok) return
    const body = JSON.parse(res.text) as {
      limits?: { kind?: string; percent?: number; percent_precise?: number; resets_at?: string; scope?: { model?: { display_name?: string | null } | null } | null }[]
    }
    const all: Record<string, { percentUsed: number; resetsAt?: string }> = { ...(await read($, limits)) }
    for (const k of Object.keys(all)) if (k.startsWith('weekly_')) delete all[k]
    for (const l of body.limits ?? []) {
      const name = l.scope?.model?.display_name
      const value = l.percent_precise ?? l.percent
      if (l.kind !== 'weekly_scoped' || !name || typeof value !== 'number') continue
      all[`weekly_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`] = { percentUsed: Math.round(value), resetsAt: l.resets_at }
    }
    await update($, limits, () => all)
  } catch {
    // An undocumented endpoint: when it moves, the Fable row falls back to "–".
  }
}

// The API calls behind both the model's tools and the /api-router commands. Each returns
// the text to show and throws on failure.
type CallArgs = { model?: unknown; maxTokens?: unknown; system?: unknown }
const modelOf = (m: unknown) => (MODELS.includes(String(m)) ? String(m) : DEFAULT_MODEL)
const maxOf = (n: unknown) => {
  const v = Number(n ?? 16000)
  return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 16000
}
const systemOf = (x: unknown) => (typeof x === 'string' && x ? x : undefined)

async function submitBatch($: EngineInterface, cfg: Cfg, a: CallArgs & { items: { id: string; prompt: string }[] }) {
  const model = modelOf(a.model)
  const system = systemOf(a.system)
  const text = await call($, cfg, 'POST', `${API}/messages/batches`, {
    requests: a.items.map(it => ({
      custom_id: it.id,
      params: {
        model,
        max_tokens: maxOf(a.maxTokens),
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: it.prompt }],
      },
    })),
  })
  const batch = JSON.parse(text)
  const models = ((await $.store.get('batchModels')) ?? {}) as Record<string, string>
  await $.store.set('batchModels', { ...models, [batch.id]: model })
  return `Batch ${batch.id} submitted (${a.items.length} items, ${model}). Check it with api_batch_result.`
}

async function batchResult($: EngineInterface, cfg: Cfg, id: string) {
  const batch = JSON.parse(await call($, cfg, 'GET', `${API}/messages/batches/${encodeURIComponent(id)}`))
  if (batch.processing_status !== 'ended') {
    return `Batch ${id} is ${batch.processing_status}: ${JSON.stringify(batch.request_counts)}. Check again later.`
  }
  const raw = await call($, cfg, 'GET', batch.results_url)
  const models = ((await $.store.get('batchModels')) ?? {}) as Record<string, string>
  let cost = 0
  const out: string[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const row = JSON.parse(line)
    const r = row.result
    if (r?.type === 'succeeded') {
      const m = r.message
      cost += costOf(models[id] ?? m.model ?? DEFAULT_MODEL, m.usage, 0.5)
      const stop = m.stop_reason && m.stop_reason !== 'end_turn' ? ` [stop: ${m.stop_reason}]` : ''
      out.push(`### ${row.custom_id}${stop}\n${textOf(m.content)}`)
    } else {
      out.push(`### ${row.custom_id}\n[${r?.type ?? 'unknown'}] ${JSON.stringify(r?.error ?? '')}`)
    }
  }
  // Claim the batch first: only the call whose conditional write lands counts it,
  // so two sessions or a parallel call never add the same batch twice.
  const claim = await $.store.set(`counted:${id}`, 1, { ifVersion: 0 })
  const legacy = ((await $.store.get('countedBatches')) ?? []) as string[]
  if (claim.isSet && !legacy.includes(id)) {
    await addSpent($, cfg, 'batch', cost)
    const count = Number((await $.store.get('batchCount')) ?? 0) + 1
    await $.store.set('batchCount', count)
    await update($, batchCount, () => count)
    const { [id]: _done, ...rest } = models
    await $.store.set('batchModels', rest)
  }
  return `${out.join('\n\n')}\n\n(estimated batch cost ${usd(cost)})`
}

async function askOnce($: EngineInterface, cfg: Cfg, a: CallArgs & { prompt: string }) {
  const model = modelOf(a.model)
  const system = systemOf(a.system)
  const m = JSON.parse(
    await call($, cfg, 'POST', `${API}/messages`, {
      model,
      max_tokens: maxOf(a.maxTokens),
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content: a.prompt }],
    }, { timeoutMs: 600_000 }),
  )
  const cost = costOf(model, m.usage, 1)
  await addSpent($, cfg, 'ask', cost)
  return `${textOf(m.content)}\n\n(stop: ${m.stop_reason}, estimated cost ${usd(cost)})`
}


// ── api-worker: a subagent whose every model request goes to the API with the key ──
// Claude Code picks the account for its own requests; a mod cannot. So the mod answers
// this agent's steps itself (a turn.step hook that does not call next): it reads the
// agent's conversation in Messages API form, sends it with the key, and streams the reply
// back, tool calls included. The engine then runs those tools here as for any subagent.
const WORKER = 'api-worker'
const WORKER_MODEL = 'claude-sonnet-5-5'
const WORKER_PROMPT =
  'You are api-worker, a Claude Code subagent on the user\'s Mac. Do the task you are given with the tools ' +
  'Read, Write, Edit and Bash, then end with a short report of what you did and found. Use absolute paths. ' +
  'Answer in the language of the task.'
const WORKER_TOOLS = [
  {
    name: 'Read',
    description: 'Read a file from the local filesystem. Returns lines with line numbers.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path' },
        offset: { type: 'number', description: 'Line to start from' },
        limit: { type: 'number', description: 'Number of lines' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'Write',
    description: 'Write a file, replacing it if it exists. Read an existing file first.',
    input_schema: {
      type: 'object',
      properties: { file_path: { type: 'string' }, content: { type: 'string' } },
      required: ['file_path', 'content'],
    },
  },
  {
    name: 'Edit',
    description: 'Replace an exact, unique piece of text in a file (read it first).',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        replace_all: { type: 'boolean' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'Bash',
    description: 'Run a shell command (zsh on macOS) and return its output.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        description: { type: 'string', description: 'What the command does, in a few words' },
        timeout: { type: 'number', description: 'Milliseconds, at most 600000' },
      },
      required: ['command'],
    },
  },
]
const KEEP_BLOCKS = new Set(['text', 'image', 'document', 'tool_use', 'tool_result'])

/** The agent's conversation as the API takes it: known blocks only, the last one marked for the cache. */
const bare = (b: unknown) => {
  const { cache_control: _c, ...rest } = b as Record<string, unknown>
  return rest
}
/** A tool result's inner blocks, text and images only (no tool references or cache marks). */
const cleanResult = (b: Record<string, unknown>) => {
  if (b.type !== 'tool_result' || !Array.isArray(b.content)) return b
  const inner = (b.content as unknown[]).filter(x => ['text', 'image'].includes(String((x as { type?: unknown }).type))).map(bare)
  return { ...b, content: inner.length ? inner : [{ type: 'text', text: '(omitted)' }] }
}
function workerMessages(msgs: readonly { role: string; content: readonly unknown[] }[]) {
  const out: { role: string; content: Record<string, unknown>[] }[] = []
  for (const m of msgs) {
    const content = m.content
      .filter(b => KEEP_BLOCKS.has(String((b as { type?: unknown }).type)))
      .map(b => cleanResult(bare(b)))
    if (!content.length) continue
    // One message per role run, so a reply the engine stored in parts reads as one again.
    const prev = out[out.length - 1]
    if (prev && prev.role === m.role) prev.content.push(...content)
    else out.push({ role: m.role, content })
  }
  const last = out[out.length - 1]
  if (last) {
    const i = last.content.length - 1
    last.content[i] = { ...last.content[i], cache_control: { type: 'ephemeral' } }
  }
  return out
}

const workerIds = new Set<string>()
// The api-worker agents running now, by agentId: what the band's chip and the status line read.
// It lives in session state and outlives a hot reload; module variables and timers do not.
const workers = atom({ plugin: 'api-router', key: 'workers' } as const, {} as Record<string, WorkerRun>)
// A counter the tick loop bumps while a worker runs, so the chip's spinner turns. Renders only read it.
const workerTick = atom({ plugin: 'api-router', key: 'workerTick' } as const, 0)
const clip = (s: string, n: number) => {
  const chars = [...s.replace(/\s+/g, ' ').trim()]
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : chars.join('')
}
const WORKER_LINGER_MS = 5000
// A running entry with no step for this long is a leftover (a reload lost its end), not a live worker.
const WORKER_STALE_MS = 5 * 60_000
const SPIN_MS = 800
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const isShown = (r: WorkerRun, now: number) => r.doneAt === undefined || now - r.doneAt < WORKER_LINGER_MS
const elapsedText = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}
// The chip's words at three lengths: full, without the description, and the bare step count.
// Running runs lead, with a turning spinner and the time so far; once none runs, finished ones
// stay as a ✅ chip until WORKER_LINGER_MS after doneAt. `now` is the clock a render read; this
// only reads it, so an old entry hides itself even if no hook ever removed it.
const workerTexts = (rec: Record<string, WorkerRun>, now: number, tick = 0) => {
  const all = Object.values(rec).filter(r => isShown(r, now))
  if (!all.length) return null
  const running = all.filter(r => r.doneAt === undefined)
  const done = running.length === 0
  const runs = done ? all : running
  const steps = runs.reduce((a, r) => a + r.steps, 0)
  const tail = `${steps}단계 · ~${usd(runs.reduce((a, r) => a + r.cost, 0))}`
  const count = runs.length > 1 ? `${runs.length}개 ` : ''
  const frame = SPIN[Math.abs(tick) % SPIN.length]!
  const only = runs.length === 1 ? runs[0]! : undefined
  const action = only?.lastAction ? clip(only.lastAction, 28) : ''
  const detail = action || (only ? clip(only.description, 20) : '')
  if (done) {
    const head = '✅ api-worker 끝'
    const mid = `${head} · ${tail}`
    const long = detail ? `${head} · ${clip(only!.description, 20)} · ${tail}` : mid
    return { long, mid, short: head, status: mid, steps, tail, done }
  }
  const since = Math.min(...runs.map(r => r.startedAt))
  const head = `${frame} api-worker ${count}작업 중`
  const mid = `${head} · ${elapsedText(now - since)} · ${tail}`
  const long = detail ? `${head} · ${elapsedText(now - since)} · ${detail} · ${tail}` : mid
  // The status line is written on events only, so it carries no spinner and no clock.
  const status = `🛠 api-worker ${count}작업 중${action ? ` · ${action}` : ''} · ${tail}`
  return { long, mid, short: `${frame} api-worker ${steps}단계`, status, steps, tail, done }
}
// Drops what has outlived its chip: finished past the linger (all of them, after a reload),
// and running ones with no sign of life. Returns the same object when nothing goes.
const pruneWorkers = (rec: Record<string, WorkerRun>, now: number, afterReload = false) => {
  const keep = Object.entries(rec).filter(([, r]) =>
    r.doneAt !== undefined ? !afterReload && now - r.doneAt < WORKER_LINGER_MS : now - (r.lastAt ?? r.startedAt) <= WORKER_STALE_MS)
  return keep.length === Object.keys(rec).length ? rec : Object.fromEntries(keep)
}
// Written from event hooks only (spawn, step, complete, timers), never from a render.
async function setWorkers(
  $: EngineInterface,
  change: (cur: Record<string, WorkerRun>) => Record<string, WorkerRun>,
  afterReload = false,
) {
  const now = await $.clock.now()
  const nextRec = pruneWorkers(change(await read($, workers)), now, afterReload)
  await update($, workers, () => nextRec)
  $.ui.status(workerTexts(nextRec, now)?.status)
  return nextRec
}
// A short "Edit register.tsx" / "Bash claude plugin test" for the chip: the tool and a clipped target.
const actionOf = (name: string, input: unknown) => {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const path = [i.file_path, i.path, i.notebook_path].find(v => typeof v === 'string') as string | undefined
  const target = path ? path.split('/').filter(Boolean).pop()! : typeof i.command === 'string' ? i.command : typeof i.pattern === 'string' ? i.pattern : ''
  return clip(`${name} ${target}`, 36)
}
let tickOn = false
let tickAt = 0
// One loop, started from an event hook while a worker runs; it turns the spinner and ends when none runs.
// A reload resets the flag and kills the timer, and the next event starts it again.
function startTick($: EngineInterface, now: number) {
  if (tickOn && now - tickAt < SPIN_MS * 5) return
  tickOn = true
  tickAt = now
  const beat = () => {
    void (async () => {
      const at = await $.clock.now()
      tickAt = at
      let rec = await read($, workers)
      const kept = pruneWorkers(rec, at)
      if (kept !== rec) rec = await setWorkers($, () => kept)
      if (!Object.values(rec).some(r => r.doneAt === undefined)) {
        tickOn = false
        return
      }
      await update($, workerTick, n => n + 1)
      $.clock.after(SPIN_MS, beat)
    })()
  }
  $.clock.after(SPIN_MS, beat)
}
// Marks a worker finished, once: whichever of turn.complete or its last step says so first.
async function finishWorker($: EngineInterface, id: string) {
  const run = (await read($, workers))[id]
  if (!run || run.doneAt !== undefined) return
  const at = await $.clock.now()
  await setWorkers($, cur => (cur[id] ? { ...cur, [id]: { ...cur[id]!, doneAt: at, lastAt: at } } : cur))
  $.ui.toast(`api-worker 끝: ${run.steps}단계 · ~${usd(run.cost)}`)
  // The band needs a redraw at the 5 s mark. A reload kills this timer; session.start prunes then.
  $.clock.after(WORKER_LINGER_MS, () => {
    // A worker that woke again by then (its doneAt is gone) stays.
    void setWorkers($, cur => Object.fromEntries(Object.entries(cur).filter(([k, r]) => k !== id || r.doneAt === undefined)))
  })
}
async function isWorker($: EngineInterface, agentId: string) {
  if (workerIds.has(agentId)) return true
  try {
    const a = (await $.agent.list()).find(x => x.id === agentId)
    if (a && a.type.endsWith(`:${WORKER}`)) {
      workerIds.add(agentId)
      return true
    }
  } catch {}
  return false
}



// ── Fidelity for main on the API: the real system prompt, more tools, thinking ──
// The engine hands a mod the system prompt it composes (prompt.compose) and the tool names,
// but not built-in tools' input schemas: those below are written from this build's tool types.
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required })
const str = (description: string) => ({ type: 'string', description })
const BUILTIN_SCHEMAS: Record<string, { description: string; input_schema: Record<string, unknown> }> = {
  Agent: {
    description: 'Launch a subagent for a self-contained task; it reports back. api-router:api-worker runs on the API key.',
    input_schema: obj(
      {
        description: str('A short (3-5 word) description of the task'),
        prompt: str('The task for the agent to perform'),
        subagent_type: str('The type of agent (e.g. general-purpose, Explore, api-router:api-worker)'),
        model: { type: 'string', enum: ['sonnet', 'opus', 'haiku', 'fable'] },
        run_in_background: { type: 'boolean' },
      },
      ['description', 'prompt'],
    ),
  },
  WebFetch: {
    description: 'Fetch a URL and answer a prompt about its content.',
    input_schema: obj({ url: str('The URL to fetch'), prompt: str('What to extract'), offset: { type: 'number' } }, ['url', 'prompt']),
  },
  WebSearch: {
    description: 'Search the web.',
    input_schema: obj(
      {
        query: str('The search query'),
        mode: { type: 'string', enum: ['standard', 'extended'], description: 'standard by default' },
        allowed_domains: { type: 'array', items: { type: 'string' } },
        blocked_domains: { type: 'array', items: { type: 'string' } },
      },
      ['query', 'mode'],
    ),
  },
  Skill: {
    description: 'Invoke a skill from the available-skills list by its exact name.',
    input_schema: obj({ skill: str('Exact skill name'), args: str('Optional arguments') }, ['skill']),
  },
  TodoWrite: {
    description: 'Write the todo list.',
    input_schema: obj(
      {
        todos: {
          type: 'array',
          items: obj(
            { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }, activeForm: { type: 'string' } },
            ['content', 'status', 'activeForm'],
          ),
        },
      },
      ['todos'],
    ),
  },
}

/** The main loop's last composed system prompt and tool names (a reload starts without them). */
let mainSystem: string | null = null
let mainToolNames: readonly string[] = []
/** Main's own system prompt and tool names, asked of the engine ($.prompt.compose composes for
 *  the session itself: its model, its tools), so a subagent's prompt is never taken for it. */
async function loadMainPrompt($: EngineInterface) {
  try {
    mainSystem = (await $.prompt.compose()).sections.map(x => x.text).join('\n\n')
  } catch {
    mainSystem = null
  }
  try {
    mainToolNames = (await $.tool.list()).map(t => t.name)
  } catch {}
}

/** Thinking blocks of the API's own replies, by the first tool_use id they came with: the API
 *  wants them back beside that tool_use, and the engine does not record thinking a hook streams. */
const thinkingByTool = new Map<string, Record<string, unknown>[]>()
function withThinking(messages: { role: string; content: Record<string, unknown>[] }[]) {
  return messages.map(m => {
    if (m.role !== 'assistant') return m
    const first = m.content.find(b => b.type === 'tool_use')
    const kept = first ? thinkingByTool.get(String(first.id)) : undefined
    return kept ? { ...m, content: [...kept, ...m.content] } : m
  })
}
/** Thinking may be on unless the turn's open tool loop lost its thinking (say, after a reload). */
function thinkingOk(messages: { role: string; content: Record<string, unknown>[] }[]) {
  const last = [...messages].reverse().find(m => m.role === 'assistant')
  if (!last || !last.content.some(b => b.type === 'tool_use')) return true
  return last.content[0]?.type === 'thinking' || last.content[0]?.type === 'redacted_thinking'
}

/** The session's model as an API model id (aliases and suffixes such as [1m] dropped). */
const apiModelOf = (m: string) => {
  const id = m.replace(/\[.*\]$/, '')
  const hit = id ? MODELS.find(x => x === id || id.startsWith(x) || x.includes(id)) : undefined
  return hit ?? DEFAULT_MODEL
}
const MAIN_NOTE =
  '[api-router] This turn runs through the Claude API with the user\'s own API key, not the subscription. ' +
  'Only some tools are available now: Read, Write, Edit, Bash, Agent, WebFetch, WebSearch, Skill, TodoWrite. ' +
  'Tools named elsewhere in this prompt that are not offered cannot be called on this turn.'
const mainPrompt = (cwd: string) =>
  'You are Claude Code, continuing this conversation through the Claude API with the user\'s own API key, ' +
  'because their Claude subscription usage is used up (or they chose the API). You have the tools Read, Write, ' +
  `Edit and Bash on the user's Mac; the working directory is ${cwd}. Other tools named in earlier turns are ` +
  'listed so the history stays valid; prefer the four above. Keep following the instructions and context ' +
  'given earlier in the conversation (language, rules, style). Use absolute paths.'

/** The four tools, plus a bare entry for any other tool the history names, so its calls stay valid. */
function toolsFor(messages: { content: Record<string, unknown>[] }[], main = false) {
  const have = new Set(WORKER_TOOLS.map(t => t.name))
  const extra: typeof WORKER_TOOLS = []
  if (main)
    for (const [name, t] of Object.entries(BUILTIN_SCHEMAS))
      if (mainToolNames.length === 0 || mainToolNames.includes(name)) {
        have.add(name)
        extra.push({ name, ...t } as never)
      }
  for (const m of messages)
    for (const b of m.content)
      if (b.type === 'tool_use' && !have.has(String(b.name))) {
        have.add(String(b.name))
        extra.push({ name: String(b.name), description: 'A tool used earlier in this conversation.', input_schema: { type: 'object', properties: {}, required: [] } } as never)
      }
  return [...WORKER_TOOLS, ...extra]
}

/** Whether the plan is used up: the 5-hour or weekly window at 100%. */
async function planUsedUp($: EngineInterface) {
  const all = await read($, limits)
  return (all.five_hour?.percentUsed ?? 0) >= 100 || (all.seven_day?.percentUsed ?? 0) >= 100
}

/** Main goes to the API when forced on, or in auto once the plan is used up; never with routing OFF. */
async function mainOnApi($: EngineInterface, cfg: Cfg) {
  const r = await read($, mainRoute)
  if (r === 'off') return false
  if (r === 'on') return true
  return (await read($, mode)) !== 'off' && (await planUsedUp($))
}


/** How tool work goes to api-worker while routing is ON: ask first, hand over, or never.
 *  The dashboard or `/api-router delegate` overrides the option for every session. */
const delegateAtom = atom({ plugin: 'api-router', key: 'delegate' } as const, null as Delegate | null)
async function delegateOf($: EngineInterface, cfg: Cfg): Promise<Delegate> {
  return (await read($, delegateAtom)) ?? cfg.delegate
}
async function setDelegate($: EngineInterface, d: Delegate) {
  await $.store.set('delegate', d)
  await update($, delegateAtom, () => d)
}
const DELEGATE_LABEL: Record<Delegate, string> = { ask: '묻고 넘기기', auto: '바로 넘기기', off: '안 넘기기' }
const delegateRule = (d: Delegate) =>
  d === 'off'
    ? 'Do tool work (files, commands) here; do not hand it to api-worker unless the person asks for it. '
    : d === 'auto'
      ? 'Hand as much tool work (files, commands) as you can to the api-router:api-worker subagent, which runs on the API key; the person has said yes to this in advance, so do not ask. Say in one line what you handed over. '
      : 'Hand as much tool work (files, commands) as you can to the api-router:api-worker subagent, which runs on the API key, but ask the person first, once per task, in one short line (e.g. "이 작업을 api-worker(API 키)로 넘길까요?"); on a no, do it here. '


/** How much work goes to the API while routing is ON: 1 big text work only, 2 also multi-step
 *  tool work to api-worker, 3 everything self-contained. The dashboard or a command overrides it. */
const levelAtom = atom({ plugin: 'api-router', key: 'routeLevel' } as const, null as Level3 | null)
async function routeLevelOf($: EngineInterface, cfg: Cfg): Promise<Level3> {
  return (await read($, levelAtom)) ?? cfg.level
}
async function setLevel($: EngineInterface, l: Level3) {
  await $.store.set('routeLevel', l)
  await update($, levelAtom, () => l)
}
const STEP_LABEL: Record<Level3, string> = { 1: '가볍게', 2: '보통', 3: '최대' }
const STEP_HINT: Record<Level3, string> = {
  1: '큰 글 작업만 배치로',
  2: '글 작업은 배치, 여러 단계 파일·명령 작업은 api-worker',
  3: '오퍼레이터 방식: 메인은 판단·확인만, 코드 작성과 에이전트 호출까지 전부 api-worker로',
}
const levelRule = (l: Level3, d: Delegate) =>
  l === 1
    ? 'Routing level 1 (light): send only large text work (many items, long summaries or drafts) through mcp__api-router__api_batch_submit and fetch it with mcp__api-router__api_batch_result. Do everything else here; use api-worker only when the person asks. '
    : l === 2
      ? 'Routing level 2 (normal): send self-contained text work (summaries, several items, long drafts that need no tools or files) through mcp__api-router__api_batch_submit and fetch it with mcp__api-router__api_batch_result. ' + delegateRule(d) + 'This covers multi-step tool work that a written brief can carry. '
      : 'Routing level 3 (maximum, operator mode): you are the operator. Do not write or edit code, tests or documents yourself, however small the change: hand every piece of execution to the api-router:api-worker subagent with a self-contained brief (absolute paths, exact changes, how to verify), and send pure text work to mcp__api-router__api_batch_submit (or mcp__api-router__api_ask when needed now). ' + delegateRule(d) + 'Every Agent tool call goes to subagent_type api-router:api-worker, never to Explore, general-purpose, Plan or any other agent type, including searches and reviews. Here you only decide, write briefs, and check what comes back (read the diff, read test output). Before any Edit or Write, turn it into a brief for api-worker instead. '

async function takeWeekly($: EngineInterface, cfg: Cfg, list: readonly Limit[]) {
  const all: Record<string, { percentUsed: number; resetsAt?: string }> = { ...(await read($, limits)) }
  for (const l of list) all[l.kind] = { percentUsed: l.percentUsed, resetsAt: l.resetsAt }
  await update($, limits, () => all)
  const w = list.find(l => l.kind === 'seven_day')
  if (!w) return
  const before = await isRouting($, cfg)
  await update($, weekly, () => ({ percentUsed: w.percentUsed, resetsAt: w.resetsAt }))
  const after = await isRouting($, cfg)
  const windowId = w.resetsAt ?? 'unknown'
  if (!before && after && (await $.store.get('notifiedWindow')) !== windowId) {
    await $.store.set('notifiedWindow', windowId)
    const at = await $.clock.now()
    await update($, routedAt, () => at)
    $.ui.toast(`Weekly usage ${w.percentUsed}% - API routing is on`)
  }
}

async function saveKey($: EngineInterface, cfg: Cfg, raw: string) {
  const key = raw.trim()
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) {
    await update($, keyStatus, () => ({ state: 'error', hint: '', message: 'sk-ant- 로 시작하는 키가 아니에요' }))
    return
  }
  const path = await keyPath($, cfg)
  await update($, keyStatus, () => ({ state: 'saved', hint: '', message: '연결 확인 중…' }))
  try {
    await call($, cfg, 'GET', `${API}/models?limit=1`, undefined, { key })
  } catch (err) {
    // Not written: a key that fails the check never replaces the one on file.
    await update($, keyStatus, () => ({
      state: 'error',
      hint: '',
      message: `확인에 실패해서 저장하지 않았어요: ${String((err as Error).message ?? err).replaceAll(key, '***').slice(0, 120)}`,
    }))
    return
  }
  await $.fs.write(path, `${key}\n`)
  await update($, keyStatus, () => ({ state: 'ok', hint: maskKey(key), message: 'API 연결 확인 완료' }))
  $.ui.toast('API key saved and verified')
}

async function loadKeyStatus($: EngineInterface, cfg: Cfg) {
  try {
    const key = await apiKey($, cfg)
    await update($, keyStatus, () => ({ state: 'saved', hint: maskKey(key), message: '키 파일 있음' }))
  } catch {
    await update($, keyStatus, () => ({ state: 'none', hint: '', message: '키가 아직 없어요' }))
  }
}

async function recheckKey($: EngineInterface, cfg: Cfg) {
  let hint = ''
  try {
    hint = maskKey(await apiKey($, cfg))
  } catch {
    await update($, keyStatus, () => ({ state: 'none', hint: '', message: '키가 아직 없어요' }))
    return
  }
  await update($, keyStatus, () => ({ state: 'saved', hint, message: '연결 확인 중…' }))
  try {
    await call($, cfg, 'GET', `${API}/models?limit=1`)
    await update($, keyStatus, () => ({ state: 'ok', hint, message: 'API 연결 확인 완료' }))
  } catch (err) {
    await update($, keyStatus, () => ({
      state: 'error',
      hint,
      message: `확인 실패: ${String((err as Error).message ?? err).slice(0, 120)}`,
    }))
  }
}

// Remaining console credit: the balance last read off the console, less what
// this mod has tracked since (batch + immediate calls). An estimate.
// All API usage (batches and immediate calls alike) draws on the promo first, as Anthropic bills it
// (checked on the console 2026-12-04: a $0.11 batch left the purchased balance untouched); only the
// spend past the promo amount hits purchased credit. Spend is measured since the promo baseline
// (batchAt / askAt), so the figure only grows and balance.spentAt markers subtract cleanly.
// With no promo budget there is nothing to absorb, so everything since the baseline is purchased.
// Once the promo has expired it absorbs only what it had absorbed by then (spentAtExpiry, fixed by
// markPromoExpiry from an event hook): later spend is purchased in full. The figure stays monotonic.
const promoSpent = (p: PromoBase, batch: number, ask: number) => batch - p.batchAt + (ask - (p.askAt ?? 0))
const purchasedSpent = (p: PromoBase, batch: number, ask: number, promoOn: boolean) =>
  Math.max(0, promoSpent(p, batch, ask) - (promoOn ? Math.min(p.amount, p.spentAtExpiry ?? p.amount) : 0))
// The console figure from the options when set (read after any batch already in the ledger,
// so batchAt is the ledger's total at first load), else the full budget from the grant.
const promoSrc = (cfg: Cfg) => `${cfg.promoBudget}|${cfg.promoGranted}|${cfg.promoBalance}|${cfg.promoAsOf}`
const creditSrc = (cfg: Cfg) => `${cfg.creditBalance}|${cfg.creditAsOf}`
const defaultPromo = (cfg: Cfg, batchNow = 0, askNow = 0): PromoBase =>
  Number.isFinite(cfg.promoBalance) && Date.parse(cfg.promoAsOf)
    ? { amount: cfg.promoBalance, at: Date.parse(cfg.promoAsOf), batchAt: batchNow, askAt: askNow, src: promoSrc(cfg) }
    : { amount: cfg.promoBudget, at: Date.parse(cfg.promoGranted) || 0, batchAt: 0, askAt: 0, src: promoSrc(cfg) }
const defaultBalance = (cfg: Cfg, spentAt = 0): Balance => ({
  amount: cfg.creditBalance,
  at: Date.parse(cfg.creditAsOf) || 0,
  spentAt,
  src: creditSrc(cfg),
})
// A stored baseline stands while it is still current: one seeded from the options until
// the options change, one the person entered while it is no older than the options' reading.
const stands = <T extends { amount: number; at: number; src?: string }>(stored: T | undefined, fresh: T): stored is T =>
  !!stored && Number.isFinite(stored.amount) && (stored.src !== undefined ? stored.src === fresh.src : stored.at >= fresh.at)
async function promoBaseOf($: EngineInterface, cfg: Cfg): Promise<PromoBase> {
  const p = await read($, promoBase)
  if (p.at !== 0 || p.amount !== 0) return p
  // Not loaded yet (before session.start): the stored baseline, else the option.
  const stored = (await $.store.get('promoBase')) as PromoBase | undefined
  const fresh = defaultPromo(cfg, Number((await $.store.get('batchSpent')) ?? 0), Number((await $.store.get('askSpent')) ?? 0))
  return stands(stored, fresh) ? stored : fresh
}
// A hot reload skips session.start: fix the first promo baseline from a hook that may write,
// so later batches come off it instead of each read starting from the current ledger.
async function ensurePromoBase($: EngineInterface, cfg: Cfg) {
  const first = defaultPromo(cfg, Number((await $.store.get('batchSpent')) ?? 0), Number((await $.store.get('askSpent')) ?? 0))
  if (!stands((await $.store.get('promoBase')) as PromoBase | undefined, first)) {
    await $.store.set('promoBase', first)
    await update($, promoBase, () => first)
  }
  await markPromoExpiry($, cfg)
}
// Note the promo's spend the first time it is seen expired (never from a render). It is called before a
// spend lands, so the marker is what the promo had absorbed. Cleared again if the expiry moves out.
async function markPromoExpiry($: EngineInterface, cfg: Cfg, base?: PromoBase): Promise<PromoBase> {
  const p = base ?? (await promoBaseOf($, cfg))
  if (cfg.promoBudget <= 0) return p
  const expired = daysLeft(cfg, await $.clock.now()) < 0
  if (expired === (p.spentAtExpiry !== undefined)) return p
  const next: PromoBase = { ...p }
  if (expired) next.spentAtExpiry = Math.max(0, promoSpent(p, await read($, batchSpent), await read($, askSpent)))
  else delete next.spentAtExpiry
  await $.store.set('promoBase', next)
  await update($, promoBase, () => next)
  return next
}
async function promoLeft($: EngineInterface, cfg: Cfg, now: number) {
  if (cfg.promoBudget <= 0 || daysLeft(cfg, now) < 0) return 0
  const p = await promoBaseOf($, cfg)
  return Math.max(0, p.amount - promoSpent(p, await read($, batchSpent), await read($, askSpent)))
}
async function creditLeft($: EngineInterface, cfg: Cfg) {
  let b = await read($, balance)
  if (b.amount === 0 && b.at === 0) {
    // Not loaded yet (before session.start): the stored baseline, else the option.
    const stored = (await $.store.get('balance')) as Balance | undefined
    const fresh = defaultBalance(cfg)
    b = stands(stored, fresh) ? stored : fresh
  }
  const spentNow = purchasedSpent(await promoBaseOf($, cfg), await read($, batchSpent), await read($, askSpent), cfg.promoBudget > 0)
  return { left: Math.min(b.amount, Math.max(0, b.amount - (spentNow - b.spentAt))), at: b.at }
}

async function setBalance($: EngineInterface, cfg: Cfg, raw: string) {
  const amount = Number(raw.replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount < 0) {
    $.ui.toast('Enter the balance as a number, e.g. 50.00')
    return
  }
  const spentAt = purchasedSpent(await promoBaseOf($, cfg), await read($, batchSpent), await read($, askSpent), cfg.promoBudget > 0)
  const b: Balance = { amount, at: await $.clock.now(), spentAt }
  await $.store.set('balance', b)
  await update($, balance, () => b)
  await update($, balanceEdit, () => false)
}

async function setPromo($: EngineInterface, cfg: Cfg, raw: string) {
  const amount = Number(raw.replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount < 0) {
    $.ui.toast('Enter the promo credit as a number, e.g. 80.00')
    return
  }
  const batch = await read($, batchSpent)
  const ask = await read($, askSpent)
  const old = await promoBaseOf($, cfg)
  const on = cfg.promoBudget > 0
  const now = await $.clock.now()
  const next: PromoBase = { amount, at: now, batchAt: batch, askAt: ask }
  // A promo entered after its expiry has absorbed nothing yet and takes no more spend.
  if (on && daysLeft(cfg, now) < 0) next.spentAtExpiry = 0
  // Keep the purchased figure where it was: rebase its marker by the change in overflow.
  const bal = await read($, balance)
  if (bal.at !== 0 || bal.amount !== 0) {
    const moved: Balance = { ...bal, spentAt: bal.spentAt + purchasedSpent(next, batch, ask, on) - purchasedSpent(old, batch, ask, on) }
    await $.store.set('balance', moved)
    await update($, balance, () => moved)
  }
  await $.store.set('promoBase', next)
  await update($, promoBase, () => next)
}

async function toggleBalanceEdit($: EngineInterface) {
  await update($, balanceEdit, v => !v)
}

async function toggleDashSection($: EngineInterface, id: DashSection) {
  await update($, dashOpen, cur => ({ ...cur, [id]: !cur[id] }))
}

async function toggleBandItem($: EngineInterface, id: BandItem) {
  const cur = await read($, bandHidden)
  const next = { ...cur, [id]: !cur[id] }
  await $.store.set('bandHidden', next)
  await update($, bandHidden, () => next)
}

async function openDash($: EngineInterface) {
  await $.ui.open({ id: DASH, title: 'API 라우터', focus: true, closeOnEscape: true })
}

async function openKeyPane($: EngineInterface) {
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  await $.ui.open({ id: KEYPANE, title: 'API 키 입력', focus: true, closeOnEscape: true })
}

async function dropDraft($: EngineInterface) {
  keyDraft = ''
  await update($, keyCheck, () => 'empty' as KeyCheck)
}

// Each change of the key field: the text goes to keyDraft (never drawn), and
// only its format verdict, which the pane does draw, to keyCheck.
async function noteDraft($: EngineInterface, cfg: Cfg, value: string) {
  keyDraft = value
  const verdict = checkDraft(value)
  if ((await read($, keyCheck)) !== verdict) await update($, keyCheck, () => verdict)
  // A paste of a whole key saves at once, so it stays in the field as briefly as possible.
  if (verdict === 'ok' && value.trim().length >= 90) await saveFromPane($, cfg, value)
}

// Save from the key pane (Enter or the 저장 Button): once the key is on file the
// draft is dropped, and a verified key moves the person on to the dashboard.
async function saveFromPane($: EngineInterface, cfg: Cfg, raw: string) {
  await saveKey($, cfg, raw)
  const k = await read($, keyStatus)
  if (!k.hint) return
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  if (k.state !== 'ok') return
  await openDash($)
  await $.ui.close({ id: KEYPANE })
}

async function saveDraft($: EngineInterface, cfg: Cfg) {
  await saveFromPane($, cfg, keyDraft)
}

async function setKeyView($: EngineInterface, view: KeyView) {
  await dropDraft($)
  await update($, keyView, () => view)
}

async function clearKey($: EngineInterface, cfg: Cfg) {
  const path = await keyPath($, cfg)
  try {
    await $.fs.remove(path)
  } catch {
    await $.fs.write(path, '')
  }
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  await update($, keyStatus, () => ({ state: 'none', hint: '', message: '키를 지웠어요' }))
}

async function closeKeyPane($: EngineInterface) {
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  await $.ui.close({ id: KEYPANE })
}

// The ON/OFF switch: flips what is happening now (whatever the mode) to the opposite, by hand.
async function toggleRouting($: EngineInterface, cfg: Cfg) {
  const next: RouteMode = (await isRouting($, cfg)) ? 'off' : 'on'
  await setMode($, next)
  $.ui.toast(next === 'on' ? 'API routing ON' : 'API routing OFF')
}

async function setMode($: EngineInterface, m: RouteMode) {
  await update($, mode, () => m)
  await $.store.set('mode', m)
}

export const register: Register = (on, options) => {
  const cfg: Cfg = {
    threshold: Number(options.weeklyThreshold ?? 80),
    promoBudget: Number.isFinite(Number(options.promoBudget)) ? Number(options.promoBudget) : 0,
    promoExpires: String(options.promoExpires ?? ''),
    keyFile: String(options.keyFile ?? ''),
    creditBalance: Number.isFinite(Number(options.creditBalance)) ? Number(options.creditBalance) : 0,
    creditAsOf: String(options.creditAsOf ?? ''),
    promoBalance: Number.isFinite(Number(options.promoBalance)) ? Number(options.promoBalance) : Number.NaN,
    promoAsOf: String(options.promoAsOf ?? ''),
    promoGranted: String(options.promoGranted ?? ''),
    delegate: (['ask', 'auto', 'off'] as const).find(x => x === options.delegate) ?? 'ask',
    level: ([1, 2, 3] as const).find(x => x === Number(options.routeLevel)) ?? 2,
  }
  const { promoBudget } = cfg

  on('session.start', async ($, e, next) => {
    // A reload drops the timers and module variables but not this atom: clear what it left behind.
    await setWorkers($, cur => cur, true)
    tickOn = false
    const b = Number((await $.store.get('batchSpent')) ?? 0)
    const a = Number((await $.store.get('askSpent')) ?? 0)
    await update($, batchSpent, () => b)
    await update($, askSpent, () => a)
    const days = ((await $.store.get('daily')) ?? {}) as Record<string, number>
    await update($, daily, () => days)
    const count = Number((await $.store.get('batchCount')) ?? 0)
    await update($, batchCount, () => count)
    const over = Number((await $.store.get('thresholdOverride')) ?? Number.NaN)
    if (over >= 50 && over <= 95) await update($, thresholdOverride, () => over)
    const storedPromo = (await $.store.get('promoBase')) as PromoBase | undefined
    const freshPromo = defaultPromo(cfg, b, a)
    const promo = stands(storedPromo, freshPromo) ? storedPromo : freshPromo
    // Keep the baseline, so spending before a restart still counts against it.
    if (promo !== storedPromo) await $.store.set('promoBase', promo)
    await update($, promoBase, () => promo)
    const marked = await markPromoExpiry($, cfg, promo)
    const storedBalance = (await $.store.get('balance')) as Balance | undefined
    const freshBalance = defaultBalance(cfg, purchasedSpent(marked, b, a, promoBudget > 0))
    const seed = stands(storedBalance, freshBalance) ? storedBalance : freshBalance
    if (seed !== storedBalance) await $.store.set('balance', seed)
    await update($, balance, () => seed)
    const hidden = ((await $.store.get('bandHidden')) ?? {}) as Partial<Record<BandItem, boolean>>
    await update($, bandHidden, () => hidden)
    const lv = Number(await $.store.get('routeLevel'))
    if (lv === 1 || lv === 2 || lv === 3) await update($, levelAtom, () => lv)
    const dg = (await $.store.get('delegate')) as Delegate | undefined
    if (dg === 'ask' || dg === 'auto' || dg === 'off') await update($, delegateAtom, () => dg)
    const saved = (await $.store.get('mode')) as RouteMode | undefined
    if (saved === 'on' || saved === 'off' || saved === 'auto') await update($, mode, () => saved)
    await loadKeyStatus($, cfg)
    try {
      await takeWeekly($, cfg, (await $.session.usage()).rateLimits)
    } catch {}
    void pullPlanUsage($, true)

    // API_ROUTER_MAIN=on|off|auto picks this session's main route when it starts.
    const envMain = String((await $.env.get('API_ROUTER_MAIN')) ?? '').toLowerCase()
    if (envMain === 'on' || envMain === 'off' || envMain === 'auto') await update($, mainRoute, () => envMain)

    await $.agent.register({
      name: WORKER,
      description:
        'A subagent billed to the API key (not the subscription). Give it a self-contained task; it reads, ' +
        'writes and edits files and runs shell commands, then reports back.',
      prompt: WORKER_PROMPT,
      tools: ['Read', 'Write', 'Edit', 'Bash'],
    })

    await $.command.register({
      name: 'api-router',
      description: 'API router: dashboard, or ask|batch [opus|sonnet|haiku|fable] <prompt>, result <batch id>, main on|off|auto, level 1|2|3, delegate ask|auto|off, key, status, on, off, auto, balance <purchased> [promo]',
      argumentHint: '[ask|batch [model] <prompt> | result <id> | level 1|2|3 | delegate ask|auto|off | status | on | off | auto | key | balance <purchased> [promo]]',
    })

    await $.tool.register({
      name: 'api_batch_submit',
      description:
        'Send self-contained text tasks to the Claude Message Batches API using the API key (half price, billed to the API account; API usage draws on promo credit first, then purchased credit). Each item is answered independently with no tools or files, so put everything the model needs in the prompt. Results usually arrive within minutes; fetch them with api_batch_result.',
      inputSchema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 200,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Unique id, letters/digits/_/- (1-64)' },
                prompt: { type: 'string' },
              },
              required: ['id', 'prompt'],
            },
          },
          system: { type: 'string', description: 'Shared system prompt for every item' },
          model: { type: 'string', enum: MODELS, description: `Default ${DEFAULT_MODEL}` },
          max_tokens: { type: 'number', description: 'Per item, default 16000' },
        },
        required: ['items'],
      },
      isDeferred: false,
    })

    await $.tool.register({
      name: 'api_batch_result',
      description:
        'Check a batch sent with api_batch_submit. While it runs, returns its status; once ended, returns each item text by id and adds the estimated cost to the promo ledger.',
      inputSchema: {
        type: 'object',
        properties: { batch_id: { type: 'string' } },
        required: ['batch_id'],
      },
      isDeferred: false,
    })

    await $.tool.register({
      name: 'api_ask',
      description:
        'One immediate Messages API call with the API key, for a self-contained text task that cannot wait for a batch. Billed to the API account at standard price; this API usage draws on promo credit first, then purchased credit.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          system: { type: 'string' },
          model: { type: 'string', enum: MODELS, description: `Default ${DEFAULT_MODEL}` },
          max_tokens: { type: 'number', description: 'Default 16000' },
        },
        required: ['prompt'],
      },
      isDeferred: false,
    })

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (e.subagentType.endsWith(`:${WORKER}`) && r.agentId) {
      const id = r.agentId
      workerIds.add(id)
      const startedAt = await $.clock.now()
      await setWorkers($, cur => ({ ...cur, [id]: { description: e.description || WORKER, steps: 0, cost: 0, startedAt, lastAt: startedAt } }))
      startTick($, startedAt)
    }
    return r
  })

  // A worker's answer is its own turn.complete (agentId is the spawn's agentId): its chip turns to
  // ✅ for a few seconds and one line says what it came to. The last step's end_turn does the same
  // if this one never arrives.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId) await finishWorker($, e.agentId)
    return next(e)
  })

  // Steps answered here from the API, so no request goes out on the subscription:
  // every step of api-worker, and main's own once the plan is used up (or forced on).
  on('turn.step', async function* ($, e, next) {
    const worker = !!e.agentId && (await isWorker($, e.agentId))
    const main = !e.agentId && (await mainOnApi($, cfg))
    if (!worker && !main) return yield* next(e)
    const model = worker ? WORKER_MODEL : apiModelOf(e.model)
    if (main && e.index === 0) $.ui.toast('메인 대화를 API 키로 보내는 중 (구독 대신)')
    const done = (answer: string, stopReason: TurnStepResult['stopReason'], toolUses: { name: string; input: unknown }[] = [], usage: TurnUsage | null = null) =>
      ({ turnId: e.turnId, index: e.index, answer, toolUses, stopReason, usage })
    const fail = function* (why: string) {
      const text = `${worker ? 'api-worker' : 'api-router'}: API 호출 실패 (${why}). 구독으로 대신 보내지 않았어요.`
      yield { kind: 'text' as const, index: 0, text }
      yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage: null }
      return done(text, 'end_turn')
    }
    const msgs = await $.session.messages(e.agentId ? { agentId: e.agentId, as: 'api' } : { as: 'api' })
    if (!Array.isArray(msgs)) return yield* fail((msgs as { deny: string }).deny)
    if (main) await loadMainPrompt($)
    const messages = withThinking(workerMessages(msgs as never))
    // Main speaks with the engine's own system prompt when it has been seen, with a note on top.
    const system = worker
      ? WORKER_PROMPT
      : mainSystem
        ? `${MAIN_NOTE}\n\n${mainSystem}`
        : mainPrompt(await $.session.cwd())
    const think = !worker && thinkingOk(messages)
    let m: { content: Record<string, unknown>[]; stop_reason: string; usage: TurnUsage; model?: string }
    const send = (withThink: boolean) =>
      call($, cfg, 'POST', `${API}/messages`, {
        model,
        max_tokens: withThink ? 32000 : 16000,
        ...(withThink ? { thinking: { type: 'adaptive' } } : {}),
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: toolsFor(messages, !worker),
        // Without thinking, kept thinking blocks are dropped again.
        messages: withThink ? messages : messages.map(x => ({ ...x, content: x.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking') })),
      }, { timeoutMs: 600_000 })
    try {
      try {
        m = JSON.parse(await send(think))
      } catch (err) {
        // A model or history that refuses thinking gets one try without it.
        if (!think || !/API 400/.test(String((err as Error).message))) throw err
        m = JSON.parse(await send(false))
      }
    } catch (err) {
      return yield* fail(err instanceof Error ? err.message : String(err))
    }
    const stepCost = costOf(model, m.usage, 1)
    await addSpent($, cfg, 'ask', stepCost)
    if (worker && e.agentId) {
      const id = e.agentId
      const at = await $.clock.now()
      const tool = m.content.find(b => b.type === 'tool_use')
      const lastAction = tool ? actionOf(String(tool.name), tool.input) : undefined
      await setWorkers($, cur => {
        const was = cur[id] ?? { description: WORKER, steps: 0, cost: 0, startedAt: at }
        // A step means it is alive (again): lastAt moves, and a stale doneAt goes.
        const { doneAt: _gone, ...live } = was
        return { ...cur, [id]: { ...live, steps: was.steps + 1, cost: was.cost + stepCost, lastAt: at, ...(lastAction ? { lastAction } : {}) } }
      })
      startTick($, at)
    }
    const thoughts = m.content.filter(b => b.type === 'thinking' || b.type === 'redacted_thinking')
    const firstTool = m.content.find(b => b.type === 'tool_use')
    if (thoughts.length && firstTool) {
      thinkingByTool.set(String(firstTool.id), thoughts)
      if (thinkingByTool.size > 200) thinkingByTool.delete(thinkingByTool.keys().next().value!)
    }
    const toolUses: { name: string; input: unknown }[] = []
    let answer = ''
    let index = 0
    // A reply cut off by max_tokens may end in a tool call with its arguments cut: never run that one.
    const blocks = m.content.filter((b, i, all) => !(m.stop_reason === 'max_tokens' && b.type === 'tool_use' && i === all.length - 1))
    for (const b of blocks) {
      if (b.type === 'text') {
        answer += String(b.text)
        yield { kind: 'text' as const, index: index++, text: String(b.text) }
      } else if (b.type === 'tool_use') {
        toolUses.push({ name: String(b.name), input: b.input })
        yield { kind: 'tool' as const, index, id: String(b.id), name: String(b.name) }
        yield { kind: 'input' as const, index: index++, json: JSON.stringify(b.input ?? {}) }
      }
    }
    const reasons = ['end_turn', 'tool_use', 'max_tokens', 'stop_sequence', 'refusal', 'model_context_window_exceeded'] as const
    const stopReason = (reasons as readonly string[]).includes(m.stop_reason) ? (m.stop_reason as (typeof reasons)[number]) : 'end_turn'
    if (!answer && !toolUses.length && stopReason !== 'end_turn') {
      answer = `api-router: API가 빈 답으로 멈췄어요 (${stopReason}).`
      yield { kind: 'text' as const, index: index++, text: answer }
    }
    const usage = { ...m.usage, model: m.model ?? model }
    // A worker whose step ends with no tool to run is done, whether or not turn.complete names it.
    if (worker && e.agentId && stopReason === 'end_turn' && !toolUses.length) await finishWorker($, e.agentId)
    yield { kind: 'stop' as const, stopReason, usage }
    return done(answer, stopReason, toolUses, usage)
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) await takeWeekly($, cfg, e.rateLimits)
    await ensurePromoBase($, cfg)
    void pullPlanUsage($)
    return next(e)
  })

  on('command.run', { command: 'api-router' }, async ($, e) => {
    const arg = String(e.args ?? '').trim()
    if (arg === 'key') {
      await openKeyPane($)
      return { text: '키 입력 칸을 열었어요. 키는 대화에 남지 않고 파일에만 저장돼요.' }
    }
    // Model-free API use: works when the subscription is used up, since no model turn runs.
    // Optional model word first: opus | sonnet | haiku | fable.
    const direct = /^(ask|batch)(?:\s+(opus|sonnet|haiku|fable))?\s+([\s\S]+)$/.exec(arg)
    if (direct) {
      const pick = direct[2] ? MODELS.find(x => x.includes(direct[2]!)) : undefined
      const prompt = direct[3]!.trim()
      try {
        if (direct[1] === 'ask') return { text: await askOnce($, cfg, { prompt, model: pick }) }
        const id = `cmd-${await $.clock.now()}`
        const sent = await submitBatch($, cfg, { items: [{ id, prompt }], model: pick })
        const batchId = /msgbatch_[A-Za-z0-9]+/.exec(sent)?.[0] ?? ''
        return { text: `${sent}\n결과 보기: /api-router result ${batchId}` }
      } catch (err) {
        return { text: `API 호출 실패: ${String((err as Error).message ?? err)}` }
      }
    }
    const res = /^result\s+(msgbatch_[A-Za-z0-9]+)$/.exec(arg)
    if (res) {
      try {
        return { text: await batchResult($, cfg, res[1]!) }
      } catch (err) {
        return { text: `결과 조회 실패: ${String((err as Error).message ?? err)}` }
      }
    }
    const bal = /^balance\s+\$?([\d.,]+)(?:\s+\$?([\d.,]+))?$/.exec(arg)
    if (bal) {
      // Purchased first, then promo: the order the console's billing page shows them.
      await setBalance($, cfg, bal[1]!)
      if (bal[2]) await setPromo($, cfg, bal[2])
    }
    const lArg = /^level\s+([123])$/.exec(arg)
    if (lArg) {
      const l = Number(lArg[1]) as Level3
      await setLevel($, l)
      return { text: `라우팅 강도: ${l} ${STEP_LABEL[l]} — ${STEP_HINT[l]} (API ON일 때만 적용, 모든 세션)` }
    }
    const dArg = /^delegate\s+(ask|auto|off)$/.exec(arg)
    if (dArg) {
      const d = dArg[1] as Delegate
      await setDelegate($, d)
      return { text: `api-worker 위임: ${DELEGATE_LABEL[d]} (API ON일 때만 적용, 모든 세션)` }
    }
    const mainArg = /^main\s+(on|off|auto)$/.exec(arg)
    if (mainArg) {
      const r = mainArg[1] as 'on' | 'off' | 'auto'
      await update($, mainRoute, () => r)
      return {
        text:
          r === 'on'
            ? '이 세션의 메인 대화를 지금부터 API 키로 보내요 (정가, 도구는 Read·Write·Edit·Bash). 되돌리려면 /api-router main auto'
            : r === 'off'
              ? '이 세션의 메인 대화는 한도를 다 써도 구독으로만 보내요.'
              : '자동: 5시간이나 주간 한도가 100%가 되면 메인 대화를 API로 보내고, 초기화되면 구독으로 돌아와요.',
      }
    }
    if (arg === 'on' || arg === 'off' || arg === 'auto') await setMode($, arg)
    if (arg === '') await openDash($)
    if (arg === 'status' || arg === '') await pullPlanUsage($, true)
    const threshold = await thresholdOf($, cfg)
    const w = await read($, weekly)
    const b = await read($, batchSpent)
    const a = await read($, askSpent)
    const k = await read($, keyStatus)
    const now = await $.clock.now()
    return {
      text: [
        `mode: ${await read($, mode)} (routing ${(await isRouting($, cfg)) ? 'ON' : 'off'}, threshold ${threshold}%)`,
        `weekly: ${w ? `${w.percentUsed}%${w.resetsAt ? `, resets ${w.resetsAt}` : ''}` : 'no reading yet'}`,
        ...windowsOf(await read($, limits))
          .slice(2)
          .map(x => `${x.label}: ${x.reading ? `${x.reading.percentUsed}%` : 'no reading yet'}`),
        `promo left (estimate): ${usd(await promoLeft($, cfg, now))}, D-${daysLeft(cfg, now)}`,
        `purchased credit left (estimate): ${usd((await creditLeft($, cfg)).left)}`,
        `batch spent (est.): ${usd(b)} / immediate calls (est.): ${usd(a)}`,
        `key: ${k.hint || 'none'} (${k.message})`,
        `routing level: ${await routeLevelOf($, cfg)} (1 light, 2 normal, 3 maximum)`,
        `delegate to api-worker: ${await delegateOf($, cfg)} (applies while routing is ON)`,
        `main conversation: ${await read($, mainRoute)} (now on ${(await mainOnApi($, cfg)) ? 'the API key' : 'the subscription'})`,
      ].join('\n'),
    }
  })

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!(await isRouting($, cfg))) return r
    const w = await read($, weekly)
    const section = {
      id: 'api-router:routing',
      scope: 'session' as const,
      text:
        `API routing is ON${w ? ` (weekly subscription usage ${w.percentUsed}%)` : ''}. ` +
        'Follow the api-routing skill. ' +
        levelRule(await routeLevelOf($, cfg), await delegateOf($, cfg)) +
        'Keep back-and-forth and work that needs this conversation or other tools here.',
    }
    return { ...r, sections: [...r.sections, section] }
  })

  // The model's tools stop while API sending is OFF; the /api-router commands below are the
  // person's own explicit request and run either way (also once the subscription is used up).
  const reply = (text: string) => ({ result: text, content: [{ type: 'text' as const, text }] })
  const denyOf = (err: unknown) => ({ deny: String((err as Error).message ?? err) })

  on('tool.run', { tool: 'mcp__api-router__api_batch_submit' }, async ($, input) => {
    if (!(await isRouting($, cfg))) {
      return { deny: 'API sending is OFF (the band switch, a). Do this work here on the subscription instead.' }
    }
    const e = input as unknown as Record<string, unknown>
    try {
      return reply(
        await submitBatch($, cfg, {
          items: (e.items as { id: string; prompt: string }[]) ?? [],
          model: e.model,
          maxTokens: e.max_tokens,
          system: e.system,
        }),
      )
    } catch (err) {
      return denyOf(err)
    }
  })

  on('tool.run', { tool: 'mcp__api-router__api_batch_result' }, async ($, input) => {
    const e = input as unknown as Record<string, unknown>
    try {
      return reply(await batchResult($, cfg, String(e.batch_id ?? '')))
    } catch (err) {
      return denyOf(err)
    }
  })

  on('tool.run', { tool: 'mcp__api-router__api_ask' }, async ($, input) => {
    if (!(await isRouting($, cfg))) {
      return { deny: 'API sending is OFF (the band switch, a). Do this work here on the subscription instead.' }
    }
    const e = input as unknown as Record<string, unknown>
    try {
      return reply(await askOnce($, cfg, { prompt: String(e.prompt ?? ''), model: e.model, maxTokens: e.max_tokens, system: e.system }))
    } catch (err) {
      return denyOf(err)
    }
  })


  // Status strip above the prompt: a status pill, pastel Box gauges, a routing chip, two Buttons.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    const w = await read($, weekly)
    const k = await read($, keyStatus)
    const threshold = await thresholdOf($, cfg)
    const routing = await isRouting($, cfg)
    const now = await $.clock.now()
    const fresh = routing && now - (await read($, routedAt)) < 10 * 60_000
    const d = daysLeft(cfg, now)
    const left = await promoLeft($, cfg, now)
    const pct = w?.percentUsed ?? 0
    const mood = moodOf(w !== null, pct, threshold, fresh)
    const level = levelOf(w !== null, pct, threshold)
    const needKey = k.state === 'none' || k.state === 'error'

    const face = FACE[mood]
    const pctText = w ? `${pct}%` : '–'
    const until = countdown(w?.resetsAt, now)
    const resetText = until ? `${until} 초기화` : ''
    const promoText = `~${usd(left)}`
    const dText = d >= 0 ? `D-${d}` : '만료'
    const chipShort = routing ? '✨ API' : '구독 중'
    const chipLong = routing ? (fresh ? '🚀 방금 API로 전환!' : '✨ API로 보내는 중') : '🌱 구독으로 작업 중'
    const keyLabel = needKey ? '🔑 키 넣기' : '🔑 ✓'
    const m = await read($, mode)
    const credit = await creditLeft($, cfg)
    const creditText = `💳 ~${usd(credit.left)}`
    const switchLabel = `${routing ? '🟢 API ON' : '⚪ API OFF'}${m === 'auto' ? '' : ' ✋'}`
    const hiddenItems = await read($, bandHidden)
    const shown = (id: BandItem) => hiddenItems[id] !== true
    // On the desktop a band item leads with its Codex-drawn GIF icon, else its emoji.
    const Svg = e.surface !== 'terminal' ? $.ui.resolve(e).Svg : undefined
    const icon = (name: IconName, emoji: string) =>
      Svg && ICONS[name] ? (
        <Svg source={gifSvg(ICONS[name]!, 18)} alt={name} width={18} height={18} />
      ) : (
        <Text>{emoji}</Text>
      )

    // Convenience first: the API switch always opens the row and the key and dashboard
    // buttons always close it, so the controls never move. Between them the figures follow
    // the mode: API ON leads with the API money left, OFF with the Claude plan's usage.
    // Cells go to items in order of worth; what does not fit is left out.
    // Emoji are counted wide, with slack for a font that draws one wider.
    const autoLeft = 100 - threshold
    const autoShort = `🤖 ${autoLeft}%↓`
    const autoLong = `🤖 주간 ${autoLeft}% 남으면 API`
    const wins = windowsOf(await read($, limits))
    const fiveH = wins[0]!
    const fable = wins[2]!
    const miniText = (x: Win) => `${x.icon}${x.short} ${x.reading ? `${Math.round(x.reading.percentUsed)}%` : '–'}`
    const figs = bandFigures(routing)
    let used = 2
    const take = (cost: number) => {
      if (used + cost > cols) return false
      used += cost
      return true
    }
    const cost: Record<BandItem, number> = {
      switch: cellWidth(switchLabel) + 6,
      key: cellWidth(keyLabel) + (needKey ? 6 : 4),
      dash: 7,
      promo: cfg.promoBudget > 0 ? 3 + cellWidth(promoText) + 2 : Infinity,
      credit: cellWidth(creditText) + 2,
      weekly: cellWidth(LEVEL_EMOJI[level]) + 1 + cellWidth(pctText) + 2,
      fivehour: cellWidth(miniText(fiveH)) + 2,
      // Claude Code hands mods only the 5-hour and weekly windows; Fable shows once a reading of it arrives.
      fable: fable.reading !== null ? cellWidth(miniText(fable)) + 2 : Infinity,
      status: cellWidth(face) + 6,
      routing: cellWidth(chipShort) + 4,
    }
    // Worth after the controls: the mode's first three figures, the rest of the figures,
    // then the routing chip.
    const worth: BandItem[] = [...figs.slice(0, 3), ...figs.slice(3), 'routing']
    // The switch, the dashboard button and the key button stay whenever they are switched on,
    // however narrow the row: the worker chip and the figures take what is left.
    const on_ = new Set<BandItem>()
    for (const id of ['switch', 'dash', 'key'] as const) {
      if (!shown(id)) continue
      used += cost[id]
      on_.add(id)
    }
    // The api-worker chip comes next, ahead of every figure but behind the controls: its short
    // form is always drawn while a worker runs, and it widens (mid, then long) as the row has room.
    const work = workerTexts(await read($, workers), now, await read($, workerTick))
    const chipCost = (s: string) => cellWidth(s) + 4
    let workText = ''
    if (work) {
      workText = work.short
      used += chipCost(work.short)
      for (const longer of [work.long, work.mid]) {
        if (!take(chipCost(longer) - chipCost(work.short))) continue
        workText = longer
        break
      }
    }
    for (const id of worth) if (!on_.has(id) && shown(id) && take(cost[id])) on_.add(id)
    const has = (id: BandItem) => on_.has(id)
    // Extras widen what is already there, in the same spirit: the mode's own figures first.
    const showAuto = m === 'auto' && has('switch') && take(cellWidth(autoShort) + 2)
    const promoExtras = () => {
      showPromoGauge = has('promo') && take(9)
      showDays = has('promo') && take(cellWidth(dText) + 3)
    }
    const planExtras = () => {
      showWeekGauge = has('weekly') && take(11)
      showMiniGauges = (has('fivehour') || has('fable')) && take(has('fivehour') && has('fable') ? 16 : 8)
    }
    let showPromoGauge = false
    let showDays = false
    let showWeekGauge = false
    let showMiniGauges = false
    if (routing) {
      promoExtras()
      planExtras()
    } else {
      planExtras()
      promoExtras()
    }
    const longAuto = showAuto && take(cellWidth(autoLong) - cellWidth(autoShort))
    const showReset = has('weekly') && resetText !== '' && take(cellWidth(resetText) + 3)
    const longChip = has('routing') && take(cellWidth(chipLong) - cellWidth(chipShort))
    const longDash = has('dash') && take(cellWidth(' 대시보드'))
    const weekWidth = showWeekGauge && take(6) ? 16 : 10

    const mini = (x: Win) => (
      <Box key={`mini-${x.short}`} flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
        {icon(x.icon === '🪶' ? 'fable' : 'fivehour', x.icon)}
        {showMiniGauges ? gauge(Box, (x.reading?.percentUsed ?? 0) / 100, 6, winFill(x.reading?.percentUsed ?? 0)) : null}
        <Text color={x.reading ? winText(x.reading.percentUsed) : 'inactive'} tabular>
          {miniText(x).slice(x.icon.length)}
        </Text>
      </Box>
    )
    const figure = (id: BandItem) => {
      if (!has(id)) return null
      if (id === 'fivehour') return mini(fiveH)
      if (id === 'fable') return mini(fable)
      if (id === 'status')
        return (
          <Box key="status" flexDirection="row" gap={1} alignItems="center" flexShrink={0} paddingX={1} backgroundColor={LEVEL_FILL[level]}>
            {Svg && ICONS[STATUS_ICON[mood]] ? icon(STATUS_ICON[mood], '') : null}
            <Text color={INK} weight="bold">{Svg && ICONS[STATUS_ICON[mood]] ? face : `● ${face}`}</Text>
          </Box>
        )
      if (id === 'weekly')
        return (
          <Box key="weekly" flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
            {icon('weekly', LEVEL_EMOJI[level])}
            {showWeekGauge ? gauge(Box, pct / 100, weekWidth, LEVEL_FILL[level], threshold / 100) : null}
            <Text color={LEVEL_TEXT[level]} weight="bold" tabular>
              {pctText}
            </Text>
            {showReset ? <Text color="inactive">{`· ${resetText}`}</Text> : null}
          </Box>
        )
      if (id === 'promo')
        return (
          <Box key="promo" flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
            {icon('promo', '💗')}
            {showPromoGauge ? gauge(Box, left / promoBudget, 8, PINK) : null}
            <Text weight="semibold" tabular>
              {promoText}
            </Text>
            {showDays ? (
              <Text color={d <= 2 ? 'error' : 'inactive'} tabular>
                {`· ${dText}`}
              </Text>
            ) : null}
          </Box>
        )
      if (id === 'credit')
        return (
          <Box key="credit" flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
            {icon('credit', '💳')}
            <Text weight="bold" color={credit.left < 5 ? 'error' : undefined} tabular>
              {creditText.slice('💳 '.length)}
            </Text>
          </Box>
        )
      return null
    }

    return (
      <Box flexDirection="row" gap={2} alignItems="center">
        {has('switch') ? (
          <Box flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
            {Svg && ICONS[routing ? 'apion' : 'apioff'] ? icon(routing ? 'apion' : 'apioff', '') : null}
            {routing ? (
              <Button key="band-switch" label={switchLabel} hotkey="a" variant="primary" onPress={() => toggleRouting($, cfg)} />
            ) : (
              <Button key="band-switch" label={switchLabel} hotkey="a" onPress={() => toggleRouting($, cfg)} />
            )}
            {showAuto ? <Text color="inactive">{longAuto ? autoLong : autoShort}</Text> : null}
          </Box>
        ) : null}
        {work ? (
          <Box key="band-workers" flexShrink={0} paddingX={1} backgroundColor={work.done ? SKY : MINT}>
            <Text color={INK} weight="bold">
              {workText}
            </Text>
          </Box>
        ) : null}
        {figs.map(figure)}
        {!has('routing') ? null : routing ? (
          <Box flexShrink={0} paddingX={1} backgroundColor={fresh ? PINK : BUTTER}>
            <Text color={INK} weight="bold">
              {longChip ? chipLong : chipShort}
            </Text>
          </Box>
        ) : (
          <Box flexShrink={0} paddingX={1}>
            <Text color="inactive">{longChip ? chipLong : chipShort}</Text>
          </Box>
        )}
        <Box flexDirection="row" gap={1} alignItems="center" flexShrink={0}>
          {!has('key') ? null : needKey ? (
            <Button key="band-key" label={keyLabel} hotkey="k" variant="primary" onPress={() => openKeyPane($)} />
          ) : (
            <Button key="band-key" label={keyLabel} hotkey="k" dimColor onPress={() => openKeyPane($)} />
          )}
          {has('dash') ? (
            <Button key="band-dash" label={longDash ? '📊 대시보드' : '📊'} hotkey="d" onPress={() => openDash($)} />
          ) : null}
        </Box>
      </Box>
    )
  })

  // Dashboard pane: a hero card with the weekly figure, then pastel cards of Box gauges.
  on('ui.render', { component: 'Pane', requestId: DASH }, async ($, e) => {
    const { Box, Text, Button, Link, Input } = $.ui.resolve(e)
    const cols = e.props.bodyColumns
    const G = Math.max(12, Math.min(60, cols - 10))
    const w = await read($, weekly)
    const m = await read($, mode)
    const dg = await delegateOf($, cfg)
    const lv = await routeLevelOf($, cfg)
    const threshold = await thresholdOf($, cfg)
    const routing = await isRouting($, cfg)
    const spent = await read($, batchSpent)
    const asked = await read($, askSpent)
    const batches = await read($, batchCount)
    const days = await read($, daily)
    const k = await read($, keyStatus)
    const now = await $.clock.now()
    const fresh = routing && now - (await read($, routedAt)) < 10 * 60_000
    const d = daysLeft(cfg, now)
    const left = await promoLeft($, cfg, now)
    const promoAt = await promoBaseOf($, cfg)
    const total = Math.max(1, Math.ceil((Date.parse(cfg.promoExpires) - (Date.parse(cfg.promoGranted) || 0)) / 86_400_000))
    const pct = w?.percentUsed ?? 0
    const mood = moodOf(w !== null, pct, threshold, fresh)
    const level = levelOf(w !== null, pct, threshold)
    const needKey = k.state === 'none' || k.state === 'error'
    const until = countdown(w?.resetsAt, now)
    const clock = resetClock(w?.resetsAt)
    const gap = Math.round((threshold - pct) * 10) / 10

    const HSvg = e.surface !== 'terminal' ? $.ui.resolve(e).Svg : undefined
    // The hero's figure: a pastel tile holding the weekly percentage.
    const heroTile = (
      <Box flexDirection="column" alignItems="center" flexShrink={0} paddingX={2} paddingY={1} borderStyle="round" borderColor={LEVEL_FILL[level]} backgroundColor={LEVEL_FILL[level]}>
        <Text color={INK} weight="bold" size="title" tabular>
          {w ? `${pct}%` : '–'}
        </Text>
        <Box flexDirection="row" gap={1} alignItems="center">
          {HSvg && ICONS[STATUS_ICON[mood]] ? (
            <HSvg source={gifSvg(ICONS[STATUS_ICON[mood]]!, 22)} alt={FACE[mood]} width={22} height={22} />
          ) : null}
          <Text color={INK} weight="semibold">{HSvg && ICONS[STATUS_ICON[mood]] ? FACE[mood] : `● ${FACE[mood]}`}</Text>
        </Box>
      </Box>
    )

    const usageWins = windowsOf(await read($, limits))
    const bandOff = await read($, bandHidden)
    const DSvg = e.surface !== 'terminal' ? $.ui.resolve(e).Svg : undefined
    // A card heading: its Codex-drawn GIF icon on the desktop, else its emoji.
    const head = (name: IconName, emoji: string, words: string) => (
      <Box flexDirection="row" gap={1} alignItems="center">
        {DSvg && ICONS[name] ? <DSvg source={gifSvg(ICONS[name]!, 24)} alt={name} width={24} height={24} /> : <Text weight="bold" size="heading">{emoji}</Text>}
        <Text weight="bold" size="heading">
          {words}
        </Text>
      </Box>
    )
    const credit = await creditLeft($, cfg)
    const loadedBal = await read($, balance)
    const bal = loadedBal.at === 0 && loadedBal.amount === 0 ? defaultBalance(cfg) : loadedBal
    const editingBalance = await read($, balanceEdit)
    const open = await read($, dashOpen)
    const sinceSpent = Math.max(0, purchasedSpent(promoAt, spent, asked, promoBudget > 0) - bal.spentAt)
    const balDate = bal.at ? `${String(kst(bal.at).getUTCMonth() + 1).padStart(2, '0')}/${String(kst(bal.at).getUTCDate()).padStart(2, '0')}` : '?'

    const statusChip = (
      <Box flexShrink={0} paddingX={1} backgroundColor={routing ? (fresh ? PINK : BUTTER) : MINT}>
        <Text color={INK} weight="bold">
          {routing ? (fresh ? '🚀 방금 API로 전환!' : '✨ API로 보내는 중') : '🌱 구독으로 작업 중'}
        </Text>
      </Box>
    )

    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box paddingX={1} backgroundColor={LEVEL_FILL[level]}>
              <Text color={INK} weight="bold">{`● ${FACE[mood]}`}</Text>
            </Box>
            <Text color={LEVEL_TEXT[level]} weight="bold" size="heading" tabular>
              {w ? `${pct}%` : '–'}
            </Text>
          </Box>
          {gauge(Box, pct / 100, Math.max(8, Math.min(24, cols - 2)), LEVEL_FILL[level], threshold / 100)}
          <Text color="inactive" wrap="truncate-end">{`💗 ~${usd(left)} · ${d >= 0 ? `D-${d}` : '만료'} (추정)`}</Text>
        </Box>
      )
    }

    // Weekly hero: where the threshold tick sits under the gauge.
    const mk = Math.min(G - 1, Math.max(0, Math.round((threshold / 100) * G)))
    const tickRight = `▲ 전환 기준 ${threshold}%`
    const tickFits = mk + cellWidth(tickRight) <= G
    const hello = !w
      ? '아직 사용량을 못 읽었어요'
      : gap <= 0
        ? `이번 주 ${pct}% 썼어요 · 기준을 넘었어요!`
        : `이번 주 ${pct}% 썼어요`
    const sub = !w
      ? '조금만 기다리면 알려 줄게요 💤'
      : gap <= 0
        ? `기준(${threshold}%)을 ${-gap}%p 넘었어요`
        : `기준(${threshold}%)까지 ${gap}%p 남았어요`

    // Promo: burn-down against the days left, from the 7-day average.
    const recent: string[] = []
    for (let i = 6; i >= 0; i -= 1) recent.push(dayKey(now - i * 86_400_000))
    const today = recent[6]
    const week = recent.reduce((sum, day) => sum + (days[day] ?? 0), 0)
    const avg = week / 7
    const maxDay = Math.max(0.01, ...recent.map(day => days[day] ?? 0))
    const leftFrac = left / Math.max(0.01, promoBudget)
    const timeFrac = Math.max(0, d) / total
    const projected = left - avg * Math.max(0, d)
    const forecast =
      d < 0
        ? { color: 'error', text: '프로모션 기간이 끝났어요 🥲' }
        : left <= 0
          ? { color: 'error', text: '프로모 크레딧을 다 쓴 것 같아요 (추정)' }
          : avg <= 0
            ? { color: 'warning', text: `요즘 안 썼어요 · 이대로면 ~${usd(left)} 가 그냥 사라져요 🥺` }
            : projected > 0
              ? { color: 'warning', text: `이대로면 만료 전 ~${usd(projected)} 남아요 (하루 평균 ~${usd(avg)})` }
              : { color: 'error', text: `이대로면 약 ${Math.max(1, Math.floor(left / avg))}일 뒤 다 써요 (하루 평균 ~${usd(avg)})` }
    const perDay = d > 0 && left > 0 ? `알뜰하게 다 쓰려면 하루 ~${usd(left / d)}` : ''

    const barMax = Math.max(6, G - 20)
    const labelW = 10
    const spendTotal = spent + asked
    const keyColor = k.state === 'ok' ? 'success' : k.state === 'error' ? 'error' : k.state === 'saved' ? 'suggestion' : 'warning'
    const step = k.state === 'none' ? 1 : k.hint ? 3 : 2
    const stepMark = (n: number) => (n < step ? '✓' : n === step ? '▶' : '·')
    const stepColor = (n: number) => (n < step ? 'success' : n === step ? 'claude' : 'inactive')

    // With API ON the API money leads; with it OFF, the plan's usage does.
    const usageCard = (
      <Box key="card-usage" flexDirection="column" borderStyle="round" borderColor={MINT} paddingX={2}>
          {head('dashboard', '📈', '구독 사용량 한눈에')}
          {(open.usage ? usageWins : usageWins.slice(0, 2)).map(x => (
            <Box key={`win-${x.id}`} flexDirection="row" gap={1} alignItems="center">
              <Box width={14} flexShrink={0}>
                <Text weight="semibold">{`${x.icon} ${x.label}`}</Text>
              </Box>
              {gauge(Box, (x.reading?.percentUsed ?? 0) / 100, Math.max(8, G - 34), winFill(x.reading?.percentUsed ?? 0))}
              <Text color={x.reading ? winText(x.reading.percentUsed) : 'inactive'} weight="bold" tabular>
                {x.reading ? `${x.reading.percentUsed}%` : '–'}
              </Text>
              <Text color="inactive" wrap="truncate-end">
                {x.reading
                  ? countdown(x.reading.resetsAt, now)
                    ? `${countdown(x.reading.resetsAt, now)} 초기화`
                    : ''
                  : x.icon === '🪶'
                    ? '로그인 사용량에서 읽는 중이에요 · 5분마다 갱신'
                    : '아직 못 읽었어요'}
              </Text>
            </Box>
          ))}
        </Box>
    )
    const creditCard = (
      <Box key="card-credit" flexDirection="column" borderStyle="round" borderColor={SKY} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('credit', '💳', '남은 API 크레딧')}
            <Text color={credit.left < 5 ? 'error' : 'success'} weight="bold" size="title" tabular>
              {`~${usd(credit.left)}`}
            </Text>
          </Box>
          {gauge(Box, bal.amount > 0 ? credit.left / bal.amount : 0, G, SKY)}
          {open.credit ? <Text color="inactive">{`콘솔 잔액 ${usd(bal.amount)} (${balDate} 확인) − 그 뒤 쓴 돈 ~${usd(sinceSpent)} · 추정`}</Text> : null}
          {open.credit && promoBudget > 0 ? <Text color="inactive">{`💗 프로모 ~${usd(left)} · ${d >= 0 ? `D-${d}` : '만료'} · API 사용은 프로모부터 써요`}</Text> : null}
          {!open.credit ? null : editingBalance ? (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text>구매 크레딧 $</Text>
              <Input key="balance" label="구매 크레딧" placeholder="50.00" submitLabel="저장" autoFocus onSubmit={value => setBalance($, cfg, value)} />
              {promoBudget > 0 ? <Text>프로모 $</Text> : null}
              {promoBudget > 0 ? <Input key="promo" label="프로모 크레딧" placeholder="80.00" submitLabel="저장" onSubmit={value => setPromo($, cfg, value)} /> : null}
              <Button key="balance-cancel" label="닫기" onPress={() => toggleBalanceEdit($)} />
            </Box>
          ) : (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Button key="balance-edit" label="✏️ 콘솔 값 맞추기 (b)" hotkey="b" onPress={() => toggleBalanceEdit($)} />
              <Link key="billing" href={BILLING_URL} label="💳 콘솔에서 확인 ↗" />
            </Box>
          )}
        </Box>
    )
    // The promo is spent first, so it leads while any is left (an expired grant counts as 0 left).
    const promoLead = promoBudget > 0 && left > 0
    const promoCard = !open.credit ? (
      <Box key="card-promo" flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('promo', '💗', '프로모 크레딧')}
            <Text weight="bold" size="title" tabular>
              {`~${usd(left)}`}
            </Text>
          </Box>
          {gauge(Box, leftFrac, G, PINK)}
        </Box>
    ) : (
      <Box key="card-promo" flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('promo', '💗', '프로모 크레딧')}
            <Text weight="bold" size="title" tabular>
              {`~${usd(left)}`}
            </Text>
            <Text color="inactive">{`남았어요 / ${usd(promoBudget)} · 콘솔 ${usd(promoAt.amount)} (${String(kst(promoAt.at).getUTCMonth() + 1).padStart(2, '0')}/${String(kst(promoAt.at).getUTCDate()).padStart(2, '0')}) − 그 뒤 API ~${usd(Math.max(0, promoSpent(promoAt, spent, asked)))}`}</Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box width={labelW} flexShrink={0}>
              <Text color="inactive">🍬 크레딧</Text>
            </Box>
            {gauge(Box, leftFrac, barMax, PINK)}
            <Text tabular>{`${Math.round(clamp01(leftFrac) * 100)}%`}</Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box width={labelW} flexShrink={0}>
              <Text color="inactive">📅 기간</Text>
            </Box>
            {gauge(Box, timeFrac, barMax, d <= 2 ? PEACH : LAVENDER)}
            <Text color={d <= 2 ? 'error' : 'text'} tabular>
              {d >= 0 ? `D-${d}` : '만료'}
            </Text>
          </Box>
          <Text color={forecast.color}>{forecast.text}</Text>
          {perDay ? <Text color="inactive">{`${perDay} · 금액은 모두 추정`}</Text> : null}
        </Box>
    )

    // A section's title row: its one summary line with the big numbers, and a Button that opens the full cards.
    const SECTION_KEY: Record<DashSection, string> = { usage: 'u', credit: 'g', route: 'o', settings: 's' }
    const sectionRow = (id: DashSection, title: string, summary: string) => (
      <Box key={`row-${id}`} flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
        <Text weight="bold" color="inactive">{title}</Text>
        <Text weight="bold">{summary}</Text>
        <Button key={`sec-${id}`} label={`${open[id] ? '접기 ▴' : '자세히 ▾'} (${SECTION_KEY[id]})`} hotkey={SECTION_KEY[id]} dimColor={!open[id]} onPress={() => toggleDashSection($, id)} />
      </Box>
    )
    const pctOf = (id: string) => {
      const r = usageWins.find(x => x.id === id)?.reading
      return r ? `${r.percentUsed}%` : '–'
    }
    const MODE_LABEL: Record<RouteMode, string> = { auto: '자동', on: '항상 API', off: '끄기' }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="column" borderStyle="round" borderColor={LEVEL_FILL[level]} paddingX={2} paddingY={1}>
          <Box flexDirection="row" gap={2} alignItems="center">
            {heroTile}
            <Box flexDirection="column">
              <Text weight="bold" size="heading">
                {routing ? `💳 API 남은 돈 ~${usd(left + credit.left)}` : `${LEVEL_EMOJI[level]} ${hello}`}
              </Text>
              <Text color={routing ? 'inactive' : gap <= 0 && w ? 'error' : 'inactive'}>
                {routing ? `${promoBudget > 0 ? `프로모 ~${usd(left)} 먼저 · ` : ''}구매 크레딧 ~${usd(credit.left)} · ${hello}` : `${sub} · 💳 API 남은 돈 ~${usd(left + credit.left)}`}
              </Text>
            </Box>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center" marginTop={1}>
            {statusChip}
            {routing ? (
              <Button key="switch" label="🟢 API로 보내기 ON · 끄기 (a)" hotkey="a" variant="primary" onPress={() => toggleRouting($, cfg)} />
            ) : (
              <Button key="switch" label="⚪ API로 보내기 OFF · 켜기 (a)" hotkey="a" onPress={() => toggleRouting($, cfg)} />
            )}
            {m !== 'auto' ? (
              <Button key="switch-auto" label="🤖 자동으로" dimColor onPress={() => setMode($, 'auto')} />
            ) : null}
          </Box>
        </Box>

        {needKey ? (
          <Box flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
            <Text weight="bold" size="heading">
              🔑 시작하기 · 키를 넣으면 바로 시작해요
            </Text>
            <Box flexDirection="row" gap={1}>
              <Text color={stepColor(1)} weight="bold">{`${stepMark(1)} ①`}</Text>
              <Link key="getkey" href={KEYS_URL} label="🔑 키 받기 ↗" />
              <Text color="inactive">콘솔에서 새 키 만들기</Text>
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={stepColor(2)} weight="bold">{`${stepMark(2)} ②`}</Text>
              <Text>📋 붙여넣고 저장</Text>
              <Button key="key" label="🔑 키 넣기 (k)" hotkey="k" variant="primary" onPress={() => openKeyPane($)} />
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={stepColor(3)} weight="bold">{`${stepMark(3)} ③`}</Text>
              <Text>✅ 확인</Text>
              <Text color="inactive">테스트 호출 없이 /v1/models 확인</Text>
            </Box>
            {k.state === 'error' ? (
              <Box flexDirection="row" gap={1} alignItems="center">
                <Text color="error">{k.hint ? `⚠️ ${k.hint} · ${k.message}` : `⚠️ ${k.message}`}</Text>
                {k.hint ? <Button key="retry" label="다시 시도 (r)" hotkey="r" onPress={() => recheckKey($, cfg)} /> : null}
              </Box>
            ) : null}
          </Box>
        ) : null}

        {sectionRow('usage', '① 구독 사용량', `5시간 ${pctOf('five_hour')} · 주간 ${pctOf('seven_day')}`)}
        {usageCard}

        {open.usage ? (
        <Box flexDirection="column" borderStyle="round" borderColor={LEVEL_FILL[level]} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('weekly', LEVEL_EMOJI[level], '주간 구독 사용량')}
            <Text color={LEVEL_TEXT[level]} weight="bold" size="title" tabular>
              {w ? `${pct}%` : '–'}
            </Text>
          </Box>
          {gauge(Box, pct / 100, G, LEVEL_FILL[level], threshold / 100)}
          {tickFits ? (
            <Box flexDirection="row" width={G}>
              <Box width={mk} flexShrink={0} />
              <Text color="inactive" wrap="truncate-end">
                {tickRight}
              </Text>
            </Box>
          ) : (
            <Box flexDirection="row" width={mk + 1} justifyContent="flex-end">
              <Text color="inactive" wrap="truncate-end">{`전환 기준 ${threshold}% ▲`}</Text>
            </Box>
          )}
          {until ? <Text color="inactive">{`⏰ ${until} 초기화${clock ? ` (${clock})` : ''}`}</Text> : null}
        </Box>
        ) : null}

        {sectionRow(
          'credit',
          '② 남은 API 크레딧',
          promoLead
            ? `프로모 ~${usd(left)} · API ~${usd(credit.left)}`
            : `API ~${usd(credit.left)}${promoBudget > 0 ? ' · 프로모 소진' : ''}`,
        )}
        {open.credit
          ? promoLead
            ? [promoCard, creditCard]
            : [creditCard, promoBudget > 0 ? promoCard : null]
          : promoLead
            ? promoCard
            : creditCard}

        {sectionRow('route', '③ 라우팅 (API로 보낸 일)', `7일 지출 ~${usd(week)}`)}
        {open.route ? (
        <Box flexDirection="column" borderStyle="round" borderColor={SKY} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('dashboard', '📊', '최근 7일 API 지출')}
            <Text color="inactive">추정</Text>
          </Box>
          {recent.map(day => {
            const v = days[day] ?? 0
            const n = v > 0 ? Math.max(1, Math.round((v / maxDay) * barMax)) : 0
            return (
              <Box key={`day-${day}`} flexDirection="row" gap={1} alignItems="center">
                <Box width={labelW} flexShrink={0}>
                  <Text color={day === today ? 'text' : 'inactive'} weight={day === today ? 'bold' : 'regular'}>
                    {dayLabel(day)}
                  </Text>
                </Box>
                {n > 0 ? (
                  <Box width={n} height={1} flexShrink={0} backgroundColor={day === today ? PINK : SKY} />
                ) : (
                  <Box width={1} height={1} flexShrink={0} backgroundColor="subtle" />
                )}
                <Text color={v > 0 ? 'text' : 'inactive'} tabular>
                  {v > 0 ? usd(v) : '–'}
                </Text>
              </Box>
            )
          })}
          <Text color="inactive">{`7일 합계 ~${usd(week)} · 하루 평균 ~${usd(avg)}`}</Text>
        </Box>
        ) : null}

        <Box flexDirection="column" borderStyle="round" borderColor={MINT} paddingX={2}>
          {head('routing', '🚀', '라우팅 요약')}
          <Box flexDirection="row" gap={2}>
            <Text>
              배치 <Text weight="bold">{`${batches}건`}</Text>
            </Text>
            <Text>
              배치 지출 <Text weight="bold">{`~${usd(spent)}`}</Text>
            </Text>
            <Text color="success">
              아낀 돈 <Text weight="bold">{`~${usd(spent)}`}</Text>
            </Text>
          </Box>
          {spendTotal > 0 ? (
            <Box flexDirection="row" gap={1} alignItems="center">
              {gauge(Box, spent / spendTotal, barMax, MINT)}
              <Text color="inactive">{`배치 ${Math.round((spent / spendTotal) * 100)}% · 즉시 ${Math.round((asked / spendTotal) * 100)}%`}</Text>
            </Box>
          ) : null}
          <Text color="inactive">{`아낀 돈 = 정가 대비 배치 반값 기준 · 즉시 호출 ~${usd(asked)} · 실제 청구는 콘솔 기준 (모두 추정)`}</Text>
        </Box>

        {sectionRow('settings', '④ 설정', `${MODE_LABEL[m]} · ${lv} ${STEP_LABEL[lv]} · ${DELEGATE_LABEL[dg]}`)}
        {open.settings ? (
        <Box key="settings-cards" flexDirection="column" gap={1}>
        <Box flexDirection="column" borderStyle="round" borderColor={LAVENDER} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="center">
            {head('apion', '🎛', 'API로 보내기 설정')}
            {m === 'auto' ? (
              <Button key="auto" label="자동 (1)" hotkey="1" variant="primary" onPress={() => setMode($, 'auto')} />
            ) : (
              <Button key="auto" label="자동 (1)" hotkey="1" onPress={() => setMode($, 'auto')} />
            )}
            {m === 'on' ? (
              <Button key="on" label="항상 API (2)" hotkey="2" variant="primary" onPress={() => setMode($, 'on')} />
            ) : (
              <Button key="on" label="항상 API (2)" hotkey="2" onPress={() => setMode($, 'on')} />
            )}
            {m === 'off' ? (
              <Button key="off" label="끄기 (3)" hotkey="3" variant="primary" onPress={() => setMode($, 'off')} />
            ) : (
              <Button key="off" label="끄기 (3)" hotkey="3" onPress={() => setMode($, 'off')} />
            )}
          </Box>
          <Text color="inactive">
            {m === 'auto'
              ? `자동: 주간 남은 양이 ${100 - threshold}% 이하가 되면 알아서 켜져요`
              : m === 'on'
                ? '항상 API: 주간 사용량과 상관없이 무거운 글 작업을 API로 보내요'
                : '끄기: 모든 작업을 구독으로만 해요'}
          </Text>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text color="inactive">🤖 자동 전환 기준(주간 사용)</Text>
            <Button key="th-down" label="−5 (m)" hotkey="m" onPress={() => bumpThreshold($, cfg, -5)} />
            <Text weight="bold" tabular>{`${threshold}%`}</Text>
            <Button key="th-up" label="+5 (p)" hotkey="p" onPress={() => bumpThreshold($, cfg, 5)} />
            <Text color="inactive">(50–95)</Text>
          </Box>
          <Text color="inactive">{m === 'auto' ? '🤖 자동 모드 · 스위치를 누르면 손으로 고정돼요' : '✋ 손으로 고정됨 · 자동으로 돌아가려면 1'}</Text>
          <Text color={m === 'auto' ? 'claude' : 'inactive'}>{`🤖 자동 모드 기준: 주간 남은 양이 ${100 - threshold}% 이하(사용 ${threshold}% 이상)가 되면 무거운 글 작업을 API(배치, 반값)로 보내요.`}</Text>
          <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
            <Text>📶 ON일 때 보낼 양</Text>
            {([1, 2, 3] as const).map(l =>
              lv === l ? (
                <Button key={`level-${l}`} label={`✓ ${l} ${STEP_LABEL[l]} (${'zcv'[l - 1]})`} hotkey={'zcv'[l - 1]!} variant="primary" onPress={() => setLevel($, l)} />
              ) : (
                <Button key={`level-${l}`} label={`${l} ${STEP_LABEL[l]} (${'zcv'[l - 1]})`} hotkey={'zcv'[l - 1]!} dimColor onPress={() => setLevel($, l)} />
              ),
            )}
          </Box>
          <Text color="inactive">{`📶 ${lv} ${STEP_LABEL[lv]}: ${STEP_HINT[lv]}`}</Text>
          <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
            <Text>🤝 ON일 때 파일·명령 작업을 api-worker(API 키)로</Text>
            {(['ask', 'auto', 'off'] as const).map((d, i) =>
              dg === d ? (
                <Button key={`delegate-${d}`} label={`✓ ${DELEGATE_LABEL[d]} (${'qwe'[i]})`} hotkey={'qwe'[i]!} variant="primary" onPress={() => setDelegate($, d)} />
              ) : (
                <Button key={`delegate-${d}`} label={`${DELEGATE_LABEL[d]} (${'qwe'[i]})`} hotkey={'qwe'[i]!} dimColor onPress={() => setDelegate($, d)} />
              ),
            )}
          </Box>
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor={PEACH} paddingX={2}>
          {head('dashboard', '🧩', '채팅창 위 띠에 보일 항목')}
          <Text color="inactive">띠에 보이는 순서예요 · 누르면 켜고 꺼요 · API ON이면 돈, OFF면 사용량이 앞에 와요 · 폭이 좁으면 덜 중요한 것부터 빠져요</Text>
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {bandOrder(routing).map(id => BAND_ITEMS.find(x => x.id === id)!).map(item =>
              bandOff[item.id] ? (
                <Button key={`band-${item.id}`} label={`○ ${item.label}`} dimColor onPress={() => toggleBandItem($, item.id)} />
              ) : (
                <Button key={`band-${item.id}`} label={`✓ ${item.label}`} variant="primary" onPress={() => toggleBandItem($, item.id)} />
              ),
            )}
          </Box>
        </Box>

        {needKey ? null : (
          <Box flexDirection="column" borderStyle="round" borderColor={BUTTER} paddingX={2}>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text weight="bold" size="heading">
                🔑 API 키
              </Text>
              <Text color={keyColor}>{k.hint ? `${k.hint} · ${k.message}` : k.message}</Text>
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Button key="key" label="키 바꾸기 (k)" hotkey="k" onPress={() => openKeyPane($)} />
              <Button key="retry" label="연결 확인 (r)" hotkey="r" onPress={() => recheckKey($, cfg)} />
              <Link key="getkey" href={KEYS_URL} label="키 받기 ↗" />
            </Box>
          </Box>
        )}
        </Box>
        ) : null}
      </Box>
    )
  })

  // Key entry pane: the key goes straight to the file, never to the conversation.
  on('ui.render', { component: 'Pane', requestId: KEYPANE }, async ($, e) => {
    const { Box, Text, Input, Button, Link } = $.ui.resolve(e)
    const k = await read($, keyStatus)
    const view = await read($, keyView)
    const check = await read($, keyCheck)
    const path = await keyPath($, cfg)
    const entering = view === 'edit' || k.state === 'none' || (k.state === 'error' && !k.hint)
    const keyColor = k.state === 'ok' ? 'success' : k.state === 'error' ? 'error' : 'suggestion'
    const keyFill = k.state === 'ok' ? MINT : k.state === 'error' ? PEACH : SKY

    if (view === 'confirm') {
      return (
        <Box flexDirection="column" gap={1} padding={1}>
          <Text weight="bold" size="heading">
            🗑 저장된 키를 지울까요?
          </Text>
          <Text color="inactive">{`${k.hint || '키'} · 지우면 API 라우팅이 멈춰요. 콘솔의 키 자체는 그대로예요.`}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="wipe" label="지우기 (y)" hotkey="y" variant="primary" onPress={() => clearKey($, cfg)} />
            <Button key="cancel" label="취소 (n)" hotkey="n" onPress={() => setKeyView($, 'auto')} />
          </Box>
        </Box>
      )
    }

    if (!entering) {
      return (
        <Box flexDirection="column" gap={1} padding={1}>
          <Text weight="bold" size="heading">
            🔑 Anthropic API 키
          </Text>
          <Box flexDirection="column" borderStyle="round" borderColor={keyFill} paddingX={2} paddingY={1}>
            <Text color={keyColor} weight="bold" size="heading">
              {k.state === 'ok'
                ? '🎉 연결됐어요!'
                : k.state === 'error'
                  ? '⚠️ 확인에 실패했어요'
                  : '🔒 키가 저장돼 있어요'}
            </Text>
            <Text mono>{k.hint}</Text>
            <Text color={k.state === 'error' ? 'error' : 'inactive'}>{k.message}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            {k.state === 'error' ? (
              <Button key="retry" label="다시 시도 (t)" hotkey="t" variant="primary" onPress={() => recheckKey($, cfg)} />
            ) : (
              <Button key="retry" label="연결 확인 (t)" hotkey="t" onPress={() => recheckKey($, cfg)} />
            )}
            <Button key="again" label="다시 입력 (r)" hotkey="r" onPress={() => setKeyView($, 'edit')} />
            <Button key="ask-wipe" label="지우기 (x)" hotkey="x" onPress={() => setKeyView($, 'confirm')} />
          </Box>
          <Text color="inactive">{`저장 위치: ${path}`}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="dash" label="📊 대시보드 (d)" hotkey="d" onPress={() => openDash($)} />
            <Button key="close" label="닫기 (esc)" onPress={() => closeKeyPane($)} />
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          <Text weight="bold" size="heading">
            키를 넣으면 바로 시작해요 🔑
          </Text>
        </Box>
        <Box flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text weight="bold">① 🔑</Text>
            <Link key="getkey" href={KEYS_URL} label="키 받기 ↗" />
            <Text color="inactive">콘솔에서 새 키를 만들고 복사해요</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Text weight="bold">② 📋</Text>
            <Text>붙여넣기 — 아래 칸에 넣고 Enter 또는 저장</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Text weight="bold">③ ✅</Text>
            <Text>확인</Text>
            <Text color="inactive">테스트 호출 없이 /v1/models 로 연결만 봐요</Text>
          </Box>
        </Box>
        <Input
          key="apikey"
          label="API 키"
          placeholder="sk-ant-api03-…"
          submitLabel="저장"
          autoFocus
          onInput={value => noteDraft($, cfg, value)}
          onSubmit={value => saveFromPane($, cfg, value)}
        />
        <Text color={check === 'ok' ? 'success' : check === 'empty' ? 'inactive' : 'warning'}>
          {check === 'ok'
            ? '✨ 형식 OK · Enter 또는 저장을 누르세요'
            : check === 'bad'
              ? '⚠️ sk-ant- 로 시작해야 해요'
              : check === 'short'
                ? '조금 더 길어야 해요 · 키 전체를 붙여넣었는지 확인해 주세요'
                : '🤫 키는 대화에 남지 않고 파일에만 저장돼요'}
        </Text>
        {k.state === 'error' && k.message ? <Text color="error">{k.message}</Text> : null}
        <Box flexDirection="row" gap={1}>
          <Button key="save" label="저장" variant="primary" onPress={() => saveDraft($, cfg)} />
          {view === 'edit' ? <Button key="cancel" label="취소" onPress={() => setKeyView($, 'auto')} /> : null}
          <Button key="dash" label="📊 대시보드" onPress={() => openDash($)} />
          <Button key="close" label="닫기 (esc)" onPress={() => closeKeyPane($)} />
        </Box>
        <Text color="inactive">{`저장 위치: ${path}`}</Text>
      </Box>
    )
  })
}
