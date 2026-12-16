export type StopoverRelay = {
  armPrompt(input: { text: string; context: string }): Promise<void>
  armCompact(input: { instructions: string; messagesText: string; tokensBefore?: number }): Promise<void>
  disarm(): Promise<void>
  status(): Promise<{ injected: boolean; direct: boolean }>
}

declare module 'claude-code' {
  interface EngineInterface { stopoverRelay: StopoverRelay }
}
