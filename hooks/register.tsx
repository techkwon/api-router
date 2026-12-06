import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepResult, TurnUsage } from 'claude-code'

import type { BandItem, Balance, PromoBase, KeyCheck, KeyStatus, KeyView, PlanUsageState, RouteMode, Weekly, WorkerRun } from '../types'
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
// Instant calls counted: one per api_ask / /api-router ask, per api-worker run (not per step), per main-on-API turn.
const askCount = atom({ plugin: 'api-router', key: 'askCount' } as const, 0)
const thresholdOverride = atom({ plugin: 'api-router', key: 'thresholdOverride' } as const, null as number | null)
const routedAt = atom({ plugin: 'api-router', key: 'routedAt' } as const, 0)
const balance = atom({ plugin: 'api-router', key: 'balance' } as const, { amount: 0, at: 0, spentAt: 0 } as Balance)
const limits = atom({ plugin: 'api-router', key: 'limits' } as const, {} as Record<string, { percentUsed: number; resetsAt?: string }>)
const bandHidden = atom({ plugin: 'api-router', key: 'bandHidden' } as const, {} as Partial<Record<BandItem, boolean>>)
type Lang = 'ko' | 'en'
// The language renders read. Only session.start and `/api-router lang` write it (see resolveLang).
const langAtom = atom({ plugin: 'api-router', key: 'lang' } as const, 'ko' as Lang)
const langChoiceAtom = atom({ plugin: 'api-router', key: 'langChoice' } as const, 'auto' as 'auto' | 'ko' | 'en')
const tr = (lang: Lang, ko: string, en: string) => (lang === 'en' ? en : ko)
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
const BAND_LABEL_EN: Record<BandItem, string> = {
  status: 'Status',
  weekly: 'Weekly usage',
  fivehour: '5 hours',
  fable: 'Fable',
  credit: 'Credit left',
  promo: 'Promo',
  routing: 'Routing status',
  switch: 'API ON/OFF',
  key: 'Key button',
  dash: 'Dashboard button',
}
// The key card shows the stored key-check message; this reads it in English (a message with a detail keeps its tail).
const KEY_MESSAGES_EN: [string, string][] = [
  ['sk-ant- 로 시작하는 키가 아니에요', 'That is not a key starting with sk-ant-'],
  ['확인에 실패해서 저장하지 않았어요: ', 'Check failed, so it was not saved: '],
  ['확인 실패: ', 'Check failed: '],
  ['연결 확인 중…', 'Checking the connection…'],
  ['API 연결 확인 완료', 'API connection verified'],
  ['키 파일 있음', 'Key file found'],
  ['키가 아직 없어요', 'No key yet'],
  ['키를 지웠어요', 'Key removed'],
]
const keyMessage = (lang: Lang, message: string) => {
  if (lang !== 'en') return message
  const hit = KEY_MESSAGES_EN.find(([ko]) => message.startsWith(ko))
  return hit ? hit[1] + message.slice(hit[0].length) : message
}
// The band's figures in the mode's order: API ON leads with the API money left,
// OFF with the Claude plan's usage (5-hour, weekly, Fable, as the dashboard lists them).
const bandFigures = (routing: boolean): BandItem[] =>
  routing
    ? ['promo', 'credit', 'weekly', 'fivehour', 'fable', 'status']
    : ['fivehour', 'weekly', 'fable', 'status', 'credit', 'promo']
// The whole row as it reads left to right: the switch at the far left, the api-worker chip, the
// figures, the routing chip, then the key button and the dashboard button at the far right. The
// key button is drawn only while a key is needed (none saved, or the check failed); the controls
// that are shown are always reserved in the width budget, so a narrow row drops figures and chips
// from the middle and never clips them.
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
const FACE_EN: Record<Mood, string> = { none: 'Idle', calm: 'Easy', near: 'Careful', over: 'Over', party: 'Switched' }
// The three windows shown: 5-hour, weekly, and Fable's own (any kind naming fable).
type Win = { id: string; icon: string; short: string; label: string; labelEn: string; reading: { percentUsed: number; resetsAt?: string } | null }
const windowsOf = (all: Record<string, { percentUsed: number; resetsAt?: string }>): Win[] => {
  const fableKind = Object.keys(all).find(k => /fable/i.test(k))
  const others = Object.keys(all).filter(k => k !== 'five_hour' && k !== 'seven_day' && k !== fableKind && k !== 'spend_limit')
  return [
    { id: 'five_hour', icon: '⏱', short: '5h', label: '5시간', labelEn: '5 hours', reading: all.five_hour ?? null },
    { id: 'seven_day', icon: '📅', short: '주간', label: '주간 (전체)', labelEn: 'Weekly (all)', reading: all.seven_day ?? null },
    { id: fableKind ?? 'fable', icon: '🪶', short: 'Fable', label: 'Fable 주간', labelEn: 'Fable weekly', reading: fableKind ? all[fableKind]! : null },
    ...others.map(k => ({ id: k, icon: '📎', short: k, label: k, labelEn: k, reading: all[k]! })),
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

// The desktop and mobile surfaces draw with proportional fonts and button chrome, so the terminal
// estimate runs short there: an emoji counts 2.5 columns, a Hangul syllable 2, anything else wide 2.
// The result is rounded up.
const wideWidth = (s: string) => {
  let n = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0xfe0f || cp === 0x200d) continue
    if (cp >= 0x1f000 || (cp >= 0x2300 && cp <= 0x23ff) || (cp >= 0x2600 && cp <= 0x27bf) || (cp >= 0x2b00 && cp <= 0x2bff)) n += 2.5
    else if (cp > 0x2e7f || (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f)) n += 2
    else n += 1
  }
  return Math.ceil(n)
}
// Fixed chrome per band item on the desktop: padding of a plain chip, a button with its hotkey badge.
const BAND_PAD_CHIP = 3
const BAND_PAD_BUTTON = 5
// The share of the row kept free on the desktop, as a safety margin.
const BAND_MARGIN = 0.1

const resetMs = (resetsAt: string | undefined): number => {
  if (!resetsAt) return Number.NaN
  if (/^\d+$/.test(resetsAt)) {
    const n = Number(resetsAt)
    return n < 1e12 ? n * 1000 : n
  }
  return Date.parse(resetsAt)
}

const countdown = (resetsAt: string | undefined, now: number, lang: Lang = 'ko'): string => {
  const ms = resetMs(resetsAt) - now
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const min = Math.ceil(ms / 60_000)
  if (min < 60) return tr(lang, `${min}분 후`, `in ${min}m`)
  const hours = Math.round(min / 60)
  if (hours < 48) return tr(lang, `${hours}시간 후`, `in ${hours}h`)
  return tr(lang, `${Math.round(hours / 24)}일 후`, `in ${Math.round(hours / 24)}d`)
}

const kst = (ms: number) => new Date(ms + 9 * 3_600_000)

