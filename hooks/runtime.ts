// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { Timer } from 'claude-code'
import type { Language } from './i18n'
import type { CardWindow, EngineLimits, Settings } from './logic'

type AutoTrigger = 'limit' | 'idle'
export type Job = {
  id: string
  generation: number
  kind: 'manual' | 'handoff' | 'note'
  focus?: string
  auto?: { trigger: AutoTrigger; turnId?: string }
}
export type Capture = { path: string; transcript: string; text: string }
export type Attempt = {
  id: string
  kind: Job['kind'] | 'official' | 'auto-compact'
  trigger?: AutoTrigger
  tokensBefore?: number
  started?: Promise<void>
  capture?: Capture
}
export type Card = Job & {
  requestedAt: number
  path: string
  before: string
  windows: CardWindow[] | undefined // An unreadable window forces a full-turn comparison.
  text: string
  instruction: string
  relay: boolean
  injected: boolean
  inline: boolean
  turnId?: string
  engineCompacted?: boolean
  attempt: Attempt
}
export type CompactRequest = {
  card: Card
  block: string
  capture: Capture
  instructions: string
}
export type Stopover = {
  config: Settings
  language: Language
  engine?: { id: string; expiresAt: number; limits: Promise<EngineLimits | undefined> }
  generation: number
  ready?: Promise<void>
  recent?: { expiresAt: number; rows: Promise<string> }
  tools: number
  autoTimer?: Timer
  idleTimer?: Timer
  handoff?: { attempt: Attempt; reminder: string; requestedAt: number; timer: Timer }
  preparing?: Attempt
  card?: Card
  interrupted?: string
  pendingCompact?: CompactRequest
  queued?: CompactRequest & { mark: string; timer: Timer }
  turn?: { id: string; turnId: string; path: string; key: string; body: string }
  freshCard?: { id: string; turnId: string; path: string; block: string }
  dismissed?: boolean
}

export function createStopover(config: Settings): Stopover {
  return { config, language: config.language === 'tr' ? 'tr' : 'en', generation: 0, tools: 0 }
}
