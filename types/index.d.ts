export type Weekly = { percentUsed: number; resetsAt?: string } | null

export type RouteMode = 'auto' | 'on' | 'off'

export type KeyStatus = { state: 'none' | 'saved' | 'ok' | 'error'; hint: string; message: string }

/** What the key field holds as the person types: nothing yet, not a key, too short, or well formed. */
export type KeyCheck = 'empty' | 'bad' | 'short' | 'ok'

/** Which face the key pane shows: by key status, the entry field again, or the delete question. */
export type KeyView = 'auto' | 'edit' | 'confirm'

/** What the band above the prompt can show; each can be turned off from the dashboard. */
export type BandItem = 'status' | 'weekly' | 'fivehour' | 'fable' | 'credit' | 'promo' | 'routing' | 'switch' | 'key' | 'dash'

/** The console credit balance the person last read off, and the tracked spend at that moment. */
export type Balance = { amount: number; at: number; spentAt: number; src?: string }
/** The promo credit the person last read off the console, and the batch and immediate-call spend at that moment (a missing askAt counts as 0). spentAtExpiry is the promo's spend when it was first seen expired; after that the promo absorbs no more. */
export type PromoBase = { amount: number; at: number; batchAt: number; askAt?: number; spentAtExpiry?: number; src?: string }

/** One running api-worker agent: its task, the steps answered from the API so far and what they cost. doneAt is an absolute time (ms); lastAt is its last sign of life; lastAction is the tool its latest step asked for. */
export type WorkerRun = { description: string; steps: number; cost: number; startedAt: number; doneAt?: number; lastAt?: number; lastAction?: string }

/** How the sign-in usage endpoint last answered: last success time, last failure time (ms, 0 = never) and its reason (HTTP status or error message). viaWeekly / viaFive: the weekly / 5-hour reading came from the endpoint, not the session (a session reading replaces it). */
export type PlanUsageState = { okAt: number; failAt: number; failMsg: string; viaWeekly?: boolean; viaFive?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'api-router': {
      weekly: Weekly
      mode: RouteMode
      batchSpent: number
      askSpent: number
      daily: Record<string, number>
      keyStatus: KeyStatus
      keyCheck: KeyCheck
      keyView: KeyView
      /** Finished batches counted into the ledger. */
      batchCount: number
      /** Instant API calls counted: api_ask, api-worker runs, main-on-API turns. */
      askCount: number
      /** Weekly threshold set from the dashboard; null uses the plugin option. */
      thresholdOverride: number | null
      /** When auto routing last turned on (ms), 0 if it has not this session. */
      routedAt: number
      /** Every rate-limit window by kind (five_hour, seven_day, a Fable window...). */
      limits: Record<string, { percentUsed: number; resetsAt?: string }>
      /** Console credit balance baseline; remaining = amount - (spent since). */
      balance: Balance
      /** Console promo credit baseline; remaining = amount - (batch + immediate spend since). */
      promoBase: PromoBase
      /** Which band items are turned off (absent: shown). */
      bandHidden: Partial<Record<BandItem, boolean>>
      /** Whether the dashboard's balance field is open. */
      balanceEdit: boolean
      /** Which dashboard sections show their full cards; each starts folded to one summary line. */
      dashOpen: Record<'usage' | 'credit' | 'route' | 'settings', boolean>
      /** This session's main-conversation route: auto (API once the plan is used up), on, off. */
      mainRoute: 'auto' | 'on' | 'off'
      /** Override of the delegate option (ask, auto, off); null uses the option. */
      delegate: 'ask' | 'auto' | 'off' | null
      /** The language every render reads: ko or en. Resolved once at session.start and when `/api-router lang` changes it (command value, else the uiLanguage option, else the OS locale). */
      lang: 'ko' | 'en'
      /** What `/api-router lang` stored: auto (follow the option, then the OS locale), ko or en. */
      langChoice: 'auto' | 'ko' | 'en'
      /** Override of the routeLevel option (1 light, 2 normal, 3 maximum); null uses the option. */
      routeLevel: 1 | 2 | 3 | null
      /** The api-worker agents running now, by agentId (the band's chip and the status line read it). */
      workers: Record<string, WorkerRun>
      /** Counts the chip spinner's turns while a worker runs; only the tick loop writes it. */
      workerTick: number
      /** The usage endpoint's last success and failure; only the event code that pulls it writes it. */
      planUsage: PlanUsageState
    }
  }
}