const resetClock = (resetsAt: string | undefined): string => {
  const ms = resetMs(resetsAt)
  if (!Number.isFinite(ms)) return ''
  const iso = kst(ms).toISOString()
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)} ${iso.slice(11, 16)}`
}

const dayLabel = (day: string, lang: Lang = 'ko') => {
  const wd = new Date(`${day}T00:00:00Z`).getUTCDay()
  return `${day.slice(5, 7)}/${day.slice(8, 10)} ${lang === 'en' ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][wd] : '일월화수목금토'[wd]}`
}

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

// The same pill drawn as two segments (a, b) that together fill the whole track when either is > 0.
// A non-zero share always keeps at least one cell, so a 1% slice is still seen.
function gauge2(Box: Elements['Box'], a: number, b: number, width: number, colorA: string, colorB: string) {
  const total = a + b
  let cellsA = total > 0 ? Math.round((a / total) * width) : 0
  if (a > 0 && b > 0) cellsA = Math.min(width - 1, Math.max(1, cellsA))
  const cellsB = total > 0 ? width - cellsA : 0
  return (
    <Box flexDirection="row" flexShrink={0} width={width} height={1} backgroundColor={TRACK}>
      {cellsA > 0 ? <Box width={cellsA} height={1} backgroundColor={colorA} /> : null}
      {cellsB > 0 ? <Box width={cellsB} height={1} backgroundColor={colorB} /> : null}
    </Box>
  )
}

// The spend totals every view reads. The shared ledger file is the one source of truth (it is shared by
// all sessions and copies on this computer); the atoms are per-session copies that only session.start
// fills, so a status run in a session whose atoms were never loaded used to print $0.00. Read the
// ledger; a command handler also refreshes the atoms (`sync`), a render hook must not write state, so it only reads.
async function spendOf($: EngineInterface, sync: boolean) {
  const led = sync ? await ledgerAll($) : ledgerPeek()
  const n = (key: string) => {
    const v = Number(led[key] ?? 0)
    return Number.isFinite(v) ? v : 0
  }
  const batch = n('batchSpent')
  const ask = n('askSpent')
  const batches = n('batchCount')
  const calls = n('askCount')
  if (!sync) return { batch, ask, batches, calls }
  if ((await read($, batchSpent)) !== batch) await update($, batchSpent, () => batch)
  if ((await read($, askSpent)) !== ask) await update($, askSpent, () => ask)
  if ((await read($, batchCount)) !== batches) await update($, batchCount, () => batches)
  if ((await read($, askCount)) !== calls) await update($, askCount, () => calls)
  return { batch, ask, batches, calls }
}

// Re-reads the ledger file and brings the money atoms up to it (another session or copy may have written
// it). Only for event paths and command handlers: a render must not call this (it writes atoms).
async function refreshLedger($: EngineInterface) {
  try {
    await spendOf($, true)
    const led = await ledgerAll($)
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    if (led.daily && typeof led.daily === 'object' && !same(await read($, daily), led.daily)) {
      await update($, daily, () => led.daily as Record<string, number>)
    }
    const p = led.promoBase as PromoBase | undefined
    if (p && Number.isFinite(p.amount) && !same(await read($, promoBase), p)) await update($, promoBase, () => p)
    const b = led.balance as Balance | undefined
    if (b && Number.isFinite(b.amount) && !same(await read($, balance), b)) await update($, balance, () => b)
  } catch {}
}

async function countAsk($: EngineInterface) {
  const count = await ledgerUpdate($, 'askCount', (v) => (Number.isFinite(Number(v)) ? Number(v ?? 0) : 0) + 1)
  await update($, askCount, () => count)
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
  uiLanguage: 'auto' | 'ko' | 'en'
}
type Level3 = 1 | 2 | 3
type Delegate = 'ask' | 'auto' | 'off'
type Limit = { kind: string; percentUsed: number; resetsAt?: string }

// The folder that holds the key file and the shared ledger: ~/.claude/api-router (Windows: %USERPROFILE%).
async function dataDir($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  return `${home ?? ''}/.claude/api-router`
}

async function keyPath($: EngineInterface, cfg: Cfg) {
  if (cfg.keyFile) return cfg.keyFile
  return `${await dataDir($)}/key`
}

// ── Shared ledger ──────────────────────────────────────────────────────────────────────────────
// The money figures live in one file per computer, ~/.claude/api-router/ledger.json, so the installed
// plugin, a dev copy and every session show the same amounts ($.store is keyed per plugin install).
// Every write re-reads the file just before it changes it and replaces it atomically (tmp + rename).
// Preferences (language, level, delegate…) stay in $.store.
const LEDGER_KEYS = [
  'batchSpent',
  'askSpent',
  'batchCount',
  'askCount',
  'daily',
  'balance',
  'promoBase',
  'lastSync',
  'promoBudgetOverride',
  'promoExpiresOverride',
  'batchModels',
  'countedBatches',
] as const
type Ledger = Record<string, unknown>
// `store`: $.fs cannot reach the folder at all (read and exists both refused), so this plugin's $.store
// stands in for the file, read and written, rather than losing the amounts.
type LedgerRead = { data: Ledger; exists: boolean; writable: boolean; store?: boolean }

const ledgerPath = async ($: EngineInterface) => `${await dataDir($)}/ledger.json`

// One chain per process: updates from this process run one after another. Other processes are covered
// by the re-read before each write.
let ledgerChain: Promise<unknown> = Promise.resolve()
// The last ledger this process read or wrote. Renders read only this (a render does no I/O); every write
// re-reads the file instead of trusting it.
let ledgerSnap: Ledger = {}
const ledgerPeek = (): Ledger => ledgerSnap

// What this plugin's $.store holds for the ledger keys: the one-time seed of a missing ledger file.
async function ledgerSeedFromStore($: EngineInterface): Promise<Ledger> {
  const seed: Ledger = {}
  for (const key of LEDGER_KEYS) {
    try {
      const v = await $.store.get(key)
      if (v !== undefined && v !== null) seed[key] = v
    } catch {}
  }
  return seed
}

async function ledgerWriteFile($: EngineInterface, path: string, data: Ledger) {
  const text = `${JSON.stringify(data, null, 2)}\n`
  // Atomic: a tmp file renamed over ledger.json. An engine without rename (or a failed one) writes in place.
  const tmp = `${path}.tmp-${Math.random().toString(36).slice(2, 10)}`
  try {
    await $.fs.write(tmp, text)
    await $.fs.rename(tmp, path)
    return
  } catch {
    try {
      await $.fs.remove(tmp)
    } catch {}
  }
  await $.fs.write(path, text)
}

// Reads the ledger fresh from disk, never from a cache. A missing file reads as the $.store seed (the
// migration, see ledgerEnsure). An unparseable one is moved aside and reads as empty. Never throws.
async function ledgerRead($: EngineInterface): Promise<LedgerRead> {
  let path = ''
  try {
    path = await ledgerPath($)
    let raw: string | undefined
    try {
      raw = await $.fs.read(path)
    } catch {
      raw = undefined
    }
    if (raw === undefined) {
      // A read that failed on a file that is there (busy, refused) must not be taken for a missing file.
      let there = false
      try {
        there = await $.fs.exists(path)
      } catch {
        const seed = await ledgerSeedFromStore($)
        ledgerSnap = seed
        return { data: seed, exists: true, writable: false, store: true }
      }
      if (there) return { data: ledgerSnap, exists: true, writable: false }
      const seed = await ledgerSeedFromStore($)
      ledgerSnap = seed
      return { data: seed, exists: false, writable: true }
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        ledgerSnap = parsed as Ledger
        return { data: parsed as Ledger, exists: true, writable: true }
      }
    } catch {}
    // Corrupt: keep it as ledger.json.bad-<time> and start again from empty.
    const bad = `${path}.bad-${await $.clock.now()}`
    try {
      await $.fs.rename(path, bad)
    } catch {
      // No rename here: keep a copy of the text already read, then the file is overwritten from empty.
      try {
        await $.fs.write(bad, raw)
      } catch {}
    }
    try {
      await ledgerWriteFile($, path, {})
    } catch {}
    ledgerSnap = {}
    return { data: {}, exists: true, writable: true }
  } catch {
    return { data: {}, exists: false, writable: false }
  }
}

async function ledgerAll($: EngineInterface): Promise<Ledger> {
  return (await ledgerRead($)).data
}

async function ledgerGet($: EngineInterface, key: string): Promise<unknown> {
  return (await ledgerAll($))[key]
}

// Read-modify-write: the fresh file value goes to `fn`, the result is written back atomically and returned.
async function ledgerUpdate<T>($: EngineInterface, key: string, fn: (current: any) => T): Promise<T> {
  const run = async (): Promise<T> => {
    const cur = await ledgerRead($)
    const next = fn(cur.data[key])
    const data = { ...cur.data, [key]: next }
    ledgerSnap = data
    if (cur.store) {
      try {
        await $.store.set(key, next)
      } catch {}
    } else if (cur.writable) {
      try {
        await ledgerWriteFile($, await ledgerPath($), data)
      } catch {}
    }
    return next
  }
  const result = ledgerChain.then(run, run)
  ledgerChain = result.catch(() => undefined)
  return result
}

async function ledgerSet($: EngineInterface, key: string, value: unknown): Promise<void> {
  await ledgerUpdate($, key, () => value)
}

// Writes the migration seed once, when ledger.json is absent: this plugin's $.store values for the ledger keys.
async function ledgerEnsure($: EngineInterface): Promise<void> {
  const run = async () => {
    const cur = await ledgerRead($)
    if (cur.exists || !cur.writable) return
    try {
      await ledgerWriteFile($, await ledgerPath($), cur.data)
    } catch {}
  }
  const result = ledgerChain.then(run, run)
  ledgerChain = result.catch(() => undefined)
  await result
}

// Sets `key` only while it is unset. Newer engines answer `{ isSet }` to `{ ifVersion: 0 }`.
// Older ones take two arguments and answer nothing, so there the key is read first (not atomic).
async function claimOnce($: EngineInterface, key: string): Promise<boolean> {
  const had = await $.store.get(key)
  // The third argument goes through a spread so both type versions accept the call.
  const args = [key, 1, { ifVersion: 0 }] as unknown as [string, unknown]
  const r: unknown = await $.store.set(...args)
  if (r && typeof r === 'object' && 'isSet' in r) return Boolean((r as { isSet: unknown }).isSet)
  return had === undefined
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
  // Typed loosely: older engines have no `timeoutMs` in HttpInit and ignore it.
  const init: Record<string, unknown> = {
    method,
    headers: {
      'x-api-key': key,
      'anthropic-version': VERSION,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: opts.timeoutMs ?? 120_000,
  }
  const res = await $.http.fetch(url, init as Parameters<typeof $.http.fetch>[1])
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

// api_set_balance stores the promo total and expiry it read off the console in $.store (a mod cannot
// write its options). The Cfg reader prefers those over the options, so the band, dashboard and status use them.
// `peek`: a render reads the last ledger this process saw instead of the file.
async function applyOverrides($: EngineInterface, cfg: Cfg, peek = false) {
  const led = peek ? ledgerPeek() : await ledgerAll($)
  const budget = led.promoBudgetOverride
  if (typeof budget === 'number' && Number.isFinite(budget) && budget >= 0) cfg.promoBudget = budget
  const expires = led.promoExpiresOverride
  if (typeof expires === 'string' && Number.isFinite(Date.parse(expires))) cfg.promoExpires = expires
}

// An empty or unreadable promoExpires means the promo has no expiry: daysLeft is Infinity then (never -1).
const hasExpiry = (cfg: Cfg) => Number.isFinite(Date.parse(cfg.promoExpires))
const daysLeft = (cfg: Cfg, now: number) => {
  if (!hasExpiry(cfg)) return Infinity
  const ms = Date.parse(cfg.promoExpires) - now
  return ms <= 0 ? -1 : Math.ceil(ms / 86_400_000)
}
const dayText = (cfg: Cfg, d: number, lang: Lang = 'ko') =>
  !hasExpiry(cfg) ? tr(lang, '만료일 미설정', 'no expiry set') : d >= 0 ? `D-${d}` : tr(lang, '만료', 'expired')

async function addSpent($: EngineInterface, cfg: Cfg, which: 'batch' | 'ask', amount: number) {
  // Fix the promo baseline before this spend lands, so it counts against it (a hot reload skips session.start).
  await ensurePromoBase($, cfg)
  const storeKey = which === 'batch' ? 'batchSpent' : 'askSpent'
  const total = await ledgerUpdate($, storeKey, (v) => (Number.isFinite(Number(v)) ? Number(v ?? 0) : 0) + amount)
  if (which === 'batch') await update($, batchSpent, () => total)
  else await update($, askSpent, () => total)
  const day = dayKey(await $.clock.now())
  const kept = await ledgerUpdate($, 'daily', (cur) => {
    const days = (cur && typeof cur === 'object' ? cur : {}) as Record<string, number>
    const merged = { ...days, [day]: (days[day] ?? 0) + amount }
    return Object.fromEntries(Object.entries(merged).sort().slice(-30)) as Record<string, number>
  })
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
    const init: Record<string, unknown> = {
      method: 'GET',
      headers: { 'anthropic-beta': 'oauth-2025-04-20' },
      auth: auth.handle,
      timeoutMs: 15_000, // older engines ignore it
    }
    const res = await $.http.fetch(PLAN_USAGE_URL, init as Parameters<typeof $.http.fetch>[1])
    if (!res.ok) {
      await notePlanUsage($, { failAt: now, failMsg: `HTTP ${res.status}` })
      return
    }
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
    // Overall weekly ('weekly_all') and the 5-hour window ('session') fill in only where the session's own
    // rateLimits gave nothing yet; a session reading is never overwritten.
    // viaWeekly / viaFive mark a reading that came from here, so the next pull may refresh it.
    const prev = await read($, planUsage)
    const own = await read($, weekly)
    let viaWeekly = own !== null && prev.viaWeekly === true
    let viaFive = all.five_hour !== undefined && prev.viaFive === true
    for (const l of body.limits ?? []) {
      const value = l.percent_precise ?? l.percent
      if (typeof value !== 'number') continue
      const reading = { percentUsed: Math.round(value), resetsAt: l.resets_at }
      if (l.kind === 'weekly_all' && (own === null || viaWeekly)) {
        await update($, weekly, () => reading)
        all.seven_day = reading
        viaWeekly = true
      } else if (l.kind === 'session' && (all.five_hour === undefined || viaFive)) {
        all.five_hour = reading
        viaFive = true
      }
    }
    await update($, limits, () => all)
    await notePlanUsage($, { okAt: now, viaWeekly, viaFive })
  } catch (err) {
    // An undocumented endpoint: when it moves, the Fable row falls back to "–". The status command says why.
    await notePlanUsage($, { failAt: now, failMsg: err instanceof Error ? err.message : String(err) })
  }
}
async function notePlanUsage($: EngineInterface, part: Partial<PlanUsageState>) {
  try {
    await update($, planUsage, s => ({ ...s, ...part }))
  } catch {}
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
  await ledgerUpdate($, 'batchModels', (cur) => ({ ...((cur ?? {}) as Record<string, string>), [batch.id]: model }))
  return `Batch ${batch.id} submitted (${a.items.length} items, ${model}). Check it with api_batch_result.`
}

async function batchResult($: EngineInterface, cfg: Cfg, id: string) {
  const batch = JSON.parse(await call($, cfg, 'GET', `${API}/messages/batches/${encodeURIComponent(id)}`))
  if (batch.processing_status !== 'ended') {
    return `Batch ${id} is ${batch.processing_status}: ${JSON.stringify(batch.request_counts)}. Check again later.`
  }
  const raw = await call($, cfg, 'GET', batch.results_url)
  const models = ((await ledgerGet($, 'batchModels')) ?? {}) as Record<string, string>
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
  // Claim the batch first: only the call that adds it to the shared ledger's countedBatches (re-read inside
  // the update) counts it, so two sessions, two copies of the plugin or a parallel call never add the same
  // batch twice. The old per-install $.store claim still counts as a claim, for batches counted before 0.3.5.
  let fresh = false
  await ledgerUpdate($, 'countedBatches', (cur) => {
    const list = Array.isArray(cur) ? (cur as string[]) : []
    if (list.includes(id)) return list
    fresh = true
    return [...list, id].slice(-500)
  })
  const claimed = await claimOnce($, `counted:${id}`)
  if (fresh && claimed) {
    await addSpent($, cfg, 'batch', cost)
    const count = await ledgerUpdate($, 'batchCount', (v) => (Number.isFinite(Number(v)) ? Number(v ?? 0) : 0) + 1)
    await update($, batchCount, () => count)
    await ledgerUpdate($, 'batchModels', (cur) => {
      const { [id]: _done, ...rest } = (cur ?? {}) as Record<string, string>
      return rest
    })
  }
  return `${out.join('\n\n')}\n\n(estimated batch cost ${usd(cost)})`
}

// Lowercases only the words that are keywords: the subcommand, the fixed option words
// (on/off/auto, level, delegate, main, lang) and the model word of ask/batch. Free text (the question,
// batch ids, balance numbers) stays as typed.
export function normalizeCommandArg(raw: string): string {
  const arg = raw.trim()
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg)
  if (!m) return arg
  const word = m[1]!.toLowerCase()
  const rest = m[2]
  if (rest === undefined) return word
  if (word === 'ask' || word === 'batch') {
    return `${word} ${rest.replace(/^(opus|sonnet|haiku|fable)(?=\s|$)/i, x => x.toLowerCase())}`
  }
  if (word === 'level' || word === 'delegate' || word === 'main' || word === 'lang') {
    return `${word} ${rest.trim().toLowerCase().replace(/\s+/g, ' ')}`
  }
  return `${word} ${rest}`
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
  await countAsk($)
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
  'You are api-worker, a Claude Code subagent on the user\'s computer (Windows, macOS or Linux: check which before OS-specific commands). Do the task you are given with the tools ' +
  'Read, Write, Edit and Bash, then end with a short report of what you did and found. Use absolute paths. ' +
  'Answer in the language of the task. ' +
  'For large files, change them with several small Edit calls; never rewrite a whole large file with Write.'
// Added to the system prompt when a reply was cut off at max_tokens and the step is sent again.
const CUT_NOTE =
  'Your previous reply was cut off at the output limit. Make smaller changes: use Edit with short old/new strings, never rewrite a large file in one Write.'
const RETRY_MAX_TOKENS = 64000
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
    description: 'Run a shell command (bash: Git Bash on Windows; zsh or bash on macOS/Linux) and return its output.',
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
  // The API refuses a conversation that ends on an assistant message (no prefill). An assistant
  // message with a tool_use is always followed by tool_result user messages, so only trailing
  // ones without a tool_use can be here: drop them.
  while (out.length && out[out.length - 1]!.role === 'assistant' && !out[out.length - 1]!.content.some(b => b.type === 'tool_use')) out.pop()
  if (!out.length ? msgs.length > 0 : out[out.length - 1]!.role !== 'user') out.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] })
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
// How the sign-in usage endpoint last answered; only pullPlanUsage (an event path) writes it.
const planUsage = atom({ plugin: 'api-router', key: 'planUsage' } as const, { okAt: 0, failAt: 0, failMsg: '' } as PlanUsageState)
const agoText = (ms: number, lang: Lang = 'ko') => {
  const m = Math.floor(Math.max(0, ms) / 60_000)
  return m < 1
    ? tr(lang, '방금', 'just now')
    : m < 60
      ? tr(lang, `${m}분 전`, `${m}m ago`)
      : m < 1440
        ? tr(lang, `${Math.floor(m / 60)}시간 전`, `${Math.floor(m / 60)}h ago`)
        : tr(lang, `${Math.floor(m / 1440)}일 전`, `${Math.floor(m / 1440)}d ago`)
}
// The status line for the usage endpoint: fine while the last try worked, else the failure and the last success.
const planUsageLine = (s: PlanUsageState, now: number, lang: Lang = 'ko') => {
  const lastOk = s.okAt > 0 ? agoText(now - s.okAt, lang) : tr(lang, '없음', 'none')
  if (s.failAt > s.okAt) return tr(lang, `사용량 주소: 실패 ${s.failMsg} (마지막 성공: ${lastOk})`, `usage endpoint: failed ${s.failMsg} (last success: ${lastOk})`)
  return s.okAt > 0
    ? tr(lang, `사용량 주소: 정상 (${lastOk})`, `usage endpoint: OK (${lastOk})`)
    : tr(lang, '사용량 주소: 아직 호출 전', 'usage endpoint: not called yet')
}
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
const elapsedText = (ms: number, lang: Lang = 'ko') => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? `${s}${tr(lang, '초', 's')}` : tr(lang, `${Math.floor(s / 60)}분 ${s % 60}초`, `${Math.floor(s / 60)}m ${s % 60}s`)
}
// The chip's words at three lengths: full, without the description, and the bare step count.
// Running runs lead, with a turning spinner and the time so far; once none runs, finished ones
// stay as a ✅ chip until WORKER_LINGER_MS after doneAt. `now` is the clock a render read; this
// only reads it, so an old entry hides itself even if no hook ever removed it.
const workerTexts = (rec: Record<string, WorkerRun>, now: number, tick = 0, lang: Lang = 'ko') => {
  const all = Object.values(rec).filter(r => isShown(r, now))
  if (!all.length) return null
  const running = all.filter(r => r.doneAt === undefined)
  const done = running.length === 0
  const runs = done ? all : running
  const steps = runs.reduce((a, r) => a + r.steps, 0)
  const tail = `${steps}${tr(lang, '단계', ' steps')} · ~${usd(runs.reduce((a, r) => a + r.cost, 0))}`
  const count = runs.length > 1 ? tr(lang, `${runs.length}개 `, `${runs.length} `) : ''
  const working = tr(lang, `${count}작업 중`, count ? `${count}running` : 'working')
  const frame = SPIN[Math.abs(tick) % SPIN.length]!
  const only = runs.length === 1 ? runs[0]! : undefined
  const action = only?.lastAction ? clip(only.lastAction, 28) : ''
  const detail = action || (only ? clip(only.description, 20) : '')
  if (done) {
    const head = `✅ api-worker ${tr(lang, '끝', 'done')}`
    const mid = `${head} · ${tail}`
    const long = detail ? `${head} · ${clip(only!.description, 20)} · ${tail}` : mid
    return { long, mid, short: head, status: mid, steps, tail, done }
  }
  const since = Math.min(...runs.map(r => r.startedAt))
  const head = `${frame} api-worker ${working}`
  const mid = `${head} · ${elapsedText(now - since, lang)} · ${tail}`
  const long = detail ? `${head} · ${elapsedText(now - since, lang)} · ${detail} · ${tail}` : mid
  // The status line is written on events only, so it carries no spinner and no clock.
  const status = `🛠 api-worker ${working}${action ? ` · ${action}` : ''} · ${tail}`
  return { long, mid, short: `${frame} api-worker ${steps}${tr(lang, '단계', ' steps')}`, status, steps, tail, done }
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
  $.ui.status(workerTexts(nextRec, now, 0, await read($, langAtom))?.status)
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
  $.ui.toast(tr(await read($, langAtom), `api-worker 끝: ${run.steps}단계 · ~${usd(run.cost)}`, `api-worker done: ${run.steps} steps · ~${usd(run.cost)}`))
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

/** Tool calls this mod streamed from an API reply (api-worker, or main on the API), by tool_use id.
 *  Auto mode's server classifier never saw that request, so it has no verdict on them: tool.judge
 *  puts each one to the person instead of letting it fail. Kept to the latest 500. */
const apiToolIds = new Set<string>()
function rememberApiTool(id: string) {
  apiToolIds.add(id)
  if (apiToolIds.size > 500) apiToolIds.delete(apiToolIds.values().next().value!)
}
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
  `Edit and Bash on the user's computer; the working directory is ${cwd}. Other tools named in earlier turns are ` +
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
const isKorean = (v: unknown) => {
  const s = String(v ?? '').trim().toLowerCase()
  return s === 'ko' || /^ko[-_.@]/.test(s) || s.includes('korean') || s.includes('한국')
}
/** What auto detection gathered. Every field may be missing; `env` is LC_ALL, LC_MESSAGES, LANG in that order. */
type LangInputs = {
  setting?: unknown
  intlLocale?: string
  navLang?: string
  env?: readonly (string | undefined)[]
  osLang?: string
  timeZone?: string
}
type LangSource = 'setting' | 'intl' | 'env' | 'os' | 'timezone' | 'default'
const present = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
/** The decision, in order: (1) Claude Code's `language` setting; (2) the JS locale, but only when it says Korean
 *  (a machine with no locale vars reports en-US whatever the person speaks, so English there is no evidence);
 *  (3) LC_ALL, LC_MESSAGES, LANG, the first one set; (4) the OS language (macOS AppleLanguages, Windows culture);
 *  (5) the Asia/Seoul time zone means Korean; (6) English. */
