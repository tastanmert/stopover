// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { Timer } from 'claude-code'
import type { Language } from './i18n'
import type { CardWindow, EngineLimits, Settings } from './logic'

export type Job = {
  id: string
  generation: number
  kind: 'auto' | 'manual' | 'handoff' | 'note'
  focus?: string
  immediate?: boolean
}
export type Capture = { path: string; transcript: string; text: string }
export type Waiting = { agents: number; shells: number; working: boolean }
export type Attempt = {
  id: string
  kind: Job['kind'] | 'official'
  tokensBefore?: number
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
  attempt: Attempt
}
export type CompactRequest = {
  card: Card
  block: string
  capture: Capture
  instructions: string
  direct: boolean
}
export type Stopover = {
  config: Settings
  language: Language
  engine?: { id: string; expiresAt: number; limits: Promise<EngineLimits | undefined> }
  generation: number
  ready?: Promise<void>
  recent?: { expiresAt: number; rows: Promise<string> }
  tools: number
  gated?: boolean
  handoff?: { attempt: Attempt; reminder: string; requestedAt: number }
  preparing?: Job
  job?: Job & { at: number; plannedAt: number; busySince?: number; waiting?: Waiting; timer: Timer }
  card?: Card
  interrupted?: string
  pendingCompact?: CompactRequest
  queued?: CompactRequest & { mark: string; timer: Timer }
  visible: Set<string>
  ticker?: Timer
  dismissed?: { level: number; cold: boolean; expiry?: number }
  late: boolean
}

export function createStopover(config: Settings): Stopover {
  return { config, language: config.language === 'tr' ? 'tr' : 'en', generation: 0,
    visible: new Set(), tools: 0, late: false }
}
