export type StopoverSession = {
  cardKeys: string[]
  lastVerifiedKey?: string
  afterCompact: boolean
  auto: { noBackupNotified?: boolean; retryAtTokens?: number; attempts: number; nextAt: number | null; last: string | null } | null
  cardInterruptedAt?: number
  lastCompactAfter: number
  firstContext?: number
  compactContext?: number
  contextCalls?: number
  contextModel?: string
  awaitingContext?: boolean
  pendingContext?: string
  pendingContextValue?: number
  contextUpdates?: { attempt: string; value: number; at?: number }[]
  pendingLimit?: number
  baseWarned?: boolean
  noRoomWarned?: boolean
  reminder: string | null
}

export type StopoverLive = {
  shells: string[]
  counted: string[]
  panel: boolean
  notice: string | null
  pathWarned?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'stopover': { session: StateFamily<Shaped<StopoverSession>>; live: StateFamily<StopoverLive>; tick: number }
  }
}
