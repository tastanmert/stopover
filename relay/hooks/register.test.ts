import { expect, test } from 'claude-code/testing'
import type { On, PromptSubmitInput, PromptSubmitResult } from 'claude-code'
import type { StopoverRelay } from '../types'
import { register } from './register'

const prompt = { text: 'card', context: 'private' }
const submit = { text: prompt.text, origin: { kind: 'plugin', name: 'stopover' }, wait: false } as const

// The CLI discovers this file under both plugin roots. Exercise a fresh registration in either case.
type Handler<E, R> = ($: {}, e: E, next: (e: E) => Promise<R>) => R | Promise<R>
async function setup() {
  const hooks = {} as {
    'engine.create': ($: {}, e: {}, next: () => Promise<{}>) => Promise<{ stopoverRelay: StopoverRelay }>
    'prompt.submit': Handler<PromptSubmitInput, PromptSubmitResult>
  }
  register(((event: string, handler: unknown) => Object.assign(hooks, { [event]: handler })) as unknown as On, {})
  const { stopoverRelay: relay } = await hooks['engine.create']({}, {}, async () => ({}))
  return {
    relay,
    submit: (e: PromptSubmitInput, strip = false) =>
      hooks['prompt.submit']({}, e, async p => ({ text: p.text, context: strip ? undefined : p.context })),
  }
}

test('Yalnız Stopover kartına tek sefer gizli bağlam ekler', async () => {
  const s = await setup()
  await s.relay.armPrompt(prompt)
  expect((await s.submit({ ...submit, origin: { kind: 'composer' } })).context).toBeUndefined()
  expect((await s.submit({ ...submit, origin: { kind: 'plugin', name: 'other' } })).context).toBeUndefined()
  expect((await s.submit({ ...submit, text: 'other' })).context).toBeUndefined()
  expect((await s.relay.status()).injected).toBe(false)
  expect((await s.submit({ ...submit, context: ['old'] })).context).toEqual(['old', prompt.context])
  expect((await s.relay.status()).injected).toBe(true)
  expect((await s.submit(submit)).context).toBeUndefined()
  await s.relay.armPrompt(prompt)
  await s.submit(submit, true)
  expect((await s.relay.status()).injected).toBe(false)
})

test('Geciken sonuç yeni kartı bağlam eklenmiş olarak işaretlemez', async () => {
  const s = await setup()
  await s.relay.armPrompt(prompt)
  const pending = s.submit(submit)
  await s.relay.armPrompt({ ...prompt, context: 'new' })
  expect((await pending).context).toEqual([prompt.context])
  expect((await s.relay.status()).injected).toBe(false)
  expect((await s.submit(submit)).context).toEqual(['new'])
  expect((await s.relay.status()).injected).toBe(true)
})

test('İptal bekleyen kartı temizler', async () => {
  const s = await setup()
  await s.relay.armPrompt(prompt)
  await s.relay.disarm()
  expect((await s.submit(submit)).context).toBeUndefined()
  expect(await s.relay.status()).toEqual({ injected: false })
})
