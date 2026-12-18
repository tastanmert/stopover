export type StopoverSession = {
  cardKey: string | null
  afterCompact: boolean
  autoNoted: boolean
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
