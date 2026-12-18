import type { Register } from 'claude-code'
import type { StopoverRelay } from '../types'

export const register: Register = on => {
  let prompt: Parameters<StopoverRelay['armPrompt']>[0] | undefined
  const status = { injected: false }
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
        async disarm() {
          prompt = undefined
          promptVersion++
          status.injected = false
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
}
