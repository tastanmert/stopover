export type StopoverSession = {
  mode: 'auto' | 'manual' | null
  paused?: boolean
  cardKey: string | null
  idleSince: number | null
  automatic: number
  gateDisabled?: boolean
  afterCompact: boolean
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