const langSource = (i: LangInputs): { lang: Lang; source: LangSource } => {
  if (present(i.setting)) return { lang: isKorean(i.setting) ? 'ko' : 'en', source: 'setting' }
  if (isKorean(i.intlLocale) || isKorean(i.navLang)) return { lang: 'ko', source: 'intl' }
  const env = (i.env ?? []).find(present)
  if (env !== undefined) return { lang: isKorean(env) ? 'ko' : 'en', source: 'env' }
  if (present(i.osLang)) return { lang: isKorean(i.osLang) ? 'ko' : 'en', source: 'os' }
  if (i.timeZone === 'Asia/Seoul') return { lang: 'ko', source: 'timezone' }
  return { lang: 'en', source: 'default' }
}
export const bandWidthOf = wideWidth
export const pickLang = (i: LangInputs): Lang => langSource(i).lang
/** The first language in `defaults read -g AppleLanguages` output: `(\n    "ko-KR",\n    "en-KR"\n)`. */
export const parseAppleLanguages = (out: string): string => {
  const quoted = /"([^"]+)"/.exec(out)
  if (quoted) return quoted[1]!
  return /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*,?\s*$/m.exec(out)?.[1] ?? ''
}
/** Asks the OS for its language, once: `defaults` on macOS, PowerShell on Windows. Needs `$.process` (CLI only). */
async function probeOsLang($: EngineInterface): Promise<string> {
  const platform = String((globalThis as { process?: { platform?: string } }).process?.platform ?? '')
  const tries: { argv: string[]; parse: (out: string) => string }[] = []
  if (platform !== 'win32') tries.push({ argv: ['defaults', 'read', '-g', 'AppleLanguages'], parse: parseAppleLanguages })
  if (platform === 'win32' || platform === '') tries.push({ argv: ['powershell', '-NoProfile', '-Command', '(Get-Culture).Name'], parse: out => out.trim().split(/\s+/)[0] ?? '' })
  for (const t of tries) {
    try {
      const r = await $.process.run(t.argv, { timeoutMs: 2500 })
      const lang = r.exitCode === 0 ? t.parse(r.stdout) : ''
      if (lang) return lang
    } catch {}
  }
  return ''
}
/** Where the language comes from: `/api-router lang` (stored), else the uiLanguage option, else detection (see langSource).
 *  The OS command runs only at session.start (`probe`), only when nothing cheaper decided, and its answer is kept in the store. */
async function resolveLang($: EngineInterface, cfg: Cfg, probe = false): Promise<Lang> {
  const chosen = (await read($, langChoiceAtom)) !== 'auto' ? await read($, langChoiceAtom) : cfg.uiLanguage
  if (chosen === 'ko' || chosen === 'en') return chosen
  const inputs: LangInputs = {}
  try {
    inputs.setting = await $.settings.read({ key: 'language' })
  } catch {}
  try {
    inputs.intlLocale = Intl.DateTimeFormat().resolvedOptions().locale
  } catch {}
  try {
    inputs.navLang = (globalThis as { navigator?: { language?: string } }).navigator?.language
  } catch {}
  inputs.env = [await $.env.get('LC_ALL'), await $.env.get('LC_MESSAGES'), await $.env.get('LANG')]
  try {
    inputs.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {}
  if (langSource(inputs).source === 'timezone' || langSource(inputs).source === 'default') {
    const cached = await $.store.get('osLang')
    if (present(cached)) inputs.osLang = cached
    else if (probe) {
      const os = await probeOsLang($)
      if (os) {
        inputs.osLang = os
        await $.store.set('osLang', os)
      }
    }
  }
  return pickLang(inputs)
}
async function setLang($: EngineInterface, cfg: Cfg, choice: 'auto' | 'ko' | 'en') {
  await $.store.set('lang', choice)
  await update($, langChoiceAtom, () => choice)
  const lang = await resolveLang($, cfg)
  await update($, langAtom, () => lang)
  return lang
}
const DELEGATE_LABEL: Record<Delegate, string> = { ask: '묻고 넘기기', auto: '바로 넘기기', off: '안 넘기기' }
const DELEGATE_LABEL_EN: Record<Delegate, string> = { ask: 'Ask first', auto: 'Hand off now', off: 'Never hand off' }
const delegateRule = (d: Delegate) =>
  d === 'off'
    ? 'Do tool work (files, commands) here; do not hand it to api-worker unless the person asks for it. '
    : d === 'auto'
      ? 'Hand as much tool work (files, commands) as you can to the api-router:api-worker subagent, which runs on the API key; the person has said yes to this in advance, so do not ask. Say in one line what you handed over. '
      : 'Hand as much tool work (files, commands) as you can to the api-router:api-worker subagent, which runs on the API key, but ask the person first, once per task, in one short line, in the language the person is using, asking whether to hand this task to api-worker (billed to the API key); on a no, do it here. '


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
const STEP_LABEL_EN: Record<Level3, string> = { 1: 'Light', 2: 'Normal', 3: 'Max' }
const STEP_HINT_EN: Record<Level3, string> = {
  1: 'only big text work, as a batch',
  2: 'text work as a batch; multi-step file and command work to api-worker',
  3: 'operator mode: the main session only decides and checks; all coding and agent calls go to api-worker',
}
const STEP_HINT: Record<Level3, string> = {
  1: '큰 글 작업만 배치로',
  2: '글 작업은 배치, 여러 단계 파일·명령 작업은 api-worker',
  3: '오퍼레이터 방식: 메인은 판단·확인만, 코드 작성과 에이전트 호출까지 전부 api-worker로',
}
// The prompt /api-router sync hands to the model.
export const syncPrompt = (lang: Lang) =>
  tr(
    lang,
    'API 잔액 맞추기: 브라우저로 Claude 콘솔 결제 페이지(https://platform.claude.com/settings/billing)를 열고, 구매 크레딧 잔액과 프로모 크레딧(남은 금액·총액·만료일) 숫자만 읽은 뒤 api_set_balance를 한 번 호출해 주세요. 로그인이 필요하면 제가 직접 로그인하도록 안내해 주세요(계정 정보는 입력하지 말아 주세요).',
    'Sync API balances: open the Claude Console billing page (https://platform.claude.com/settings/billing) in a browser, read only the purchased credit balance and the promotional credit remaining/total/expiry, then call api_set_balance once. Ask me to sign in if needed (never type credentials).',
  )
const usageText = (lang: Lang) =>
  [
    tr(lang, '/api-router 명령', '/api-router commands'),
    tr(lang, '  /api-router — 대시보드 열기', '  /api-router — open the dashboard'),
    tr(lang, '  status — 사용량·잔액 요약', '  status — usage and balance summary'),
    tr(lang, '  on | off | auto — API 보내기 켜기·끄기·자동', '  on | off | auto — API sending on, off or automatic'),
    tr(lang, '  key — API 키 입력 칸 열기', '  key — open the API key input'),
    tr(lang, '  ask [opus|sonnet|haiku|fable] <질문> — 모델 없이 바로 API 호출', '  ask [opus|sonnet|haiku|fable] <question> — call the API directly, no model turn'),
    tr(lang, '  batch [모델] <질문> — 배치 1건 보내기', '  batch [model] <question> — send one batch'),
    tr(lang, '  result <배치 번호> — 배치 결과 받기', '  result <batch id> — fetch a batch result'),
    tr(lang, '  balance <구매 크레딧> [프로모 크레딧] — 콘솔 잔액 맞추기', '  balance <purchased credit> [promo credit] — match the console balance'),
    tr(lang, '  sync — Claude가 콘솔 결제 페이지에서 숫자만 읽어 잔액 맞추기', '  sync — Claude reads only the numbers off the console billing page and sets the balances'),
    tr(lang, '  level 1|2|3 — API ON일 때 보낼 양', '  level 1|2|3 — how much to send while API is ON'),
    tr(lang, '  delegate ask|auto|off — 파일·명령 작업을 api-worker에 넘기는 방식', '  delegate ask|auto|off — how file and command work goes to api-worker'),
    tr(lang, '  main on|off|auto — 이 세션의 메인 대화 경로', "  main on|off|auto — this session's main chat route"),
    tr(lang, '  lang auto|ko|en — 표시 언어', '  lang auto|ko|en — display language'),
  ].join('\n')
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
  // A session reading now stands for that window: the usage endpoint no longer fills it in.
  const own = { ...(list.some(l => l.kind === 'seven_day') ? { viaWeekly: false } : {}), ...(list.some(l => l.kind === 'five_hour') ? { viaFive: false } : {}) }
  if (Object.keys(own).length > 0) await notePlanUsage($, own)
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
    $.ui.toast(tr(await read($, langAtom), `주간 사용량 ${w.percentUsed}% - API 라우팅 켜짐`, `Weekly usage ${w.percentUsed}% - API routing is on`))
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
  $.ui.toast(tr(await read($, langAtom), 'API 키를 저장하고 확인했어요', 'API key saved and verified'))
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
  // Not loaded yet (before session.start): the ledger last read, else the option. No I/O (renders call this).
  const led = ledgerPeek()
  const stored = led.promoBase as PromoBase | undefined
  const fresh = defaultPromo(cfg, Number(led.batchSpent ?? 0), Number(led.askSpent ?? 0))
  return stands(stored, fresh) ? stored : fresh
}
// A hot reload skips session.start: fix the first promo baseline from a hook that may write,
// so later batches come off it instead of each read starting from the current ledger.
async function ensurePromoBase($: EngineInterface, cfg: Cfg) {
  await applyOverrides($, cfg)
  const first = defaultPromo(cfg, Number((await ledgerGet($, 'batchSpent')) ?? 0), Number((await ledgerGet($, 'askSpent')) ?? 0))
  if (!stands((await ledgerGet($, 'promoBase')) as PromoBase | undefined, first)) {
    await ledgerSet($, 'promoBase', first)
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
  await ledgerSet($, 'promoBase', next)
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
    const stored = ledgerPeek().balance as Balance | undefined
    const fresh = defaultBalance(cfg)
    b = stands(stored, fresh) ? stored : fresh
  }
  const spentNow = purchasedSpent(await promoBaseOf($, cfg), await read($, batchSpent), await read($, askSpent), cfg.promoBudget > 0)
  return { left: Math.min(b.amount, Math.max(0, b.amount - (spentNow - b.spentAt))), at: b.at }
}

