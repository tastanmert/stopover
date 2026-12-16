import type { Register } from 'claude-code'
import type { StopoverRelay } from '../types'

export const register: Register = on => {
  let prompt: Parameters<StopoverRelay['armPrompt']>[0] | undefined
  let compact: Parameters<StopoverRelay['armCompact']>[0] | undefined
  const status = { injected: false, direct: false }
  let promptVersion = 0

  on('engine.create', async (_, e, next) => {
    const built = await next(e)
    return {
      ...built,
      stopoverRelay: {
        async armPrompt(input) {
          prompt = input
          promptVersion++
          status.injected = false
        },
        async armCompact(input) {
          compact = input
          status.direct = false
        },
        async disarm() {
          prompt = compact = undefined
          promptVersion++
          status.injected = status.direct = false
        },
        async status() { return { ...status } },
      },
    }
  })

  on('prompt.submit', async (_, e, next) => {
    if (!prompt || e.origin?.kind !== 'plugin' || e.origin.name !== 'stopover' || e.text !== prompt.text) return next(e)
    const { context } = prompt
    prompt = undefined
    const version = promptVersion
    const result = await next({ ...e, context: [...(e.context ?? []), context] })
    if (version === promptVersion) status.injected = result.context?.includes(context) === true
    return result
  })

  on('session.compact', (_, e, next) => {
    if (!compact || e.agentId !== undefined || e.trigger !== 'plugin' || e.instructions !== compact.instructions) return next(e)
    const request = compact
    compact = undefined
    try {
      const { messagesText, tokensBefore } = request
      if (!messagesText.trim()) throw Error('Empty compact message')
      const messages = [{ role: 'user' as const, text: messagesText, toolUses: [] }]
      status.direct = true
      return { messages, tokensBefore }
    } catch {
      return next(e)
    }
  })
}
