import { expect, test } from 'claude-code/testing'
import type { On, PromptSubmitInput, PromptSubmitResult, SessionCompactInput, SessionCompactResult } from 'claude-code'
import type { StopoverRelay } from '../types'
import { register } from './register'

const prompt = { text: 'card', context: 'private' }
const submit = { text: prompt.text, origin: { kind: 'plugin', name: 'stopover' }, wait: false } as const
const compact = { instructions: 'summary', messagesText: 'verified', tokensBefore: 300000 }
const input = { trigger: 'plugin', instructions: compact.instructions, messages: [] } as const

// The CLI discovers this file under both plugin roots. Exercise a fresh registration in either case.
type Handler<E, R> = ($: {}, e: E, next: (e: E) => Promise<R>) => R | Promise<R>
async function setup() {
  const hooks = {} as {
    'engine.create': ($: {}, e: {}, next: () => Promise<{}>) => Promise<{ stopoverRelay: StopoverRelay }>
    'prompt.submit': Handler<PromptSubmitInput, PromptSubmitResult>
    'session.compact': Handler<SessionCompactInput, SessionCompactResult>
  }
  register(((event: string, handler: unknown) => Object.assign(hooks, { [event]: handler })) as unknown as On, {})
  const { stopoverRelay: relay } = await hooks['engine.create']({}, {}, async () => ({}))
  const forwarded: SessionCompactInput[] = []
  return {
    relay, forwarded,
    submit: (e: PromptSubmitInput, strip = false) =>
      hooks['prompt.submit']({}, e, async p => ({ text: p.text, context: strip ? undefined : p.context })),
    compact: (e: SessionCompactInput) => hooks['session.compact']({}, e, async request => {
      forwarded.push(request)
      return { skip: 'next' }
    }),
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

test('Eşleşen özet bir kez doğrudan döner', async () => {
  const s = await setup()
  await s.relay.armCompact(compact)
  expect(await s.compact(input)).toEqual({
    messages: [{ role: 'user', text: compact.messagesText, toolUses: [] }], tokensBefore: compact.tokensBefore,
  })
  expect(s.forwarded).toEqual([])
  expect((await s.relay.status()).direct).toBe(true)
  expect(await s.compact(input)).toEqual({ skip: 'next' })
})

test('Başka özetler bekleyen talimatı tüketmez', async () => {
  const s = await setup()
  await s.relay.armCompact(compact)
  const other = [{ ...input, instructions: 'other' }, { ...input, trigger: 'manual' as const }, { ...input, agentId: 'other' }]
  for (const event of other) expect(await s.compact(event)).toEqual({ skip: 'next' })
  expect(s.forwarded).toEqual(other)
  expect((await s.relay.status()).direct).toBe(false)
  await s.compact(input)
  expect((await s.relay.status()).direct).toBe(true)
})

test('Boş mesajda isteği bir kez motora iletir', async () => {
  const s = await setup()
  await s.relay.armCompact({ ...compact, messagesText: '  ' })
  expect(await s.compact(input)).toEqual({ skip: 'next' })
  expect(s.forwarded).toEqual([input])
  expect((await s.relay.status()).direct).toBe(false)
})

test('İptal bekleyen kartı ve özeti temizler', async () => {
  const s = await setup()
  await s.relay.armPrompt(prompt)
  await s.relay.armCompact(compact)
  await s.relay.disarm()
  expect((await s.submit(submit)).context).toBeUndefined()
  expect(await s.compact(input)).toEqual({ skip: 'next' })
  expect(await s.relay.status()).toEqual({ injected: false, direct: false })
})