// Estimate accuracy: just before new console figures replace the baselines, keep what the mod itself
// estimated, so the next status can say how far the estimate was off since the previous sync.
type SyncRecord = {
  at: number
  estCredit: number
  estPromo: number
  realCredit: number
  realPromo: number
  ledger: number // batch + immediate-call spend recorded by the mod at this sync
  prevAt: number | null
  prevReal: number | null // previous sync's real credit + promo
  spentSinceLast: number | null // ledger delta since the previous sync (the mod's estimate)
  actualSinceLast: number | null // real drop in credit + promo since the previous sync
}
async function recordSync($: EngineInterface, cfg: Cfg, realCredit: number, realPromo?: number): Promise<SyncRecord> {
  const now = await $.clock.now()
  const estCredit = (await creditLeft($, cfg)).left
  const estPromo = await promoLeft($, cfg, now)
  const ledger = (await read($, batchSpent)) + (await read($, askSpent))
  const prev = (await ledgerGet($, 'lastSync')) as SyncRecord | undefined
  const real2 = realPromo ?? estPromo // a promo not read this time is taken as the estimate
  const rec: SyncRecord = {
    at: now,
    estCredit,
    estPromo,
    realCredit,
    realPromo: real2,
    ledger,
    prevAt: prev ? prev.at : null,
    prevReal: prev ? prev.realCredit + prev.realPromo : null,
    spentSinceLast: prev && Number.isFinite(prev.ledger) ? Math.max(0, ledger - prev.ledger) : null,
    actualSinceLast: prev ? prev.realCredit + prev.realPromo - (realCredit + real2) : null,
  }
  await ledgerSet($, 'lastSync', rec)
  return rec
}
function syncLine(lang: Lang, r: SyncRecord | undefined): string | null {
  if (!r || r.prevAt === null || r.spentSinceLast === null || r.actualSinceLast === null || r.actualSinceLast < 0.005) return null
  const actual = r.actualSinceLast
  const est = r.spentSinceLast
  const pct = Math.round((Math.abs(actual - est) / actual) * 100)
  const verdict = pct < 3
    ? tr(lang, '거의 같음', 'about the same')
    : est < actual
      ? tr(lang, `추정이 ${pct}% 적음`, `estimate ${pct}% low`)
      : tr(lang, `추정이 ${pct}% 많음`, `estimate ${pct}% high`)
  return tr(
    lang,
    `지난 동기화 이후: 실제 ~${usd(actual)} · 추정 ~${usd(est)} (${verdict})`,
    `Since last sync: actual ~${usd(actual)} · estimated ~${usd(est)} (${verdict})`,
  )
}

async function setBalance($: EngineInterface, cfg: Cfg, raw: string) {
  const amount = Number(raw.replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount < 0) {
    $.ui.toast(tr(await read($, langAtom), '잔액을 숫자로 입력하세요. 예: 50.00', 'Enter the balance as a number, e.g. 50.00'))
    return false
  }
  const spentAt = purchasedSpent(await promoBaseOf($, cfg), await read($, batchSpent), await read($, askSpent), cfg.promoBudget > 0)
  const b: Balance = { amount, at: await $.clock.now(), spentAt }
  await ledgerSet($, 'balance', b)
  await update($, balance, () => b)
  await update($, balanceEdit, () => false)
  return true
}

async function setPromo($: EngineInterface, cfg: Cfg, raw: string) {
  const amount = Number(raw.replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount < 0) {
    $.ui.toast(tr(await read($, langAtom), '프로모 크레딧을 숫자로 입력하세요. 예: 80.00', 'Enter the promo credit as a number, e.g. 80.00'))
    return false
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
    await ledgerSet($, 'balance', moved)
    await update($, balance, () => moved)
  }
  await ledgerSet($, 'promoBase', next)
  await update($, promoBase, () => next)
  return true
}

// api_set_balance: the console figures the model read off the billing page, validated, then set the way
// the dashboard's b and /api-router balance set them (purchased and promo baselines as of now).
type BalanceInput = { credit?: unknown; promo?: unknown; promoTotal?: unknown; promoExpires?: unknown }
const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
async function setBalances($: EngineInterface, cfg: Cfg, e: BalanceInput): Promise<string> {
  const bad: string[] = []
  if (!isMoney(e.credit)) bad.push('credit must be a finite number >= 0 (USD)')
  if (e.promo !== undefined && !isMoney(e.promo)) bad.push('promo must be a finite number >= 0 (USD)')
  if (e.promoTotal !== undefined && !isMoney(e.promoTotal)) bad.push('promoTotal must be a finite number >= 0 (USD)')
  if (e.promoExpires !== undefined && (typeof e.promoExpires !== 'string' || !Number.isFinite(Date.parse(e.promoExpires)))) {
    bad.push('promoExpires must be a parseable ISO date or date-time, e.g. 2026-12-11T00:00:00+09:00')
  }
  if (isMoney(e.promo) && isMoney(e.promoTotal) && e.promo > e.promoTotal) bad.push('promo cannot be larger than promoTotal')
  if (bad.length) throw new Error(`Nothing was set. ${bad.join('; ')}.`)
  await applyOverrides($, cfg)
  const credit = e.credit as number
  const promo = e.promo as number | undefined
  // Before the new figures land: what the mod itself estimated, against what the console says.
  const drift = await recordSync($, cfg, credit, promo)
  let total = e.promoTotal as number | undefined
  // A promo larger than the known total means the total is at least that much.
  if (total === undefined && promo !== undefined && promo > cfg.promoBudget) total = promo
  if (total !== undefined) {
    await ledgerSet($, 'promoBudgetOverride', total)
    cfg.promoBudget = total
  }
  if (typeof e.promoExpires === 'string') {
    await ledgerSet($, 'promoExpiresOverride', e.promoExpires)
    cfg.promoExpires = e.promoExpires
  }
  await ensurePromoBase($, cfg)
  await setBalance($, cfg, String(credit))
  if (promo !== undefined) await setPromo($, cfg, String(promo))
  await markPromoExpiry($, cfg)
  const now = await $.clock.now()
  const line = syncLine(await read($, langAtom), drift)
  return [
    `Set as of now: purchased credit ${usd(credit)}`,
    promo !== undefined ? `promo credit left ${usd(promo)}` : null,
    total !== undefined ? `promo total ${usd(total)}` : null,
    typeof e.promoExpires === 'string' ? `promo expires ${e.promoExpires} (${dayText(cfg, daysLeft(cfg, now), 'en')})` : null,
  ]
    .filter(Boolean)
    .join(', ') + '.' + (line ? `\n${line}` : '')
}

async function toggleBalanceEdit($: EngineInterface) {
  await update($, balanceEdit, v => !v)
}

async function toggleDashSection($: EngineInterface, id: DashSection) {
  await update($, dashOpen, cur => ({ ...cur, [id]: !cur[id] }))
}

async function toggleBandItem($: EngineInterface, id: BandItem) {
  if (id === 'dash') return
  const cur = await read($, bandHidden)
  const next = { ...cur, [id]: !cur[id] }
  await $.store.set('bandHidden', next)
  await update($, bandHidden, () => next)
}

async function openDash($: EngineInterface) {
  await refreshLedger($)
  await $.ui.open({ id: DASH, title: tr(await read($, langAtom), 'API 라우터', 'API Router'), focus: true, closeOnEscape: true })
}

