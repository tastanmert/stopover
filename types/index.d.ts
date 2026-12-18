export type StopoverSession = {
  cardKeys: string[]
  lastVerifiedKey?: string
  afterCompact: boolean
  auto: { attempts: number; nextAt: number | null; last: string | null } | null
  cardInterruptedAt?: number
  lastCompactAfter: number
  reminder: string | null
}

export type StopoverLive = {
  shells: string[]
  counted: string[]
  panel: boolean
  notice: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'stopover': { session: StateFamily<Shaped<StopoverSession>>; live: StateFamily<StopoverLive>; tick: number }
  }
}
