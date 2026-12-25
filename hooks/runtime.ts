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
  waitedBusy?: boolean
}
export type LeaseProblem = 'otherProcess' | 'leaseError'
export type Capture = { pointerBytes?: number; path: string; transcript: string; text: string }
export type Attempt = {
  id: string
  kind: Job['kind'] | 'official' | 'auto-compact'
  trigger?: AutoTrigger
  tokensBefore?: number
  limit?: number
  started?: Promise<void>
  attempt?: string
  unleased?: boolean
  clearing?: boolean
  lease?: { path: string; version: number; expiresAt: number; timer?: Timer; renewing?: Promise<LeaseProblem | undefined>; problem?: LeaseProblem }
  forwarded?: boolean
  backup?: 'transcript' | 'messages' | 'pointer' | 'none'
  card?: 'verified' | 'previous' | 'snapshot'
  turnStarted?: boolean
  capture?: Capture
  error?: string
  watch?: Timer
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
  placeholderVersion?: number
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
  owner: string
  conflictId?: string
  leaseErrorId?: string
  config: Settings
  language: Language
  engine?: { id: string; expiresAt: number; limits: Promise<EngineLimits | undefined> }
  generation: number
  sessionGeneration: number
  ready?: Promise<void>
  readingReminders: Set<string>
  pendingReminders: Set<{ id: string; text: string }>
  unclearedReminders: Set<{ id: string; text: string }>
  deliveringReminders: Set<{ text: string }>
  reminderReady?: Promise<void>
  recent?: { expiresAt: number; rows: Promise<string> }
  nextSweep?: number
  sweeping?: Set<string>
  engineCompactions: Set<object>
  tools: Set<object>
  // Session status also counts background agents, so follow the main turn itself.
  mainTurn?: 'running' | 'ended'
  step?: { turnId: string; done: number; total?: number }
  inTurn?: Attempt
  lowered?: { previous: string | undefined }
  deferred?: string
  autoTimer?: Timer
  // Looks at the session again. Unlike autoTimer, it is not an attempt that a person can interrupt.
  lookTimer?: Timer
  idleTimer?: Timer
  handoff?: { targetId?: string; waiting?: boolean; attempt: Attempt; reminder: string; requestedAt: number; timer: Timer }
  preparing?: Attempt
  card?: Card
  interrupted?: string
  pendingCompact?: CompactRequest
  queued?: CompactRequest & { mark: string; timer: Timer }
  notePath?: string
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
  const pid = (globalThis as { process?: { pid?: number } }).process?.pid
  const owner = (pid ? pid + '-' : '') + Math.random().toString(36).slice(2)
  return { owner, config, pendingReminders: new Set(), readingReminders: new Set(),
    unclearedReminders: new Set(), deliveringReminders: new Set(),
    language: config.language === 'tr' ? 'tr' : 'en', generation: 0, sessionGeneration: 0, engineCompactions: new Set(), tools: new Set() }
}
