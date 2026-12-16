export type StopoverSession = {
  mode: 'auto' | 'manual' | null
  cardKey: string | null
  idleSince: number | null
  automatic: number
  gateDisabled?: boolean
  afterCompact: boolean
  reminder: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'stopover': { session: StateFamily<Shaped<StopoverSession>>; tick: number }
  }
}
