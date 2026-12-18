export type StopoverRelay = {
  armPrompt(input: { text: string; context: string }): Promise<void>
  disarm(): Promise<void>
  status(): Promise<{ injected: boolean }>
}

declare module 'claude-code' {
  interface EngineInterface { stopoverRelay: StopoverRelay }
}
