// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { Timer } from 'claude-code'
import type { Language } from './i18n'
import type { Candidate, EngineLimits, Settings } from './logic'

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
  limit?: number
  started?: Promise<void>
  attempt?: string
  backup?: 'transcript' | 'messages' | 'none'
  card?: 'verified' | 'previous' | 'snapshot'
  turnStarted?: boolean
  capture?: Capture
}
export type Card = Job & {
  path: string
  before: string
  beforeKeys: Set<string>
  keys: string[]
  observed: Candidate[]
  reusedKey?: string
  others: Set<string>
  warning?: string
  overwrites?: string
  beforePath?: string
  text: string
  instruction: string
  relay: boolean
  submitted?: boolean
  cancelled?: boolean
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
  running?: boolean
  retryDeadline?: number
  cancelled?: string
  externalCompacts: number
  retry?: { at: number; index: number; timer?: Timer }
}
export type Stopover = {
  config: Settings
  language: Language
  engine?: { id: string; expiresAt: number; limits: Promise<EngineLimits | undefined> }
  generation: number
  ready?: Promise<void>
  reminderReady?: Promise<void>
  recent?: { expiresAt: number; rows: Promise<string> }
  nextSweep?: number
  tools: number
  autoTimer?: Timer
  idleTimer?: Timer
  handoff?: { targetId?: string; waiting?: boolean; attempt: Attempt; reminder: string; requestedAt: number; timer: Timer }
  preparing?: Attempt
  card?: Card
  interrupted?: string
  pendingCompact?: CompactRequest
  queued?: CompactRequest & { mark: string; timer: Timer }
  note?: { path: string; version: number; size: number; mtimeMs: number; text: string }
  resumedId?: string
  answeredId?: string
  measuredTurn?: string
  contextStep?: { turnId: string; input: number; model: string; calls: number }
  turn?: { turnId: string; fresh?: Stopover['freshCard'] }
  freshCard?: { id: string; turnId: string; path: string; block: string; key: string }
  dismissed?: boolean
}

export function createStopover(config: Settings): Stopover {
  return { config, language: config.language === 'tr' ? 'tr' : 'en', generation: 0, tools: 0 }
}