async function openKeyPane($: EngineInterface) {
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  await $.ui.open({ id: KEYPANE, title: tr(await read($, langAtom), 'API 키 입력', 'Enter API key'), focus: true, closeOnEscape: true })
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

// Save from the key pane (Enter or the Save Button): once the key is on file the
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
  // `$.fs.remove` exists only in newer engines; older ones blank the file instead (the key reader treats a blank file as no key).
  // Called in place (never bound), so an engine without it throws and the catch falls back.
  let removed = false
  try {
    await ($.fs as unknown as { remove: (p: string) => Promise<void> }).remove(path)
    removed = true
  } catch {}
  if (!removed) await $.fs.write(path, '')
  await dropDraft($)
  await update($, keyView, () => 'auto' as KeyView)
  const lang = await read($, langAtom)
  await update($, keyStatus, () => ({
    state: 'none',
    hint: '',
    message: removed
      ? '키를 지웠어요'
      : tr(lang, `키를 비웠어요. 파일(${path})은 남아 있으니 원하면 직접 삭제하세요`, `Key cleared. The file (${path}) is still there; delete it yourself if you like`),
  }))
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
  const lang = await read($, langAtom)
  $.ui.toast(next === 'on' ? tr(lang, 'API 라우팅 켜짐', 'API routing ON') : tr(lang, 'API 라우팅 꺼짐', 'API routing OFF'))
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
    uiLanguage: (['auto', 'ko', 'en'] as const).find(x => x === options.uiLanguage) ?? 'auto',
  }

  on('session.start', async ($, e, next) => {
    // Migration: a missing ledger.json is seeded once from this plugin's $.store; then the file rules.
    await ledgerEnsure($)
    await applyOverrides($, cfg)
    const { promoBudget } = cfg
    // A reload drops the timers and module variables but not this atom: clear what it left behind.
    await setWorkers($, cur => cur, true)
    tickOn = false
    const b = Number((await ledgerGet($, 'batchSpent')) ?? 0)
    const a = Number((await ledgerGet($, 'askSpent')) ?? 0)
    await update($, batchSpent, () => b)
    await update($, askSpent, () => a)
    const days = ((await ledgerGet($, 'daily')) ?? {}) as Record<string, number>
    await update($, daily, () => days)
    const count = Number((await ledgerGet($, 'batchCount')) ?? 0)
    await update($, batchCount, () => count)
    const calls = Number((await ledgerGet($, 'askCount')) ?? 0)
    await update($, askCount, () => calls)
    const over = Number((await $.store.get('thresholdOverride')) ?? Number.NaN)
    if (over >= 50 && over <= 95) await update($, thresholdOverride, () => over)
    const storedPromo = (await ledgerGet($, 'promoBase')) as PromoBase | undefined
    const freshPromo = defaultPromo(cfg, b, a)
    const promo = stands(storedPromo, freshPromo) ? storedPromo : freshPromo
    // Keep the baseline, so spending before a restart still counts against it.
    if (promo !== storedPromo) await ledgerSet($, 'promoBase', promo)
    await update($, promoBase, () => promo)
    const marked = await markPromoExpiry($, cfg, promo)
    const storedBalance = (await ledgerGet($, 'balance')) as Balance | undefined
    const freshBalance = defaultBalance(cfg, purchasedSpent(marked, b, a, promoBudget > 0))
    const seed = stands(storedBalance, freshBalance) ? storedBalance : freshBalance
    if (seed !== storedBalance) await ledgerSet($, 'balance', seed)
    await update($, balance, () => seed)
    const stored = ((await $.store.get('bandHidden')) ?? {}) as Partial<Record<BandItem, boolean>>
    // Migrate: the dashboard button is always on, so an old list that switched it off (or kept it) loses that entry.
    const { dash: _dash, ...hidden } = stored
    if ('dash' in stored) await $.store.set('bandHidden', hidden)
    await update($, bandHidden, () => hidden)
    const lv = Number(await $.store.get('routeLevel'))
    if (lv === 1 || lv === 2 || lv === 3) await update($, levelAtom, () => lv)
    const dg = (await $.store.get('delegate')) as Delegate | undefined
    if (dg === 'ask' || dg === 'auto' || dg === 'off') await update($, delegateAtom, () => dg)
    const lc = await $.store.get('lang')
    if (lc === 'auto' || lc === 'ko' || lc === 'en') await update($, langChoiceAtom, () => lc)
    const lang0 = await resolveLang($, cfg, true)
    await update($, langAtom, () => lang0)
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
      description: 'API router: dashboard, or ask|batch [opus|sonnet|haiku|fable] <prompt>, result <batch id>, main on|off|auto, level 1|2|3, delegate ask|auto|off, lang auto|ko|en, key, status, on, off, auto, balance <purchased> [promo], sync',
      argumentHint: '[ask|batch [model] <prompt> | result <id> | level 1|2|3 | delegate ask|auto|off | lang auto|ko|en | status | on | off | auto | key | balance <purchased> [promo] | sync]',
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

    await $.tool.register({
      name: 'api_set_balance',
      description:
        'Use this when the user asks to sync API balances from the Claude Console. Open https://platform.claude.com/settings/billing in whatever browser tool this session has (the desktop app\'s built-in browser, Claude in Chrome, or another browser tool). If a sign-in page appears, ask the user to sign in themselves and never type credentials. Read ONLY these numbers: the purchased credit balance; the promotional credit remaining, its total, and its expiry date. Never read out, store or repeat the billing address, payment method, names or any other page content. Then call this tool once with those numbers.',
      inputSchema: {
        type: 'object',
        properties: {
          credit: { type: 'number', minimum: 0, description: 'Purchased credit balance in USD' },
          promo: { type: 'number', minimum: 0, description: 'Total promotional credit remaining in USD' },
          promoTotal: { type: 'number', minimum: 0, description: 'Total promotional credit granted, in USD' },
          promoExpires: { type: 'string', description: 'Promo expiry as an ISO date or date-time, e.g. 2026-12-11T00:00:00+09:00' },
        },
        required: ['credit'],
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
      await countAsk($)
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
    await refreshLedger($)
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
    const uiLang = await read($, langAtom)
    if (main && e.index === 0) await countAsk($)
    if (main && e.index === 0) $.ui.toast(tr(await read($, langAtom), '메인 대화를 API 키로 보내는 중 (구독 대신)', 'Sending the main chat through the API key (not the subscription)'))
    const done = (answer: string, stopReason: TurnStepResult['stopReason'], toolUses: { name: string; input: unknown }[] = [], usage: TurnUsage | null = null) =>
      ({ turnId: e.turnId, index: e.index, answer, toolUses, stopReason, usage })
    const fail = function* (why: string) {
      const text = `${worker ? 'api-worker' : 'api-router'}: ${tr(uiLang, `API 호출 실패 (${why}). 구독으로 대신 보내지 않았어요.`, `API call failed (${why}). Not sent through the subscription instead.`)}`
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
    const send = (withThink: boolean, retry = false) =>
      call($, cfg, 'POST', `${API}/messages`, {
        model,
        max_tokens: retry ? RETRY_MAX_TOKENS : withThink ? 32000 : 16000,
        ...(withThink ? { thinking: { type: 'adaptive' } } : {}),
        system: [
          { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
          ...(retry ? [{ type: 'text', text: CUT_NOTE }] : []),
        ],
        tools: toolsFor(messages, !worker),
        // Without thinking, kept thinking blocks are dropped again.
        messages: withThink ? messages : messages.map(x => ({ ...x, content: x.content.filter(b => b.type !== 'thinking' && b.type !== 'redacted_thinking') })),
      }, { timeoutMs: 600_000 })
    let usedThink = think
    let stepCost = 0
    let retried = false
    try {
      try {
        m = JSON.parse(await send(think))
      } catch (err) {
        // A model or history that refuses thinking gets one try without it.
        if (!think || !/API 400/.test(String((err as Error).message))) throw err
        usedThink = false
        m = JSON.parse(await send(false))
      }
      stepCost = costOf(model, m.usage, 1)
      // A reply cut at the output limit (say, a huge Write) is sent once more with more room and a hint.
      if (m.stop_reason === 'max_tokens') {
        retried = true
        const again: typeof m = JSON.parse(await send(usedThink, true))
        stepCost += costOf(model, again.usage, 1)
        m = again
      }
    } catch (err) {
      if (stepCost) await addSpent($, cfg, 'ask', stepCost)
      return yield* fail(err instanceof Error ? err.message : String(err))
    }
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
        rememberApiTool(String(b.id))
        yield { kind: 'tool' as const, index, id: String(b.id), name: String(b.name) }
        yield { kind: 'input' as const, index: index++, json: JSON.stringify(b.input ?? {}) }
      }
    }
    const reasons = ['end_turn', 'tool_use', 'max_tokens', 'stop_sequence', 'refusal', 'model_context_window_exceeded'] as const
    const stopReason = (reasons as readonly string[]).includes(m.stop_reason) ? (m.stop_reason as (typeof reasons)[number]) : 'end_turn'
    if (!answer && !toolUses.length && stopReason !== 'end_turn') {
      answer =
        retried && stopReason === 'max_tokens'
          ? tr(
              uiLang,
              'api-router: 답이 출력 한도(max_tokens)에서 두 번 잘려 쓸 수 있는 내용이 없어요. 한 번에 큰 파일을 쓰지 말고 작은 Edit 여러 번으로 나눠서 다시 시켜 주세요.',
              'api-router: the reply was cut off twice at the output limit (max_tokens), so nothing usable came back. Ask again in small Edit steps instead of writing a large file at once.',
            )
          : tr(uiLang, `api-router: API가 빈 답으로 멈췄어요 (${stopReason}).`, `api-router: the API stopped with an empty reply (${stopReason}).`)
      yield { kind: 'text' as const, index: index++, text: answer }
    }
    const usage = { ...m.usage, model: m.model ?? model }
    // A worker whose step ends with no tool to run is done, whether or not turn.complete names it.
    if (worker && e.agentId && stopReason === 'end_turn' && !toolUses.length) await finishWorker($, e.agentId)
    yield { kind: 'stop' as const, stopReason, usage }
    return done(answer, stopReason, toolUses, usage)
  })

  // Auto mode's server classifier judges the requests it was sent; a step answered here from the
  // API key never went past it, so it gives no verdict ('ask') and the call would fail. Such a
  // call goes to the person to approve instead. A verdict it did give (allow or deny) stands.
  on('tool.judge', async ($, e, next) => {
    const r = await next(e)
    if (r.decision !== 'ask' || !apiToolIds.has(e.tool_use_id)) return r
    const lang = await read($, langAtom)
    return {
      decision: 'ask' as const,
      reason: tr(
        lang,
        'API 키로 받은 단계라 자동 모드 판정기가 판정하지 못했어요. 직접 확인해 주세요.',
        'This step came from the API key, so the auto mode classifier gave no verdict. Please check it yourself.',
      ),
    }
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) await takeWeekly($, cfg, e.rateLimits)
    await refreshLedger($)
    await ensurePromoBase($, cfg)
    void pullPlanUsage($)
    return next(e)
  })

  on('command.run', { command: 'api-router' }, async ($, e) => {
    const arg = normalizeCommandArg(String(e.args ?? ''))
    await refreshLedger($)
    await applyOverrides($, cfg)
    const lang = await read($, langAtom)
    const t = (ko: string, en: string) => tr(lang, ko, en)
    if (arg === 'key') {
      await openKeyPane($)
      return { text: t('키 입력 칸을 열었어요. 키는 대화에 남지 않고 파일에만 저장돼요.', 'Opened the key input. The key is not kept in the conversation, only in a file.') }
    }
    if (arg === 'help') return { text: usageText(lang) }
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
        return { text: `${sent}\n${t('결과 보기', 'See the result')}: /api-router result ${batchId}` }
      } catch (err) {
        return { text: `${t('API 호출 실패', 'API call failed')}: ${String((err as Error).message ?? err)}` }
      }
    }
    if (arg === 'sync') {
      // Mechanism: $.prompt.submit with `consent` starts a model turn from this typed command (the model then
      // browses and calls api_set_balance). If the host refuses it, the text below tells the person what to say.
      try {
        // Typed loosely: older engines have no `consent` in PromptSubmitArgs; if submit refuses, the catch below answers.
        await $.prompt.submit({ text: syncPrompt(lang), asUser: true, consent: 'Typed /api-router sync' } as Parameters<typeof $.prompt.submit>[0])
        return { text: t('Claude에게 콘솔 잔액 맞추기를 맡겼어요. 숫자만 읽고, 로그인이 필요하면 직접 해 주세요.', 'Asked Claude to sync the balances from the console. Only the numbers are read; sign in yourself if asked.') }
      } catch {
        return { text: t('Claude에게 "콘솔 잔액 맞춰줘"라고 말하세요. (숫자만 읽고, 로그인은 직접 합니다)', 'Ask Claude: "sync my API balance from the console". (Only the numbers are read; you sign in yourself.)') }
      }
    }
    const res = /^result\s+(msgbatch_[A-Za-z0-9]+)$/.exec(arg)
    if (res) {
      try {
        return { text: await batchResult($, cfg, res[1]!) }
      } catch (err) {
        return { text: `${t('결과 조회 실패', 'Could not fetch the result')}: ${String((err as Error).message ?? err)}` }
      }
    }
    const bal = /^balance\s+\$?([\d.,]+)(?:\s+\$?([\d.,]+))?$/.exec(arg)
    if (bal) {
      // Purchased first, then promo: the order the console's billing page shows them.
      const num = (x: string) => Number(x.replace(/[$,\s]/g, ''))
      const credit0 = num(bal[1]!)
      const promo0 = bal[2] ? num(bal[2]) : undefined
      if (Number.isFinite(credit0) && credit0 >= 0 && (promo0 === undefined || (Number.isFinite(promo0) && promo0 >= 0))) {
        await recordSync($, cfg, credit0, promo0)
      }
      const okBalance = await setBalance($, cfg, bal[1]!)
      const okPromo = okBalance && bal[2] ? await setPromo($, cfg, bal[2]) : true
      if (!okBalance) return { text: t('잔액을 숫자로 입력하세요. 예: 50.00', 'Enter the balance as a number, e.g. 50.00') }
      if (!okPromo) return { text: t('프로모 크레딧을 숫자로 입력하세요. 예: 80.00', 'Enter the promo credit as a number, e.g. 80.00') }
    }
    const lArg = /^level\s+([123])$/.exec(arg)
    if (lArg) {
      const l = Number(lArg[1]) as Level3
      await setLevel($, l)
      return {
        text: t(
          `라우팅 강도: ${l} ${STEP_LABEL[l]} — ${STEP_HINT[l]} (API ON일 때만 적용, 모든 세션)`,
          `Routing level: ${l} ${STEP_LABEL_EN[l]} — ${STEP_HINT_EN[l]} (applies only while API is ON, all sessions)`,
        ),
      }
    }
    const dArg = /^delegate\s+(ask|auto|off)$/.exec(arg)
    if (dArg) {
      const d = dArg[1] as Delegate
      await setDelegate($, d)
      return {
        text: t(
          `api-worker 위임: ${DELEGATE_LABEL[d]} (API ON일 때만 적용, 모든 세션)`,
          `Delegate to api-worker: ${DELEGATE_LABEL_EN[d]} (applies only while API is ON, all sessions)`,
        ),
      }
    }
    const langArg = /^lang\s+(auto|ko|en)$/.exec(arg)
    if (langArg) {
      const picked = await setLang($, cfg, langArg[1] as 'auto' | 'ko' | 'en')
      return { text: picked === 'ko' ? `표시 언어: 한국어 (설정: ${langArg[1]})` : `Display language: English (setting: ${langArg[1]})` }
    }
    const mainArg = /^main\s+(on|off|auto)$/.exec(arg)
    if (mainArg) {
      const r = mainArg[1] as 'on' | 'off' | 'auto'
      await update($, mainRoute, () => r)
      return {
        text:
          r === 'on'
            ? t(
                '이 세션의 메인 대화를 지금부터 API 키로 보내요 (정가, 도구는 Read·Write·Edit·Bash). 되돌리려면 /api-router main auto',
                "This session's main chat now goes through the API key (list price; tools are Read, Write, Edit, Bash). To undo: /api-router main auto",
              )
            : r === 'off'
              ? t('이 세션의 메인 대화는 한도를 다 써도 구독으로만 보내요.', "This session's main chat stays on the subscription even when the limit is used up.")
              : t(
                  '자동: 5시간이나 주간 한도가 100%가 되면 메인 대화를 API로 보내고, 초기화되면 구독으로 돌아와요.',
                  'Auto: when the 5-hour or weekly limit reaches 100%, the main chat goes through the API, and returns to the subscription after the reset.',
                ),
      }
    }
    if (!bal && /^balance(\s|$)/.test(arg)) return { text: t('잔액을 숫자로 입력하세요. 예: /api-router balance 50.00 80.00', 'Enter the balance as a number, e.g. /api-router balance 50.00 80.00') }
    const known = !!bal || arg === '' || arg === 'status' || arg === 'on' || arg === 'off' || arg === 'auto'
    if (!known) return { text: `${t('알 수 없는 명령', 'Unknown command')}: ${arg.slice(0, 60)}\n${usageText(lang)}` }
    if (arg === 'on' || arg === 'off' || arg === 'auto') await setMode($, arg)
    if (arg === '') await openDash($)
    if (arg === 'status' || arg === '') await pullPlanUsage($, true)
    const threshold = await thresholdOf($, cfg)
    const w = await read($, weekly)
    const { batch: b, ask: a } = await spendOf($, true)
    const k = await read($, keyStatus)
    const now = await $.clock.now()
    const noReading = t('아직 못 읽었어요', 'no reading yet')
    const routingNow = await isRouting($, cfg)
    const level = await routeLevelOf($, cfg)
    const mainOnApiNow = await mainOnApi($, cfg)
    const syncText = syncLine(lang, (await ledgerGet($, 'lastSync')) as SyncRecord | undefined)
    return {
      text: [
        t(
          `모드: ${await read($, mode)} (라우팅 ${routingNow ? 'ON' : '꺼짐'}, 전환 기준 ${threshold}%)`,
          `mode: ${await read($, mode)} (routing ${routingNow ? 'ON' : 'off'}, threshold ${threshold}%)`,
        ),
        `${t('주간', 'weekly')}: ${w ? `${w.percentUsed}%${w.resetsAt ? `${t(', 초기화 ', ', resets ')}${w.resetsAt}` : ''}` : noReading}`,
        ...windowsOf(await read($, limits))
          .slice(2)
          .map(x => `${t(x.label, x.labelEn)}: ${x.reading ? `${x.reading.percentUsed}%` : noReading}`),
        ...(cfg.promoBudget > 0
          ? [`${t('프로모 남은 금액(추정)', 'promo left (estimate)')}: ${usd(await promoLeft($, cfg, now))}, ${dayText(cfg, daysLeft(cfg, now), lang)}`]
          : []),
        `${t('구매 크레딧 남은 금액(추정)', 'purchased credit left (estimate)')}: ${usd((await creditLeft($, cfg)).left)}`,
        ...(syncText ? [syncText] : []),
        t(`배치 지출(추정): ${usd(b)} / 즉시 호출(추정): ${usd(a)}`, `batch spent (est.): ${usd(b)} / immediate calls (est.): ${usd(a)}`),
        `${t('키', 'key')}: ${k.hint || t('없음', 'none')} (${keyMessage(lang, k.message)})`,
        planUsageLine(await read($, planUsage), now, lang),
        t(`라우팅 강도: ${level} (1 가볍게, 2 보통, 3 최대)`, `routing level: ${level} (1 light, 2 normal, 3 maximum)`),
        t(
          `api-worker 위임: ${await delegateOf($, cfg)} (API ON일 때 적용)`,
          `delegate to api-worker: ${await delegateOf($, cfg)} (applies while routing is ON)`,
        ),
        t(
          `메인 대화: ${await read($, mainRoute)} (지금은 ${mainOnApiNow ? 'API 키' : '구독'})`,
          `main conversation: ${await read($, mainRoute)} (now on ${mainOnApiNow ? 'the API key' : 'the subscription'})`,
        ),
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

  // Setting the figures is the person's own bookkeeping, not API spend, so it works whether routing is ON or OFF.
  // The tool name is cast: the generated claude-code-mcp types list a tool only after the next save with the server connected.
  on('tool.run', { tool: 'mcp__api-router__api_set_balance' as never }, async ($, input) => {
    try {
      return reply(await setBalances($, cfg, input as unknown as BalanceInput))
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
    await applyOverrides($, cfg, true)
    const { promoBudget } = cfg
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
    const lang = await read($, langAtom)

    const face = lang === 'en' ? FACE_EN[mood] : FACE[mood]
    const pctText = w ? `${pct}%` : '–'
    const until = countdown(w?.resetsAt, now, lang)
    const resetText = until ? tr(lang, `${until} 초기화`, `resets ${until}`) : ''
    const promoText = `~${usd(left)}`
    const dText = dayText(cfg, d, lang)
    const chipShort = routing ? '✨ API' : tr(lang, '구독 중', 'Plan')
    const chipLong = routing
      ? fresh
        ? tr(lang, '🚀 방금 API로 전환!', '🚀 Just switched to API!')
        : tr(lang, '✨ API로 보내는 중', '✨ Sending to API')
      : tr(lang, '🌱 구독으로 작업 중', '🌱 Working on the plan')
    // The key button exists only while a key is needed (none saved, or the check failed); with a saved key it is hidden.
    const keyLabel = tr(lang, '🔑 키 넣기', '🔑 Add key')
    const m = await read($, mode)
    const credit = await creditLeft($, cfg)
    const creditText = `💳 ~${usd(credit.left)}`
    const switchLabel = `${routing ? '🟢 API ON' : '⚪ API OFF'}${m === 'auto' ? '' : ' ✋'}`
    const hiddenItems = await read($, bandHidden)
    // The dashboard button can never be hidden: a stored list that omits it or says false/true for it is ignored.
    const shown = (id: BandItem) => id === 'dash' || hiddenItems[id] !== true
    // On the desktop a band item leads with its Codex-drawn GIF icon, else its emoji.
    const Svg = e.surface !== 'terminal' ? $.ui.resolve(e).Svg : undefined
    const icon = (name: IconName, emoji: string) =>
      Svg && ICONS[name] ? (
        <Svg source={gifSvg(ICONS[name]!, 18)} alt={name} width={18} height={18} />
      ) : (
        <Text>{emoji}</Text>
      )

    // Convenience first: the API switch always opens the row and the key and dashboard
    // buttons always close it (dashboard last, at the far right), so the controls never move. Between them the figures follow
    // the mode: API ON leads with the API money left, OFF with the Claude plan's usage.
    // Cells go to items in order of worth; what does not fit is left out.
    // Emoji are counted wide, with slack for a font that draws one wider.
    const autoLeft = 100 - threshold
    const autoShort = `🤖 ${autoLeft}%↓`
    const autoLong = tr(lang, `🤖 주간 ${autoLeft}% 남으면 API`, `🤖 API at ${autoLeft}% weekly left`)
    const wins = windowsOf(await read($, limits))
    const fiveH = wins[0]!
    const fable = wins[2]!
    const miniText = (x: Win) => `${x.icon}${x.short} ${x.reading ? `${Math.round(x.reading.percentUsed)}%` : '–'}`
    const figs = bandFigures(routing)
    // Desktop and mobile: wider character estimate, fixed chrome per item, 10% of the row held back.
    const wide = e.surface !== 'terminal'
    const cw = wide ? wideWidth : cellWidth
    const padChip = wide ? BAND_PAD_CHIP : 0
    const padBtn = wide ? BAND_PAD_BUTTON : 0
    const room = wide ? Math.floor(cols * (1 - BAND_MARGIN)) : cols
    let used = 2
    const take = (cost: number) => {
      if (used + cost > room) return false
      used += cost
      return true
    }
    const cost: Record<BandItem, number> = {
      switch: cw(switchLabel) + 6 + padBtn,
      key: cw(keyLabel) + 6 + padBtn,
      dash: 7 + padBtn,
      promo: cfg.promoBudget > 0 ? 3 + cw(promoText) + 2 + padChip : Infinity,
      credit: cw(creditText) + 2 + padChip,
      weekly: cw(LEVEL_EMOJI[level]) + 1 + cw(pctText) + 2 + padChip,
      fivehour: cw(miniText(fiveH)) + 2 + padChip,
      // Claude Code hands mods only the 5-hour and weekly windows; Fable shows once a reading of it arrives.
      fable: fable.reading !== null ? cw(miniText(fable)) + 2 + padChip : Infinity,
      status: cw(face) + 6 + padChip,
      routing: cw(chipShort) + 4 + padChip,
    }
    // Worth after the controls: the mode's first three figures, the rest of the figures,
    // then the routing chip.
    const worth: BandItem[] = [...figs.slice(0, 3), ...figs.slice(3), 'routing']
    // The switch and the key button stay whenever they are switched on, and the dashboard button
    // always stays, however narrow the row: the worker chip and the figures take what is left.
    // They are reserved here with the conservative desktop estimate; on screen they sit at the
    // far left (switch) and the far right (key, then dashboard).
    const on_ = new Set<BandItem>()
    for (const id of ['switch', 'dash', 'key'] as const) {
      if (!shown(id)) continue
      // The key slot is reserved only while the key button is shown (no key, or a failed check).
      if (id === 'key' && !needKey) continue
      used += cost[id]
      on_.add(id)
    }
    // The api-worker chip comes next, ahead of every figure but behind the controls: its short
    // form is always drawn while a worker runs, and it widens (mid, then long) as the row has room.
    const work = workerTexts(await read($, workers), now, await read($, workerTick), lang)
    const chipCost = (s: string) => cw(s) + 4 + padChip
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
    const showAuto = m === 'auto' && has('switch') && take(cw(autoShort) + 2)
    const promoExtras = () => {
      showPromoGauge = has('promo') && take(9)
      showDays = has('promo') && take(cw(dText) + 3)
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
    const longAuto = showAuto && take(cw(autoLong) - cw(autoShort))
    const showReset = has('weekly') && resetText !== '' && take(cw(resetText) + 3)
    const longChip = has('routing') && take(cw(chipLong) - cw(chipShort))
    const longDash = has('dash') && take(cw(tr(lang, ' 대시보드', ' Dashboard')))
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
        {has('key') && needKey ? (
          <Button key="band-key" label={keyLabel} hotkey="k" variant="primary" onPress={() => openKeyPane($)} />
        ) : null}
        {has('dash') ? (
          <Button key="band-dash" label={longDash ? tr(lang, '📊 대시보드', '📊 Dashboard') : '📊'} hotkey="d" onPress={() => openDash($)} />
        ) : null}
      </Box>
    )
  })

  // Dashboard pane: a hero card with the weekly figure, then pastel cards of Box gauges.
  on('ui.render', { component: 'Pane', requestId: DASH }, async ($, e) => {
    await applyOverrides($, cfg, true)
    const { promoBudget } = cfg
    const { Box, Text, Button, Link, Input } = $.ui.resolve(e)
    const lang = await read($, langAtom)
    const t = (ko: string, en: string) => tr(lang, ko, en)
    const face = (mm: Mood) => (lang === 'en' ? FACE_EN[mm] : FACE[mm])
    const stepLabel = (l: Level3) => (lang === 'en' ? STEP_LABEL_EN[l] : STEP_LABEL[l])
    const delegateLabel = (d: Delegate) => (lang === 'en' ? DELEGATE_LABEL_EN[d] : DELEGATE_LABEL[d])
    const cols = e.props.bodyColumns
    const G = Math.max(12, Math.min(60, cols - 10))
    const w = await read($, weekly)
    const m = await read($, mode)
    const dg = await delegateOf($, cfg)
    const lv = await routeLevelOf($, cfg)
    const threshold = await thresholdOf($, cfg)
    const routing = await isRouting($, cfg)
    const { batch: spent, ask: asked, batches, calls } = await spendOf($, false)
    const days = await read($, daily)
    const k = await read($, keyStatus)
    const now = await $.clock.now()
    const fresh = routing && now - (await read($, routedAt)) < 10 * 60_000
    const d = daysLeft(cfg, now)
    const left = await promoLeft($, cfg, now)
    const promoAt = await promoBaseOf($, cfg)
    const total = hasExpiry(cfg) ? Math.max(1, Math.ceil((Date.parse(cfg.promoExpires) - (Date.parse(cfg.promoGranted) || 0)) / 86_400_000)) : 1
    const pct = w?.percentUsed ?? 0
    const mood = moodOf(w !== null, pct, threshold, fresh)
    const level = levelOf(w !== null, pct, threshold)
    const needKey = k.state === 'none' || k.state === 'error'
    const until = countdown(w?.resetsAt, now, lang)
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
            <HSvg source={gifSvg(ICONS[STATUS_ICON[mood]]!, 22)} alt={face(mood)} width={22} height={22} />
          ) : null}
          <Text color={INK} weight="semibold">{HSvg && ICONS[STATUS_ICON[mood]] ? face(mood) : `● ${face(mood)}`}</Text>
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
          {routing ? (fresh ? t('🚀 방금 API로 전환!', '🚀 Just switched to API!') : t('✨ API로 보내는 중', '✨ Sending to API')) : t('🌱 구독으로 작업 중', '🌱 Working on the plan')}
        </Text>
      </Box>
    )

    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box paddingX={1} backgroundColor={LEVEL_FILL[level]}>
              <Text color={INK} weight="bold">{`● ${face(mood)}`}</Text>
            </Box>
            <Text color={LEVEL_TEXT[level]} weight="bold" size="heading" tabular>
              {w ? `${pct}%` : '–'}
            </Text>
          </Box>
          {gauge(Box, pct / 100, Math.max(8, Math.min(24, cols - 2)), LEVEL_FILL[level], threshold / 100)}
          <Text color="inactive" wrap="truncate-end">{`💗 ~${usd(left)} · ${dayText(cfg, d, lang)} ${t('(추정)', '(est.)')}`}</Text>
        </Box>
      )
    }

    // Weekly hero: where the threshold tick sits under the gauge.
    const mk = Math.min(G - 1, Math.max(0, Math.round((threshold / 100) * G)))
    const tickRight = t(`▲ 전환 기준 ${threshold}%`, `▲ switch at ${threshold}%`)
    const tickFits = mk + cellWidth(tickRight) <= G
    const hello = !w
      ? t('아직 사용량을 못 읽었어요', 'No usage reading yet')
      : gap <= 0
        ? t(`이번 주 ${pct}% 썼어요 · 기준을 넘었어요!`, `Used ${pct}% this week · over the limit!`)
        : t(`이번 주 ${pct}% 썼어요`, `Used ${pct}% this week`)
    const sub = !w
      ? t('조금만 기다리면 알려 줄게요 💤', "I'll tell you in a moment 💤")
      : gap <= 0
        ? t(`기준(${threshold}%)을 ${-gap}%p 넘었어요`, `${-gap} pts over the ${threshold}% limit`)
        : t(`기준(${threshold}%)까지 ${gap}%p 남았어요`, `${gap} pts to the ${threshold}% limit`)

    // Promo: burn-down against the days left, from the 7-day average.
    const recent: string[] = []
    for (let i = 6; i >= 0; i -= 1) recent.push(dayKey(now - i * 86_400_000))
    const today = recent[6]
    const week = recent.reduce((sum, day) => sum + (days[day] ?? 0), 0)
    const avg = week / 7
    const maxDay = Math.max(0.01, ...recent.map(day => days[day] ?? 0))
    const leftFrac = left / Math.max(0.01, promoBudget)
    const noExpiry = !hasExpiry(cfg)
    const timeFrac = noExpiry ? 0 : Math.max(0, d) / total
    const projected = noExpiry ? left : left - avg * Math.max(0, d)
    const forecast =
      d < 0
        ? { color: 'error', text: t('프로모션 기간이 끝났어요 🥲', 'The promo period has ended 🥲') }
        : left <= 0
          ? { color: 'error', text: t('프로모 크레딧을 다 쓴 것 같아요 (추정)', 'The promo credit looks used up (est.)') }
          : noExpiry
            ? { color: 'inactive', text: t(`만료일을 정하지 않았어요 · ~${usd(left)} 남았어요 (추정)`, `No expiry set · ~${usd(left)} left (est.)`) }
          : avg <= 0
            ? { color: 'warning', text: t(`요즘 안 썼어요 · 이대로면 ~${usd(left)} 가 그냥 사라져요 🥺`, `Not used lately · at this rate ~${usd(left)} will just vanish 🥺`) }
            : projected > 0
              ? { color: 'warning', text: t(`이대로면 만료 전 ~${usd(projected)} 남아요 (하루 평균 ~${usd(avg)})`, `At this rate ~${usd(projected)} is left at expiry (avg ~${usd(avg)}/day)`) }
              : { color: 'error', text: t(`이대로면 약 ${Math.max(1, Math.floor(left / avg))}일 뒤 다 써요 (하루 평균 ~${usd(avg)})`, `At this rate it runs out in ~${Math.max(1, Math.floor(left / avg))} days (avg ~${usd(avg)}/day)`) }
    const perDay = !noExpiry && d > 0 && left > 0 ? t(`알뜰하게 다 쓰려면 하루 ~${usd(left / d)}`, `To use it all, ~${usd(left / d)} a day`) : ''

    const barMax = Math.max(6, G - 20)
    const labelW = 10
    const spendTotal = spent + asked
    const instantPct = spendTotal > 0 ? Math.round((asked / spendTotal) * 100) : 0
    // With nothing spent both read 0%: the bar is drawn empty at the same width, so the card never jumps.
    const batchPct = spendTotal > 0 ? 100 - instantPct : 0
    const keyColor = k.state === 'ok' ? 'success' : k.state === 'error' ? 'error' : k.state === 'saved' ? 'suggestion' : 'warning'
    const step = k.state === 'none' ? 1 : k.hint ? 3 : 2
    const stepMark = (n: number) => (n < step ? '✓' : n === step ? '▶' : '·')
    const stepColor = (n: number) => (n < step ? 'success' : n === step ? 'claude' : 'inactive')

    // With API ON the API money leads; with it OFF, the plan's usage does.
    const usageCard = (
      <Box key="card-usage" flexDirection="column" borderStyle="round" borderColor={MINT} paddingX={2}>
          {head('dashboard', '📈', t('구독 사용량 한눈에', 'Subscription usage at a glance'))}
          {(open.usage ? usageWins : usageWins.slice(0, 2)).map(x => (
            <Box key={`win-${x.id}`} flexDirection="row" gap={1} alignItems="center">
              <Box width={14} flexShrink={0}>
                <Text weight="semibold">{`${x.icon} ${lang === 'en' ? x.labelEn : x.label}`}</Text>
              </Box>
              {gauge(Box, (x.reading?.percentUsed ?? 0) / 100, Math.max(8, G - 34), winFill(x.reading?.percentUsed ?? 0))}
              <Text color={x.reading ? winText(x.reading.percentUsed) : 'inactive'} weight="bold" tabular>
                {x.reading ? `${x.reading.percentUsed}%` : '–'}
              </Text>
              <Text color="inactive" wrap="truncate-end">
                {x.reading
                  ? countdown(x.reading.resetsAt, now, lang)
                    ? t(`${countdown(x.reading.resetsAt, now, lang)} 초기화`, `resets ${countdown(x.reading.resetsAt, now, lang)}`)
                    : ''
                  : x.icon === '🪶'
                    ? t('로그인 사용량에서 읽는 중이에요 · 5분마다 갱신', 'Read from your login usage · refreshes every 5 min')
                    : t('아직 못 읽었어요', 'Not read yet')}
              </Text>
            </Box>
          ))}
        </Box>
    )
    const creditCard = (
      <Box key="card-credit" flexDirection="column" borderStyle="round" borderColor={SKY} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('credit', '💳', t('남은 API 크레딧', 'API credit left'))}
            <Text color={credit.left < 5 ? 'error' : 'success'} weight="bold" size="title" tabular>
              {`~${usd(credit.left)}`}
            </Text>
          </Box>
          {gauge(Box, bal.amount > 0 ? credit.left / bal.amount : 0, G, SKY)}
          {open.credit ? <Text color="inactive">{t(`콘솔 잔액 ${usd(bal.amount)} (${balDate} 확인) − 그 뒤 쓴 돈 ~${usd(sinceSpent)} · 추정`, `Console balance ${usd(bal.amount)} (checked ${balDate}) − spent since ~${usd(sinceSpent)} · est.`)}</Text> : null}
          {open.credit && promoBudget > 0 ? <Text color="inactive">{t(`💗 프로모 ~${usd(left)} · ${dayText(cfg, d, lang)} · API 사용은 프로모부터 써요`, `💗 Promo ~${usd(left)} · ${dayText(cfg, d, lang)} · API use draws on the promo first`)}</Text> : null}
          {!open.credit ? null : editingBalance ? (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text>{t('구매 크레딧 $', 'Purchased credit $')}</Text>
              <Input key="balance" label={t('구매 크레딧', 'Purchased credit')} placeholder="50.00" submitLabel={t('저장', 'Save')} autoFocus onSubmit={async value => {
                const n = Number(value.replace(/[$,\s]/g, ''))
                if (Number.isFinite(n) && n >= 0) await recordSync($, cfg, n)
                return setBalance($, cfg, value)
              }} />
              {promoBudget > 0 ? <Text>{t('프로모 $', 'Promo $')}</Text> : null}
              {promoBudget > 0 ? <Input key="promo" label={t('프로모 크레딧', 'Promo credit')} placeholder="80.00" submitLabel={t('저장', 'Save')} onSubmit={value => setPromo($, cfg, value)} /> : null}
              <Button key="balance-cancel" label={t('닫기', 'Close')} onPress={() => toggleBalanceEdit($)} />
            </Box>
          ) : (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Button key="balance-edit" label={t('✏️ 콘솔 값 맞추기 (b)', '✏️ Match console (b)')} hotkey="b" onPress={() => toggleBalanceEdit($)} />
              <Link key="billing" href={BILLING_URL} label={t('💳 콘솔에서 확인 ↗', '💳 Check in console ↗')} />
              <Text color="inactive">{t('또는 /api-router sync', 'or /api-router sync')}</Text>
            </Box>
          )}
        </Box>
    )
    // The promo is spent first, so it leads while any is left (an expired grant counts as 0 left).
    const promoLead = promoBudget > 0 && left > 0
    const promoCard = !open.credit ? (
      <Box key="card-promo" flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('promo', '💗', t('프로모 크레딧', 'Promo credit'))}
            <Text weight="bold" size="title" tabular>
              {`~${usd(left)}`}
            </Text>
          </Box>
          {gauge(Box, leftFrac, G, PINK)}
        </Box>
    ) : (
      <Box key="card-promo" flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('promo', '💗', t('프로모 크레딧', 'Promo credit'))}
            <Text weight="bold" size="title" tabular>
              {`~${usd(left)}`}
            </Text>
            <Text color="inactive">{t(`남았어요 / ${usd(promoBudget)} · 콘솔 ${usd(promoAt.amount)} (${String(kst(promoAt.at).getUTCMonth() + 1).padStart(2, '0')}/${String(kst(promoAt.at).getUTCDate()).padStart(2, '0')}) − 그 뒤 API ~${usd(Math.max(0, promoSpent(promoAt, spent, asked)))}`, `left / ${usd(promoBudget)} · console ${usd(promoAt.amount)} (${String(kst(promoAt.at).getUTCMonth() + 1).padStart(2, '0')}/${String(kst(promoAt.at).getUTCDate()).padStart(2, '0')}) − API since ~${usd(Math.max(0, promoSpent(promoAt, spent, asked)))}`)}</Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box width={labelW} flexShrink={0}>
              <Text color="inactive">{t('🍬 크레딧', '🍬 Credit')}</Text>
            </Box>
            {gauge(Box, leftFrac, barMax, PINK)}
            <Text tabular>{`${Math.round(clamp01(leftFrac) * 100)}%`}</Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Box width={labelW} flexShrink={0}>
              <Text color="inactive">{t('📅 기간', '📅 Period')}</Text>
            </Box>
            {gauge(Box, timeFrac, barMax, d <= 2 ? PEACH : LAVENDER)}
            <Text color={d <= 2 ? 'error' : 'text'} tabular>
              {dayText(cfg, d, lang)}
            </Text>
          </Box>
          <Text color={forecast.color}>{forecast.text}</Text>
          {perDay ? <Text color="inactive">{`${perDay} · ${t('금액은 모두 추정', 'all amounts are estimates')}`}</Text> : null}
        </Box>
    )

    // A section's title row: its one summary line with the big numbers, and a Button that opens the full cards.
    const SECTION_KEY: Record<DashSection, string> = { usage: 'u', credit: 'g', route: 'o', settings: 's' }
    const sectionRow = (id: DashSection, title: string, summary: string) => (
      <Box key={`row-${id}`} flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
        <Text weight="bold" color="inactive">{title}</Text>
        <Text weight="bold">{summary}</Text>
        <Button key={`sec-${id}`} label={`${open[id] ? t('접기 ▴', 'Less ▴') : t('자세히 ▾', 'More ▾')} (${SECTION_KEY[id]})`} hotkey={SECTION_KEY[id]} dimColor={!open[id]} onPress={() => toggleDashSection($, id)} />
      </Box>
    )
    const pctOf = (id: string) => {
      const r = usageWins.find(x => x.id === id)?.reading
      return r ? `${r.percentUsed}%` : '–'
    }
    const MODE_LABEL: Record<RouteMode, string> = lang === 'en' ? { auto: 'Auto', on: 'Always API', off: 'Off' } : { auto: '자동', on: '항상 API', off: '끄기' }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="column" borderStyle="round" borderColor={LEVEL_FILL[level]} paddingX={2} paddingY={1}>
          <Box flexDirection="row" gap={2} alignItems="center">
            {heroTile}
            <Box flexDirection="column">
              <Text weight="bold" size="heading">
                {routing ? t(`💳 API 남은 돈 ~${usd(left + credit.left)}`, `💳 API money left ~${usd(left + credit.left)}`) : `${LEVEL_EMOJI[level]} ${hello}`}
              </Text>
              <Text color={routing ? 'inactive' : gap <= 0 && w ? 'error' : 'inactive'}>
                {routing ? t(`${promoBudget > 0 ? `프로모 ~${usd(left)} 먼저 · ` : ''}구매 크레딧 ~${usd(credit.left)} · ${hello}`, `${promoBudget > 0 ? `Promo ~${usd(left)} first · ` : ''}Purchased credit ~${usd(credit.left)} · ${hello}`) : t(`${sub} · 💳 API 남은 돈 ~${usd(left + credit.left)}`, `${sub} · 💳 API money left ~${usd(left + credit.left)}`)}
              </Text>
            </Box>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center" marginTop={1}>
            {statusChip}
            {routing ? (
              <Button key="switch" label={t('🟢 API로 보내기 ON · 끄기 (a)', '🟢 Send to API ON · turn off (a)')} hotkey="a" variant="primary" onPress={() => toggleRouting($, cfg)} />
            ) : (
              <Button key="switch" label={t('⚪ API로 보내기 OFF · 켜기 (a)', '⚪ Send to API OFF · turn on (a)')} hotkey="a" onPress={() => toggleRouting($, cfg)} />
            )}
            {m !== 'auto' ? (
              <Button key="switch-auto" label={t('🤖 자동으로', '🤖 Back to auto')} dimColor onPress={() => setMode($, 'auto')} />
            ) : null}
          </Box>
        </Box>

        {needKey ? (
          <Box flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
            <Text weight="bold" size="heading">
              {t('🔑 시작하기 · 키를 넣으면 바로 시작해요', '🔑 Get started · add a key and go')}
            </Text>
            <Box flexDirection="row" gap={1}>
              <Text color={stepColor(1)} weight="bold">{`${stepMark(1)} ①`}</Text>
              <Link key="getkey" href={KEYS_URL} label={t('🔑 키 받기 ↗', '🔑 Get a key ↗')} />
              <Text color="inactive">{t('콘솔에서 새 키 만들기', 'Create a new key in the console')}</Text>
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={stepColor(2)} weight="bold">{`${stepMark(2)} ②`}</Text>
              <Text>{t('📋 붙여넣고 저장', '📋 Paste and save')}</Text>
              <Button key="key" label={t('🔑 키 넣기 (k)', '🔑 Add key (k)')} hotkey="k" variant="primary" onPress={() => openKeyPane($)} />
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={stepColor(3)} weight="bold">{`${stepMark(3)} ③`}</Text>
              <Text>{t('✅ 확인', '✅ Verify')}</Text>
              <Text color="inactive">{t('테스트 호출 없이 /v1/models 확인', 'Checks /v1/models, no test call')}</Text>
            </Box>
            {k.state === 'error' ? (
              <Box flexDirection="row" gap={1} alignItems="center">
                <Text color="error">{k.hint ? `⚠️ ${k.hint} · ${keyMessage(lang, k.message)}` : `⚠️ ${keyMessage(lang, k.message)}`}</Text>
                {k.hint ? <Button key="retry" label={t('다시 시도 (r)', 'Retry (r)')} hotkey="r" onPress={() => recheckKey($, cfg)} /> : null}
              </Box>
            ) : null}
          </Box>
        ) : null}

        {sectionRow('usage', t('① 구독 사용량', '① Subscription usage'), t(`5시간 ${pctOf('five_hour')} · 주간 ${pctOf('seven_day')}`, `5h ${pctOf('five_hour')} · Weekly ${pctOf('seven_day')}`))}
        {usageCard}

        {open.usage ? (
        <Box flexDirection="column" borderStyle="round" borderColor={LEVEL_FILL[level]} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('weekly', LEVEL_EMOJI[level], t('주간 구독 사용량', 'Weekly subscription usage'))}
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
              <Text color="inactive" wrap="truncate-end">{t(`전환 기준 ${threshold}% ▲`, `switch at ${threshold}% ▲`)}</Text>
            </Box>
          )}
          {until ? <Text color="inactive">{`⏰ ${t(`${until} 초기화`, `resets ${until}`)}${clock ? ` (${clock})` : ''}`}</Text> : null}
        </Box>
        ) : null}

        {sectionRow(
          'credit',
          t('② 남은 API 크레딧', '② API credit left'),
          promoLead
            ? t(`프로모 ~${usd(left)} · API ~${usd(credit.left)}`, `Promo ~${usd(left)} · API ~${usd(credit.left)}`)
            : `API ~${usd(credit.left)}${promoBudget > 0 ? t(' · 프로모 소진', ' · promo used up') : ''}`,
        )}
        {open.credit
          ? promoLead
            ? [promoCard, creditCard]
            : [creditCard, promoBudget > 0 ? promoCard : null]
          : promoLead
            ? promoCard
            : creditCard}

        {sectionRow('route', t('③ 라우팅 (API로 보낸 일)', '③ Routing (sent to the API)'), t(`7일 지출 ~${usd(week)}`, `7-day spend ~${usd(week)}`))}
        {open.route ? (
        <Box flexDirection="column" borderStyle="round" borderColor={SKY} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="flex-end">
            {head('dashboard', '📊', t('최근 7일 API 지출', 'API spend, last 7 days'))}
            <Text color="inactive">{t('추정', 'est.')}</Text>
          </Box>
          {recent.map(day => {
            const v = days[day] ?? 0
            const n = v > 0 ? Math.max(1, Math.round((v / maxDay) * barMax)) : 0
            return (
              <Box key={`day-${day}`} flexDirection="row" gap={1} alignItems="center">
                <Box width={labelW} flexShrink={0}>
                  <Text color={day === today ? 'text' : 'inactive'} weight={day === today ? 'bold' : 'regular'}>
                    {dayLabel(day, lang)}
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
          <Text color="inactive">{t(`7일 합계 ~${usd(week)} · 하루 평균 ~${usd(avg)}`, `7-day total ~${usd(week)} · avg ~${usd(avg)}/day`)}</Text>
        </Box>
        ) : null}

        <Box flexDirection="column" borderStyle="round" borderColor={MINT} paddingX={2}>
          {head('routing', '🚀', t('라우팅 요약', 'Routing summary'))}
          <Box flexDirection="row" gap={2}>
            <Text>
              {t(calls > 0 ? `즉시 호출 ${calls}회` : '즉시 호출', calls > 0 ? `Instant ${calls} ${calls === 1 ? 'call' : 'calls'}` : 'Instant')} <Text weight="bold">{`~${usd(asked)}`}</Text>
            </Text>
            <Text>
              {t(`배치 ${batches}건`, `Batch ${batches}`)} <Text weight="bold">{`~${usd(spent)}`}</Text>
            </Text>
            <Text color="success">
              {t('아낀 돈', 'Saved')} <Text weight="bold">{`~${usd(spent)}`}</Text>
            </Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            {gauge2(Box, asked, spent, barMax, SKY, MINT)}
            <Text color="inactive">{t(`즉시 ${instantPct}% · 배치 ${batchPct}%`, `Instant ${instantPct}% · Batch ${batchPct}%`)}</Text>
          </Box>
          <Text color="inactive">{t('아낀 돈 = 배치를 정가 대비 반값으로 보낸 만큼 · 모두 추정, 실제 청구는 콘솔 기준', 'Saved = half price on batch vs list price · all estimates; the Console is the source of truth')}</Text>
        </Box>

        {sectionRow('settings', t('④ 설정', '④ Settings'), `${MODE_LABEL[m]} · ${lv} ${stepLabel(lv)} · ${delegateLabel(dg)}`)}
        {open.settings ? (
        <Box key="settings-cards" flexDirection="column" gap={1}>
        <Box flexDirection="column" borderStyle="round" borderColor={LAVENDER} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="center">
            {head('apion', '🎛', t('API로 보내기 설정', 'Send-to-API settings'))}
            {m === 'auto' ? (
              <Button key="auto" label={`${MODE_LABEL.auto} (1)`} hotkey="1" variant="primary" onPress={() => setMode($, 'auto')} />
            ) : (
              <Button key="auto" label={`${MODE_LABEL.auto} (1)`} hotkey="1" onPress={() => setMode($, 'auto')} />
            )}
            {m === 'on' ? (
              <Button key="on" label={`${MODE_LABEL.on} (2)`} hotkey="2" variant="primary" onPress={() => setMode($, 'on')} />
            ) : (
              <Button key="on" label={`${MODE_LABEL.on} (2)`} hotkey="2" onPress={() => setMode($, 'on')} />
            )}
            {m === 'off' ? (
              <Button key="off" label={`${MODE_LABEL.off} (3)`} hotkey="3" variant="primary" onPress={() => setMode($, 'off')} />
            ) : (
              <Button key="off" label={`${MODE_LABEL.off} (3)`} hotkey="3" onPress={() => setMode($, 'off')} />
            )}
          </Box>
          <Text color="inactive">
            {m === 'auto'
              ? t(`자동: 주간 남은 양이 ${100 - threshold}% 이하가 되면 알아서 켜져요`, `Auto: turns on by itself when the weekly amount left drops to ${100 - threshold}% or less`)
              : m === 'on'
                ? t('항상 API: 주간 사용량과 상관없이 무거운 글 작업을 API로 보내요', 'Always API: sends heavy text work to the API whatever the weekly usage')
                : t('끄기: 모든 작업을 구독으로만 해요', 'Off: all work stays on the plan')}
          </Text>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text color="inactive">{t('🤖 자동 전환 기준(주간 사용)', '🤖 Auto-switch limit (weekly use)')}</Text>
            <Button key="th-down" label="−5 (m)" hotkey="m" onPress={() => bumpThreshold($, cfg, -5)} />
            <Text weight="bold" tabular>{`${threshold}%`}</Text>
            <Button key="th-up" label="+5 (p)" hotkey="p" onPress={() => bumpThreshold($, cfg, 5)} />
            <Text color="inactive">(50–95)</Text>
          </Box>
          <Text color="inactive">{m === 'auto' ? t('🤖 자동 모드 · 스위치를 누르면 손으로 고정돼요', '🤖 Auto mode · press the switch to fix it by hand') : t('✋ 손으로 고정됨 · 자동으로 돌아가려면 1', '✋ Fixed by hand · press 1 to go back to auto')}</Text>
          <Text color={m === 'auto' ? 'claude' : 'inactive'}>{t(`🤖 자동 모드 기준: 주간 남은 양이 ${100 - threshold}% 이하(사용 ${threshold}% 이상)가 되면 무거운 글 작업을 API(배치, 반값)로 보내요.`, `🤖 Auto mode rule: when the weekly amount left is ${100 - threshold}% or less (${threshold}% or more used), heavy text work goes to the API (batch, half price).`)}</Text>
          <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
            <Text>{t('📶 ON일 때 보낼 양', '📶 How much to send when ON')}</Text>
            {([1, 2, 3] as const).map(l =>
              lv === l ? (
                <Button key={`level-${l}`} label={`✓ ${l} ${stepLabel(l)} (${'zcv'[l - 1]})`} hotkey={'zcv'[l - 1]!} variant="primary" onPress={() => setLevel($, l)} />
              ) : (
                <Button key={`level-${l}`} label={`${l} ${stepLabel(l)} (${'zcv'[l - 1]})`} hotkey={'zcv'[l - 1]!} dimColor onPress={() => setLevel($, l)} />
              ),
            )}
          </Box>
          <Text color="inactive">{`📶 ${lv} ${stepLabel(lv)}: ${lang === 'en' ? STEP_HINT_EN[lv] : STEP_HINT[lv]}`}</Text>
          <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
            <Text>{t('🤝 ON일 때 파일·명령 작업을 api-worker(API 키)로', '🤝 When ON, hand file and command work to api-worker (API key)')}</Text>
            {(['ask', 'auto', 'off'] as const).map((d, i) =>
              dg === d ? (
                <Button key={`delegate-${d}`} label={`✓ ${delegateLabel(d)} (${'qwe'[i]})`} hotkey={'qwe'[i]!} variant="primary" onPress={() => setDelegate($, d)} />
              ) : (
                <Button key={`delegate-${d}`} label={`${delegateLabel(d)} (${'qwe'[i]})`} hotkey={'qwe'[i]!} dimColor onPress={() => setDelegate($, d)} />
              ),
            )}
          </Box>
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor={PEACH} paddingX={2}>
          {head('dashboard', '🧩', t('채팅창 위 띠에 보일 항목', 'Items shown in the band above the chat'))}
          <Text color="inactive">{t('띠에 보이는 순서예요 · 왼쪽 끝은 API 스위치, 오른쪽 끝은 대시보드 버튼이 늘 있어요 · 누르면 켜고 꺼요 · API ON이면 돈, OFF면 사용량이 앞에 와요 · 폭이 좁으면 가운데 덜 중요한 것부터 빠져요', 'This is the band order · the API switch is always at the far left, the dashboard button always at the far right · press to turn an item on or off · money leads when API is ON, usage when OFF · when narrow, the least important in the middle drop first')}</Text>
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {bandOrder(routing).filter(id => id !== 'dash').map(id => BAND_ITEMS.find(x => x.id === id)!).map(item =>
              bandOff[item.id] ? (
                <Button key={`band-${item.id}`} label={`○ ${lang === 'en' ? BAND_LABEL_EN[item.id] : item.label}`} dimColor onPress={() => toggleBandItem($, item.id)} />
              ) : (
                <Button key={`band-${item.id}`} label={`✓ ${lang === 'en' ? BAND_LABEL_EN[item.id] : item.label}`} variant="primary" onPress={() => toggleBandItem($, item.id)} />
              ),
            )}
          </Box>
          <Text color="inactive">{t('📊 대시보드 버튼은 항상 켜져 있어요 (끌 수 없어요) · 🔑 키 버튼은 키가 있으면 자동으로 숨겨져요', '📊 The dashboard button is always on (it cannot be turned off) · 🔑 The key button is hidden automatically while a key is saved')}</Text>
        </Box>

        {needKey ? null : (
          <Box flexDirection="column" borderStyle="round" borderColor={BUTTER} paddingX={2}>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text weight="bold" size="heading">
                {t('🔑 API 키', '🔑 API key')}
              </Text>
              <Text color={keyColor}>{k.hint ? `${k.hint} · ${keyMessage(lang, k.message)}` : keyMessage(lang, k.message)}</Text>
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Button key="key" label={t('키 바꾸기 (k)', 'Change key (k)')} hotkey="k" onPress={() => openKeyPane($)} />
              <Button key="retry" label={t('연결 확인 (r)', 'Check connection (r)')} hotkey="r" onPress={() => recheckKey($, cfg)} />
              <Link key="getkey" href={KEYS_URL} label={t('키 받기 ↗', 'Get a key ↗')} />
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
    const lang = await read($, langAtom)
    const t = (ko: string, en: string) => tr(lang, ko, en)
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
            {t('🗑 저장된 키를 지울까요?', '🗑 Delete the saved key?')}
          </Text>
          <Text color="inactive">{`${k.hint || t('키', 'key')} · ${t('지우면 API 라우팅이 멈춰요. 콘솔의 키 자체는 그대로예요.', 'Deleting it stops API routing. The key in the console stays as it is.')}`}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="wipe" label={t('지우기 (y)', 'Delete (y)')} hotkey="y" variant="primary" onPress={() => clearKey($, cfg)} />
            <Button key="cancel" label={t('취소 (n)', 'Cancel (n)')} hotkey="n" onPress={() => setKeyView($, 'auto')} />
          </Box>
        </Box>
      )
    }

    if (!entering) {
      return (
        <Box flexDirection="column" gap={1} padding={1}>
          <Text weight="bold" size="heading">
            {t('🔑 Anthropic API 키', '🔑 Anthropic API key')}
          </Text>
          <Box flexDirection="column" borderStyle="round" borderColor={keyFill} paddingX={2} paddingY={1}>
            <Text color={keyColor} weight="bold" size="heading">
              {k.state === 'ok'
                ? t('🎉 연결됐어요!', '🎉 Connected!')
                : k.state === 'error'
                  ? t('⚠️ 확인에 실패했어요', '⚠️ The check failed')
                  : t('🔒 키가 저장돼 있어요', '🔒 A key is saved')}
            </Text>
            <Text mono>{k.hint}</Text>
            <Text color={k.state === 'error' ? 'error' : 'inactive'}>{keyMessage(lang, k.message)}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            {k.state === 'error' ? (
              <Button key="retry" label={t('다시 시도 (t)', 'Retry (t)')} hotkey="t" variant="primary" onPress={() => recheckKey($, cfg)} />
            ) : (
              <Button key="retry" label={t('연결 확인 (t)', 'Check connection (t)')} hotkey="t" onPress={() => recheckKey($, cfg)} />
            )}
            <Button key="again" label={t('다시 입력 (r)', 'Enter again (r)')} hotkey="r" onPress={() => setKeyView($, 'edit')} />
            <Button key="ask-wipe" label={t('지우기 (x)', 'Delete (x)')} hotkey="x" onPress={() => setKeyView($, 'confirm')} />
          </Box>
          <Text color="inactive">{`${t('저장 위치', 'Saved at')}: ${path}`}</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="dash" label={t('📊 대시보드 (d)', '📊 Dashboard (d)')} hotkey="d" onPress={() => openDash($)} />
            <Button key="close" label={t('닫기 (esc)', 'Close (esc)')} onPress={() => closeKeyPane($)} />
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          <Text weight="bold" size="heading">
            {t('키를 넣으면 바로 시작해요 🔑', 'Add a key and you are ready 🔑')}
          </Text>
        </Box>
        <Box flexDirection="column" borderStyle="round" borderColor={PINK} paddingX={2}>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text weight="bold">① 🔑</Text>
            <Link key="getkey" href={KEYS_URL} label={t('키 받기 ↗', 'Get a key ↗')} />
            <Text color="inactive">{t('콘솔에서 새 키를 만들고 복사해요', 'Create a new key in the console and copy it')}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Text weight="bold">② 📋</Text>
            <Text>{t('붙여넣기 — 아래 칸에 넣고 Enter 또는 저장', 'Paste — put it in the field below, then press Enter or Save')}</Text>
          </Box>
          <Box flexDirection="row" gap={1}>
            <Text weight="bold">③ ✅</Text>
            <Text>{t('확인', 'Verify')}</Text>
            <Text color="inactive">{t('테스트 호출 없이 /v1/models 로 연결만 봐요', 'Only checks /v1/models, no test call')}</Text>
          </Box>
        </Box>
        <Input
          key="apikey"
          label={t('API 키', 'API key')}
          placeholder="sk-ant-…"
          submitLabel={t('저장', 'Save')}
          autoFocus
          onInput={value => noteDraft($, cfg, value)}
          onSubmit={value => saveFromPane($, cfg, value)}
        />
        <Text color={check === 'ok' ? 'success' : check === 'empty' ? 'inactive' : 'warning'}>
          {check === 'ok'
            ? t('✨ 형식 OK · Enter 또는 저장을 누르세요', '✨ Format OK · press Enter or Save')
            : check === 'bad'
              ? t('⚠️ sk-ant- 로 시작해야 해요', '⚠️ It must start with sk-ant-')
              : check === 'short'
                ? t('조금 더 길어야 해요 · 키 전체를 붙여넣었는지 확인해 주세요', 'It should be longer · check that you pasted the whole key')
                : t('🤫 키는 대화에 남지 않고 파일에만 저장돼요', '🤫 The key is not kept in the conversation, only in a file')}
        </Text>
        {k.state === 'error' && k.message ? <Text color="error">{keyMessage(lang, k.message)}</Text> : null}
        <Box flexDirection="row" gap={1}>
          <Button key="save" label={t('저장', 'Save')} variant="primary" onPress={() => saveDraft($, cfg)} />
          {view === 'edit' ? <Button key="cancel" label={t('취소', 'Cancel')} onPress={() => setKeyView($, 'auto')} /> : null}
          <Button key="dash" label={t('📊 대시보드', '📊 Dashboard')} onPress={() => openDash($)} />
          <Button key="close" label={t('닫기 (esc)', 'Close (esc)')} onPress={() => closeKeyPane($)} />
        </Box>
        <Text color="inactive">{`${t('저장 위치', 'Saved at')}: ${path}`}</Text>
      </Box>
    )
  })
}
