import { expect, mock, test } from 'claude-code/testing'
import type { Engine, EngineCall } from 'claude-code/testing'
import type { ConfigSetArgs, EngineInterface, On, StateAddress, SessionCompactInput, SessionCompactResult, SessionState, SessionUsage } from 'claude-code'
import type { StopoverSession } from '../types'
import { MINUTE, SUMMARY } from './logic'
import { register } from '../relay/hooks/register'
import { register as registerStopover } from './register'

const withRelay = { plugins: [{ name: 'stopover-relay', register }] }

const id = 'abcd1234-5678'
const heading = '## 2026-12-14 16:41 · Etiket · abcd1234'
const peer = '## 2026-12-14 16:42 · Diğer · 44f2bcda\nB1\n'
const verified = (line = heading) => 'Kaydedildi.\nSTOPOVER-CARD: ' + line + '\nSTOPOVER-CARD-READY'
const handedOff = 'Kaydedildi.\nSTOPOVER-CARD: ' + heading + '\nSTOPOVER-HANDOFF-READY'
const messages = [{ role: 'user' as const, text: 'Devam', toolUses: [] }]
const origin = { kind: 'composer' } as const
const start = ($: Engine, interactive = true) => $.session.start({
  cwd: '/', surface: interactive ? 'terminal' : null, isInteractive: interactive,
})
const finish = ($: Engine, answer = 'Bitti', agentId?: string) => $.turn.complete({
  answer, durationMs: 100, isAborted: false, reason: 'answer', turnId: 't1', ...(agentId ? { agentId } : {}),
})
const send = ($: Engine, text: string) => $.prompt.submit({ text, wait: false, origin })
const command = ($: Engine, command: string, args = '') => $.command.run({
  command, args, origin, presentation: { isFullscreen: false, columns: 100 },
})

const shown = async (ui: { findAll: (q: { type: 'Text' }) => Promise<{ text?: string }[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(x => x.text ?? '').join(' ')

const summary = {
  rawMaxTokens: 400000, maxTokens: 400000, autoCompactThreshold: 367000, isAutoCompactEnabled: true,
  categories: [], totalTokens: 0, percentage: 0, gridRows: [], model: 'test', autocompactSource: 'auto' as const,
  memoryFiles: [], mcpTools: [], agents: [], apiUsage: null,
}

const root = '/home/test/.claude/stopover/'
const note = root + 'notes/work-0f884e03.md'
const logPath = root + 'log.jsonl'
function engine(on: On, client: Engine, env: Record<string, string> = { HOME: '/home/test' }) {
  mock.env(on, env)
  on('session.cwd', () => ({ value: data.cwd }))
  const clock = mock.clock(on)
  const u: SessionUsage = { startedAt: 0, rateLimits: [], context: { window: 1000000 } }
  const data = {
    breakdown: undefined as SessionUsage['context']['breakdown'], breakdownCalls: 0, breakdownError: false,
    id, clock, u, delays: [] as number[], draft: '', cwd: '/work', drop: false, stripContext: false, skipHook: false,
    replaceTranscript: false, toasts: [] as string[], transcript: '/work/main.jsonl',
    source: JSON.stringify({ type: 'user', message: { content: 'keep this' } }), range: [] as (number | undefined)[],
    logReads: 0, disk: new Map<string, string>(), version: 1, corrupt: false, writeError: false, logTries: 0, conflicts: 0,
    records() { return (this.disk.get(logPath) ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line)) },
    onCompact: undefined as ((e: SessionCompactInput) => Promise<SessionCompactResult>) | undefined,
    contexts: [] as (readonly string[] | undefined)[],
    status: 'idle' as SessionState['status'] | undefined,
    language: '{"language":"tr"}' as string | undefined,
    get file() { return this.disk.get(note) },
    set file(value: string | undefined) { if (value === undefined) this.disk.delete(note); else this.disk.set(note, value) },
    readError: false, clearAt: 1,
    afterNoteRead: undefined as (() => void) | undefined,
    clears: [] as number[], prompts: [] as string[],
    compacts: [] as (SessionCompactInput & { caller: string })[], commands: [] as string[],
    result: { messages, tokensBefore: 300000, tokensAfter: 30000 } as SessionCompactResult,
    measure(n: number) {
      u.context.tokens = n
      u.promptCache = { ttl: '1h', isWarm: true, expiresAt: clock.now() + 60 * MINUTE }
    },
  }
  on('command.register', (_, e) => {
    data.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('command.run', { command: 'clear' }, () => {
    data.clears.push(clock.now())
    if (data.clears.length === data.clearAt) data.id = 'efgh5678-1234'
    return {}
  })
  on('classic.SessionStart', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: data.id }))
  on('session.usage', (_, e) => {
    if (e.breakdown !== 'summary') return { value: u }
    data.breakdownCalls++
    if (data.breakdownError) return { deny: 'summary unavailable' }
    return { value: { ...u, context: { ...u.context, breakdown: data.breakdown } } }
  })
  on('session.info', () => ({ value: {
    transcriptPath: data.transcript, ...(data.status ? { state: { status: data.status } } : {}),
  } }))
  on('session.compact', (_, e, next) => {
    if (next.origin.plugin === 'stopover' && data.onCompact) return data.onCompact(e)
    if (data.replaceTranscript) data.source = JSON.stringify({ type: 'user', message: { content: 'after compact' } })
    data.compacts.push({ ...e, caller: next.origin.plugin })
    return data.result
  })
  on('prompt.read', () => ({ value: { text: data.draft, cursor: data.draft.length } }))
  on('prompt.submit', (_, e, next) => {
    // Replay queued submissions only when no other plugin already supplied context.
    if (!data.skipHook && next.origin.plugin === 'stopover' && !e.context) {
      return client.prompt.submit({ text: e.text, origin: plugin, wait: false })
    }
    if (data.drop) return { drop: 'blocked' }
    data.prompts.push(e.text)
    data.contexts.push(e.context)
    return { text: e.text, ...(!data.stripContext && e.context ? { context: e.context } : {}) }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.exists', (_, e) => ({ value: data.disk.has(e.path) }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', isLink: false, mtimeMs: 0,
    size: e.path === data.transcript ? data.source.length : data.disk.get(e.path)?.length ?? 0, version: data.version } }))
  on('fs.read', (_, e) => {
    if (e.path === logPath) data.logReads++
    if (e.path === '/home/test/.claude/settings.json') return data.language === undefined ? { deny: 'read' } : { value: data.language }
    if (e.path === note && data.readError) return { deny: 'read' }
    if (e.path === data.transcript) {
      data.range = [e.offset, e.length]
      return { value: data.source.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? data.source.length)) }
    }
    if (data.corrupt && e.path.includes('/snapshots/')) return { value: 'uyuşmuyor' }
    const value = data.disk.get(e.path)
    if (e.path === note) data.afterNoteRead?.()
    return value === undefined ? { deny: 'missing' } : { value }
  })
  on('fs.write', (_, e) => {
    if (e.path === logPath) data.logTries++
    if (e.path.endsWith('.md') && data.writeError) return { deny: 'disk' }
    if ((e.path === logPath && data.logTries <= data.conflicts) ||
        e.ifVersion !== (data.disk.has(e.path) ? data.version : 0)) {
      return { value: { isSet: false, version: data.version } }
    }
    data.disk.set(e.path, e.text)
    return { value: { isSet: true, version: ++data.version } }
  })
  on('ui.toast', (_, e) => {
    if (e.text) data.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    if (e.text.startsWith('timer:')) data.delays.push(Number(e.text.slice(6)))
    return { value: undefined }
  })
  return data
}

const site = { plugin: 'stopover', component: 'AbovePrompt', surface: 'desktop', props: {
  hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 1, bodyColumns: 110,
  scroll: { offset: 0, bodyRows: 1 }, view: {},
} } as const

const panel = { ...site, props: { ...site.props, maxRows: 4 } }
function config(on: On, deny?: string) {
  const writes: ConfigSetArgs[] = []
  const provider = { plugin: 'stopover@stopover', tier: 'user' } as const
  on('config.list', () => ({ value: [
    { key: 'other.compactAt', label: '', kind: 'number', value: 0, provider: { ...provider, plugin: 'other' }, isLocked: false },
    { key: 'stopover.compactAt', label: 'Limit', kind: 'number', value: 250000, provider, isLocked: false },
    { key: 'stopover.mode', label: 'Mode', kind: 'choice', value: 'manual', options: ['manual', 'auto'], provider, isLocked: false },
  ] }))
  on('config.set', (_, e) => {
    writes.push({ key: e.key, value: e.value })
    return deny ? { deny } : { value: e.value }
  })
  return writes
}

function sessionChanges(on: On) {
  const changes: StopoverSession[] = []
  on('state.set', { plugin: 'stopover', key: 'session' }, (_, e, next) => {
    if (e.key === 'session' && e.value) changes.push(e.value.value)
    return next(e)
  })
  return changes
}

const plugin = { kind: 'plugin', name: 'stopover' } as const
const tool = ($: Engine) => $.tool.call({ tool: 'Bash', command: 'pwd', tool_use_id: 'u1' })
function bash(on: On) {
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }))
}

function noteEditor(on: On, $: Engine, d: ReturnType<typeof engine>) {
  let calls = 0
  on('tool.call', { tool: 'Edit' }, (_, e) => {
    const originalFile = d.file!
    d.file = originalFile.replace(e.old_string, e.new_string)
    return { result: { filePath: e.file_path, originalFile, oldString: e.old_string, newString: e.new_string,
      structuredPatch: [], userModified: false, replaceAll: false } }
  })
  return (old_string: string, new_string: string) =>
    $.tool.call({ tool: 'Edit', file_path: note, old_string, new_string, tool_use_id: 'edit-' + ++calls })
}

async function completeCard($: Engine, d: ReturnType<typeof engine>, line = 'Changed') {
  await d.clock.settle()
  await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
  d.file = (d.file || heading) + '\n' + line
  await finish($, verified())
  await d.clock.settle()
}

test('Kart metni ve gizli talimat', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(300000)
  await command($, 'stopover-compact', 'son test')
  await d.clock.settle()
  expect(d.prompts).toEqual(['Stopover: önce not alınıyor, sonra sohbet özetlenecek.'])
  expect(d.file).toBe('')
  const p = await $.prompt.submit({ text: d.prompts[0]!, origin: plugin, wait: false, context: ['old'] })
  expect(p.context?.[0]).toBe('old')
  expect(p.context?.[1]).toContain('Measured now: context 300000 tokens, threshold 250000.')
  expect(p.context?.[1]).toContain('Update an existing section in place.')
  expect(p.context?.[1]).toContain('Unless the project protocol says otherwise, put a new section immediately before the first `## ` heading in the file.')
  expect(p.context?.[1]).toContain('If there is no `## ` heading, append it to the end of the file.')
  expect(p.context?.[1]).toContain('Keep in focus: son test')
  expect(p.context?.[1]).toContain(note)
  expect(p.context?.[1]).toContain('STOPOVER-CARD-READY')
  await completeCard($, d, '1.2M')
  expect(d.records().map(r => r.result)).toEqual(['started', 'card:numbers-mismatch', 'compacted:summarizer'])
  expect(d.compacts[0]?.instructions).toContain(SUMMARY)
})

for (const compactAt of [250000, 400000]) {
  test('SDK şeridi, durum ve kart özet penceresini kullanır / ' + compactAt,
    { options: { compactAt } }, async ($, on) => {
      const d = engine(on, $)
      d.breakdown = summary
      d.measure(240000)
      await start($, false)
      expect((await command($, 'stopover')).text).toContain('/ 240K')
      const ui = await $.ui.mount(site)
      expect(await shown(ui)).toContain('/ 240K')
      await ui.unmount()
      await command($, 'stopover-compact')
      await d.clock.settle()
      expect(d.contexts[0]?.[0]).toContain('threshold 240000.')
      expect(d.breakdownCalls).toBe(1)
    })
}

test('Özet penceresi okunamazsa model sınırı geçerli kalır', async ($, on) => {
  const d = engine(on, $)
  d.breakdownError = true
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  expect(d.breakdownCalls).toBe(1)
})

test('Durum sorguları özet penceresini bir dakika paylaşır', async ($, on) => {
  const d = engine(on, $)
  d.breakdown = summary
  await start($)
  expect(d.breakdownCalls).toBe(1)
  d.measure(327000)
  d.breakdown = undefined
  await d.clock.advance(MINUTE - 1)
  expect((await command($, 'stopover')).text).toContain('/ 240K')
  await command($, 'stopover')
  expect(d.breakdownCalls).toBe(1)
  await d.clock.advance(1)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  expect(d.breakdownCalls).toBe(2)
})

test('Başlangıçta okunamayan özet penceresi otuz saniye sonra yeniden okunur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  d.breakdown = summary
  await d.clock.advance(29_999)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  await d.clock.advance(1)
  expect((await command($, 'stopover')).text).toContain('/ 240K')
})

test('Oturum başlangıcı ve her başarılı özet pencereyi yeniler', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.breakdown = summary
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 240K')
  d.breakdown = { ...summary, autoCompactThreshold: 260000 }
  await $.session.compact({ trigger: 'auto', messages })
  expect((await command($, 'stopover')).text).toContain('/ 200K')
  await d.clock.advance(1)
  d.breakdown = undefined
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  expect(d.breakdownCalls).toBe(4)
})

test('Relay açıkken motor aynı talimatla özetler', withRelay, async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect(d.compacts).toHaveLength(1)
  expect(d.compacts[0]?.instructions).toContain(SUMMARY)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
})

test('Relay talimatının çıkarıldığını bildirirse tek açık yedek gönderilir', withRelay, async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  d.stripContext = true
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  expect(d.contexts[0]).toHaveLength(1)
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await finish($)
  await d.clock.settle()
  expect(d.prompts[1]).toContain('STOPOVER-CARD-READY')
  expect(d.contexts[1]).toBeUndefined()
  await completeCard($, d)
  expect(d.records().map(r => r.result)).toEqual(['started', 'card:inline', 'compacted:summarizer'])
})

for (const trigger of ['auto', 'precompute', 'manual'] as const) {
  test('Motorun özeti değişmez / ' + trigger, async ($, on) => {
    const d = engine(on, $)
    await start($)
    const input = { trigger, messages, instructions: 'exact' }
    const result = await $.session.compact(input)
    expect(result).toEqual(d.result)
    expect(d.compacts).toHaveLength(1)
    expect(d.compacts[0]).toEqual({ ...input, caller: d.compacts[0]!.caller })
    if (trigger === 'precompute') {
      expect(d.disk.size).toBe(0)
      expect((await send($, 'next')).context).toBeUndefined()
    } else {
      const path = [...d.disk.keys()].find(path => path.startsWith(root + 'snapshots/' + id + '/'))!
      expect(d.disk.get(path)).toContain('keep this')
      await $.prompt.submit({ text: 'event', wait: false, origin: { kind: 'task-notification' }, isMeta: true })
      expect((await send($, 'next')).context).toEqual(['This session was compacted. Snapshot: ' + path +
        '. Handoff note: ' + note + '. Full transcript: ' + d.transcript + '. Read them before guessing a missing detail.'])
      expect((await send($, 'again')).context).toBeUndefined()
    }
    expect(d.toasts).toEqual(trigger === 'auto' ? ['Claude Code sohbeti otomatik özetledi (300K → 30K). Yedek kopya alındı.'] : [])
  })
}

test('Relay yoksa ve kanca atlanırsa tek açık yedek', async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.skipHook = true
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await finish($, 'No instructions')
  await d.clock.settle()
  expect(d.records().at(-1)?.result).toBe('card:inline')
  expect(d.prompts[1]).toContain('STOPOVER-CARD-READY')
  await completeCard($, d)
  expect(d.compacts).toHaveLength(1)
  expect(d.records().map(r => r.result)).toEqual(['started', 'card:inline', 'compacted:summarizer'])
})

for (const language of ['tr', 'en'] as const) {
  test('Devir notu yalnız yeni oturumun ilk kullanıcı mesajına eklenir / ' + language, { options: { language } }, async ($, on) => {
    const d = engine(on, $)
    d.clearAt = 2
    d.measure(270000)
    await start($)
    d.file = '## Other\nUnrelated'
    await command($, 'stopover-handoff')
    await d.clock.settle()
    const text = language === 'en' ? 'Stopover: saving a note first, then starting a fresh session.' : 'Stopover: önce not alınıyor, sonra yeni oturum açılacak.'
    expect(d.prompts).toEqual([text])
    const result = await $.prompt.submit({ text, origin: plugin, wait: false })
    expect(result.context?.[0]).toContain('closing protocol')
    expect(result.context?.[0]).toContain('STOPOVER-HANDOFF-READY')
    await $.turn.start({ text, turnId: 't1' })
    d.file = heading + '\nDecision\n## Other\nUnrelated'
    await finish($, handedOff)
    await d.clock.advance(4000)
    expect(d.clears).toEqual([0, 500])
    expect(d.records().map(r => r.result)).toEqual(['started'])
    await start($)
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect(d.records().at(-1).result).toBe('cleared')
    d.drop = true
    expect((await send($, 'blocked')).drop).toBe('blocked')
    d.drop = false
    await $.prompt.submit({ text: 'event', wait: false, isMeta: true, origin: { kind: 'task-notification' } })
    const first = await $.prompt.submit({ text: 'next', wait: false, origin, context: ['before'] })
    expect(first.context).toEqual(['before', 'Handoff note: ' + note + '\n' + heading + '\nDecision'])
    expect((await send($, 'again')).context).toBeUndefined()
  })
}

for (const action of ['stopover-compact', 'stopover-handoff']) {
  for (const cause of ['aynı', 'yinelenen', 'başka bölüm', 'okunamadı', 'işaret', 'taslak', 'kesinti', 'yanlış tur', 'oturum', 'mesaj']) {
    test(action + ' doğrulama veya oturum hatasında durur / ' + cause, async ($, on) => {
      const d = engine(on, $)
      d.measure(270000)
      d.file = heading + '\nOld'
      await start($)
      await command($, action)
      await d.clock.settle()
      const text = d.prompts[0]!
      await $.prompt.submit({ text, origin: plugin, wait: false })
      await $.turn.start({ text, turnId: cause === 'yanlış tur' ? 't2' : 't1' })
      if (cause === 'yinelenen') d.file += '\n' + heading + '\nNew'
      else if (cause === 'başka bölüm') d.file += '\n## Other\nNew'
      else if (cause !== 'aynı') d.file += '\nNew'
      if (cause === 'okunamadı') d.readError = true
      if (cause === 'taslak') d.draft = 'draft'
      if (cause === 'oturum') d.id = 'changed'
      if (cause === 'mesaj') await send($, 'wait')
      const answer = action === 'stopover-compact' ? verified() : handedOff
      if (cause === 'kesinti') {
        await $.turn.complete({ answer, turnId: 't1', durationMs: 100, isAborted: true, reason: 'aborted' })
      } else await finish($, cause === 'işaret' ? answer + '\nMore' : answer)
      await d.clock.advance(4000)
      expect(d.compacts).toEqual([])
      expect(d.clears).toEqual([])
      expect(d.prompts).toHaveLength(cause === 'mesaj' ? 3 : 2)
      expect(d.records()).toHaveLength(2)
      expect(d.records()[0].result).toBe('started')
      expect(/^(failed|skipped):/.test(d.records()[1].result)).toBe(true)
    })
  }
}

test('Özel yol, dilin İngilizceye düşmesi ve yalnız eşleşen istem', { options: { handoffFile: '/notes/custom.md' } }, async ($, on) => {
  const d = engine(on, $)
  d.language = '{bad'
  d.measure(260000)
  await start($)
  expect(d.commands).toEqual(['stopover', 'stopover-compact', 'stopover-handoff', 'stopover-note'])
  await command($, 'stopover-compact')
  await d.clock.settle()
  const text = 'Stopover: saving a note first, then compacting.'
  expect(d.prompts).toEqual([text])
  expect((await $.prompt.submit({ text, origin: { ...plugin, name: 'other' }, wait: false })).context).toBeUndefined()
  expect((await $.prompt.submit({ text: text + 'x', origin: plugin, wait: false })).context).toBeUndefined()
  const match = await $.prompt.submit({ text, origin: plugin, wait: false })
  expect(match.context?.[0]).toContain('/notes/custom.md')
  expect(d.file).toBeUndefined()
})

test('Always eşik altında bağlamı ve yalnız Ayarlar düğmesini gösterir', { options: { meter: 'always', language: 'tr' } }, async ($, on) => {
  const d = engine(on, $)
  d.breakdown = summary
  await start($)
  d.measure(45000)
  await d.clock.advance(2 * MINUTE)
  const ui = await $.ui.mount(site)
  expect(await shown(ui)).toBe('Bağlam 45K / 240K')
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
  await ui.unmount()
})

for (const surface of ['desktop', 'terminal', 'mobile'] as const) {
  test('Ayarlar paneli açılır ve kapanır / ' + surface, { options: { meter: 'always' } }, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(45000)
    const ui = await $.ui.mount({ ...panel, surface })
    expect((await ui.find({ key: 'settings' }))?.text).toBe('Ayarlar')
    await ui.press({ key: 'settings' })
    expect((await ui.find({ type: 'Text', text: 'Uyarı' }))?.props.dimColor).toBe(true)
    expect((await ui.find({ type: 'Text', text: 'Mod' }))?.props.dimColor).toBe(true)
    for (const text of ['150K', '250K', '400K', '600K', 'Sadece not al', 'Manuel', 'Otomatik']) {
      expect(await ui.find({ type: 'Button', text })).toBeDefined()
    }
    expect(await ui.findAll({ type: 'Button' })).toHaveLength(8)
    expect((await ui.find({ key: 'threshold-250000' }))?.props.variant).toBe('primary')
    await ui.press({ key: 'settings' })
    expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
    await ui.unmount()
  })
}

for (const maxRows of [1, 2, 3, 4]) {
  test('Panel satır sınırına uyar / ' + maxRows, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(288000)
    d.disk.set(logPath, [
      ['manual', 'compacted'], ['official', 'compacted'], ['auto', 'compacted:summarizer'],
      ['handoff', 'cleared'], ['manual', 'card:inline'], ['manual', 'unknown-code'],
    ].map(([kind, result]) => JSON.stringify({
      at: '2026-12-17T01:30:00Z', kind, result, tokensBefore: 288000, tokensAfter: 44000,
    })).join('\n'))
    const ui = await $.ui.mount({ ...site, props: { ...site.props, maxRows } })
    await ui.press({ key: 'settings' })
    expect(!!await ui.find({ key: 'threshold-600000' })).toBe(maxRows >= 2)
    expect(!!await ui.find({ key: 'note' })).toBe(maxRows >= 2)
    expect(!!await ui.find({ key: 'auto' })).toBe(maxRows >= 3)
    const text = await shown(ui)
    for (const result of ['not + özet', 'card:inline', 'unknown-code']) expect(text).not.toContain(result)
    const time = new Date('2026-12-17T01:30:00Z').toTimeString().slice(0, 5)
    for (const result of ['not + yeni oturum', 'oto özet']) {
      expect(text.includes(time + ' ' + result + ' 288K → 44K')).toBe(maxRows >= 4)
    }
    expect(text.includes('Geçmiş ' + time + ' not + yeni oturum')).toBe(maxRows >= 4)
    const details = (await command($, 'stopover')).text
    expect(details).toContain('Claude Code otomatik özetledi 288K → 44K')
    expect(details).toContain('card:inline')
    await ui.unmount()
  })
}

for (const surface of ['mobile', 'vscode', 'terminal'] as const) {
  test('Dar panel satırları öncelik sırasıyla açar / ' + surface, async ($, on) => {
    const d = engine(on, $)
    d.measure(300000)
    d.disk.set(logPath, JSON.stringify({ at: 0, kind: 'note', result: 'saved:note' }))
    const props = { ...site.props, maxRows: 2, bodyColumns: surface === 'terminal' ? 50 : 110 }
    const ui = await $.ui.mount({ ...site, surface, props })
    await ui.press({ key: 'settings' })
    for (const maxRows of [2, 3, 4, 5]) {
      await ui.redraw({ ...props, maxRows })
      expect(await ui.find({ key: 'threshold-600000' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Uyarı' })).toBeDefined()
      expect(!!await ui.find({ key: 'note' })).toBe(maxRows >= 3)
      expect(!!await ui.find({ key: 'manual' })).toBe(maxRows >= 4)
      expect((await shown(ui)).includes('not alındı')).toBe(maxRows >= 5)
    }
    await ui.unmount()
  })
}

test('Son işlemler otuz saniye önbellekte kalır, yeni kayıt hemen görünür', async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  await start($)
  d.disk.set(logPath, JSON.stringify({ at: 0, kind: 'manual', result: 'skipped:busy' }))
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  expect(await shown(ui)).toContain('yapılmadı')
  d.disk.set(logPath, JSON.stringify({ at: 1, kind: 'note', result: 'failed:card' }))
  await d.clock.advance(29_999)
  await ui.redraw()
  expect(await shown(ui)).toContain('yapılmadı')
  expect(d.logReads).toBe(1)
  await d.clock.advance(1)
  await ui.redraw()
  expect(await shown(ui)).toContain('not alınamadı')
  expect(d.logReads).toBe(2)
  await ui.press({ key: 'note' })
  await completeCard($, d)
  expect(await shown(ui)).toContain('not alındı')
  await ui.unmount()
})

test('İlk araç çağrısı session.start olmadan başlatır, çizim ve komut kaydı yinelemez', async ($, on) => {
  const d = engine(on, $)
  bash(on)
  d.measure(300000)
  expect((await tool($)).deny).toBeUndefined()
  expect(d.commands).toHaveLength(4)
  const ui = await $.ui.mount(panel)
  expect((await ui.find({ key: 'settings' }))?.text).toBe('Ayarlar')
  expect((await command($, 'stopover')).text).toContain('Bağlam 300K / 250K')
  expect(d.commands).toHaveLength(4)
  await ui.unmount()
})

test('Bash bildirimi kabuğu çizimden sonra bir kez düşürür', async ($, on) => {
  const d = engine(on, $)
  bash(on)
  await start($)
  d.measure(260000)
  for (const key of ['a', 'b']) {
    await $.tool.call({ tool: 'Bash', command: 'pwd', run_in_background: true, tool_use_id: key })
  }
  d.measure(400000)
  const props = { text: 'done', origin: { kind: 'task-notification' } as const, isExpanded: false,
    task: { id: 'shell1', status: 'completed' } }
  const ui = await $.ui.mount({ ...site, component: 'UserMessage', props })
  await d.clock.settle()
  await ui.redraw()
  await d.clock.settle()
  expect((await command($, 'stopover-handoff')).text).toContain('Arka planda bir komut')
  await ui.redraw({ ...props, task: { ...props.task, id: 'shell2' } })
  await d.clock.settle()
  await command($, 'stopover-handoff')
  await d.clock.settle()
  expect(d.prompts).toHaveLength(1)
  await ui.unmount()
})

// The test kit has no reload event. Swap the registered hooks over one host state.
test('Eşik kaydında yeniden kayıt kabuğu, paneli ve Türkçe bildirimi korur', async () => {
  const values = new Map<string, { value: unknown; version: number }>()
  const get = ({ key, id }: StateAddress) => values.get(key + id) ?? { value: undefined, version: 0 }
  const toasts: string[] = []
  const commands: string[] = []
  type Button = { key: string; variant: string; label: string; onPress: () => Promise<void> }
  const buttons = new Map<string, Button>()
  const timers: { ms: number; run: () => Promise<void> }[] = []
  let unloaded = false
  let compactAt = 250000
  const host = {
    state: {
      get: (ref: StateAddress) => {
        if (unloaded) throw Error('unloaded')
        return get(ref)
      },
      set(ref: StateAddress, value: unknown, options: { ifVersion: number; lasts?: string }) {
        if (ref.key === 'live') expect(options.lasts).toBeUndefined()
        const current = get(ref).version
        if (options.ifVersion !== current) return { isSet: false, version: current }
        values.set(ref.key + ref.id, { value, version: current + 1 })
        return { isSet: true, version: current + 1 }
      },
    },
    session: { id: () => id, usage: () => ({
      context: { tokens: 400000, window: 1000000 }, promptCache: { ttl: '1h', isWarm: true, expiresAt: 60 * MINUTE },
    }) },
    clock: { now: () => 0, after: (ms: number, run: () => Promise<void>) => {
      timers.push({ ms, run })
      return { cancel() {} }
    } },
    env: { get: () => '/home/test' },
    fs: { read: () => '{"language":"tr"}', exists: () => false },
    command: { register: ({ name }: { name: string }) => commands.push(name) },
    config: {
      list: () => [{ key: 'stopover.compactAt', provider: { plugin: 'stopover@stopover' } }],
      set: ({ value }: { value: number }) => { compactAt = value; unloaded = true; return { value } },
    },
    ui: {
      resolve: () => ({ Box: 'Box', Text: 'Text', Button: (props: Button) => {
        buttons.set(props.key, props)
        return null
      } }),
      toast: (text: string) => toasts.push(text),
      log: (text: string) => { throw Error(text) },
    },
  } as unknown as EngineInterface
  function activate() {
    unloaded = false
    type Handler = ($: EngineInterface, event: unknown, next: () => object) => Promise<{ deny?: string }>
    const hooks = new Map<string, Handler>()
    const collect = (name: string, match: Handler | { component?: string }, handler?: Handler) => {
      if (typeof match === 'function') hooks.set(name, match)
      else if (match.component === 'AbovePrompt') hooks.set(name, handler!)
      return { catch() {} }
    }
    registerStopover(collect as unknown as On, { compactAt })
    return (name: string, event: unknown) => hooks.get(name)!(host, event, () => ({}))
  }
  const first = activate()
  await first('session.start', {})
  await first('turn.complete', { reason: 'answer', turnId: 't1' })
  await first('classic.Stop', { session_id: id, background_tasks: [{ type: 'shell', id: 'b1' }] })
  await first('ui.render', panel)
  await buttons.get('settings')!.onPress()
  await first('ui.render', panel)
  await buttons.get('threshold-150000')!.onPress()
  expect(toasts).toEqual([])
  buttons.clear()
  timers.length = 0
  const second = activate()
  await second('ui.render', panel)
  for (const timer of timers) if (timer.ms === 0) await timer.run()
  expect(buttons.get('settings')?.label).toBe('Ayarlar')
  expect(buttons.get('threshold-150000')?.variant).toBe('primary')
  expect([...values.values()].some(v => (v.value as { shells?: string[] })?.shells?.includes('b1'))).toBe(true)
  await second('ui.render', panel)
  expect(commands).toHaveLength(8)
  expect(toasts).toEqual(['Bağlam 150K olunca uyaracağım (tüm oturumlar)'])
})

test('Panel listelenen anahtarla eşiği kaydeder', { options: { meter: 'always' } }, async ($, on) => {
  const d = engine(on, $)
  const writes = config(on)
  await start($)
  d.measure(300000)
  await finish($)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  await ui.press({ key: 'threshold-400000' })
  expect(writes).toEqual([{ key: 'stopover.compactAt', value: 400000 }])
  expect(d.toasts).toContain('Bağlam 400K olunca uyaracağım (tüm oturumlar)')
  expect((await command($, 'stopover')).text).toContain('/ 400K')
  expect((await ui.find({ key: 'threshold-400000' }))?.props.variant).toBe('primary')
  await ui.unmount()
  await d.clock.advance(50 * MINUTE)
  expect(d.prompts).toEqual([])
})

test('Panel pencereyi aşan eşiği ve reddedilen ayarı uygulamaz', async ($, on) => {
  const d = engine(on, $)
  const writes = config(on, 'Kilitli')
  d.breakdown = summary
  await start($)
  d.measure(300000)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  expect((await ui.find({ key: 'threshold-400000' }))?.props.dimColor).toBe(true)
  await ui.press({ key: 'threshold-400000' })
  expect(writes).toEqual([])
  expect(d.toasts).toContain('Bu model en fazla 240K alıyor')
  await ui.press({ key: 'threshold-150000' })
  expect(writes).toHaveLength(1)
  expect(d.toasts).toContain('Kilitli')
  expect((await command($, 'stopover')).text).toContain('/ 240K')
  await ui.unmount()
})

test('Yeni eşik bağlamı aşsa da panel kayıt sonrasında açık kalır', async ($, on) => {
  const d = engine(on, $)
  config(on)
  d.measure(300000)
  await start($)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  await ui.press({ key: 'threshold-400000' })
  expect((await ui.find({ key: 'threshold-400000' }))?.props.variant).toBe('primary')
  await start($)
  await ui.redraw()
  expect(d.toasts).toEqual(['Bağlam 400K olunca uyaracağım (tüm oturumlar)'])
  await ui.press({ key: 'settings' })
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  await ui.unmount()
})

for (const from of ['panel', 'command']) {
  test('Sadece not al kartı doğrular / ' + from, withRelay, async ($, on) => {
    const d = engine(on, $)
    const changes = sessionChanges(on)
    await start($)
    d.measure(300000)
    const ui = await $.ui.mount(panel)
    await ui.press({ key: 'settings' })
    if (from === 'panel') await ui.press({ key: 'note' })
    else await command($, 'stopover-note')
    await completeCard($, d)
    expect(d.prompts).toEqual(['Stopover: oturum notu alınıyor.'])
    expect(d.contexts[0]?.[0]).toContain('STOPOVER-CARD-READY')
    expect(/handoff|closing|compact/i.test(d.contexts[0]?.[0] ?? '')).toBe(false)
    expect(changes.at(-1)?.cardKey).toBe('abcd1234')
    expect(d.range).toEqual([])
    expect(d.compacts).toEqual([])
    expect(d.clears).toEqual([])
    expect(d.records().map(r => [r.kind, r.result])).toEqual([['note', 'started'], ['note', 'saved:note']])
    expect(d.toasts).toContain('Not alındı, sohbet olduğu gibi duruyor.')
    expect(await shown(ui)).toContain('not alındı')
    await ui.unmount()
  })
}

test('Kabuk varken not yazılır, doğrulamadan sonra meşgul oturum ve taslak kaydı engellemez', async ($, on) => {
  const d = engine(on, $)
  const changes = sessionChanges(on)
  on('classic.Stop', () => ({}))
  await start($)
  d.measure(300000)
  const shell = { id: 'b1', type: 'shell', status: 'running', description: 'test' }
  await $.classic.Stop({ session_id: id, stop_hook_active: false, background_tasks: [shell] })
  await command($, 'stopover-note')
  await d.clock.settle()
  expect(d.prompts).toHaveLength(1)
  d.status = 'busy'
  d.draft = 'devam'
  await completeCard($, d)
  expect(changes.at(-1)?.cardKey).toBe('abcd1234')
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note'])
  expect((await command($, 'stopover-compact')).text).toContain('Arka planda bir komut')
  expect(d.compacts).toEqual([])
  expect(d.clears).toEqual([])
})

test('Not işi değişmeyen kartı kabul etmez', async ($, on) => {
  const d = engine(on, $)
  d.measure(350000)
  await start($)
  await command($, 'stopover-note')
  await completeCard($, d)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note', 'started', 'failed:card'])
  expect(d.compacts).toEqual([])
  expect(d.clears).toEqual([])
})

test('Varsayılan ayar eşik altında şeridi gizler', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(45000)
  const ui = await $.ui.mount(site)
  expect(await shown(ui)).toBe('')
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(0)
  await ui.unmount()
})

test('Always eşik üstünde düğmeleri, vazgeçince sade satırı gösterir', { options: { meter: 'always', language: 'en' } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(270000)
  const ui = await $.ui.mount(site)
  expect(await shown(ui)).toBe('Context 270K / 250K · past the alert limit')
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(4)
  for (const [key, label] of Object.entries({ compact: 'Compact & continue', handoff: 'Start fresh', dismiss: 'Hide', settings: 'Settings' })) {
    expect((await ui.find({ type: 'Button', key }))?.text).toBe(label)
  }
  await ui.press({ key: 'dismiss' })
  expect(await shown(ui)).toBe('Context 270K / 250K · past the alert limit')
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(1)
  await ui.unmount()
})

for (const surface of ['desktop', 'terminal', 'vscode'] as const) {
  test('Şerit soğuk önbellekte aynı düğmeleri gösterir / ' + surface, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(270000)
    await finish($)
    const ui = await $.ui.mount({ ...site, surface })
    expect(await shown(ui)).toBe('Bağlam 270K / 250K · uyarı sınırı geçildi')
    expect(await ui.findAll({ type: 'Button' })).toHaveLength(4)
    await ui.press({ key: 'dismiss' })
    expect(await shown(ui)).toBe('')
    await d.clock.advance(60 * MINUTE)
    await ui.redraw()
    expect(d.prompts).toEqual([])
    expect(await shown(ui)).toBe('')
    d.measure(240000)
    await ui.redraw()
    d.u.context.tokens = 270000
    d.u.promptCache!.isWarm = false
    await ui.redraw()
    expect(await shown(ui)).toBe('Bağlam 270K / 250K · uyarı sınırı geçildi')
    expect(await ui.findAll({ type: 'Button' })).toHaveLength(4)
    await ui.unmount()
  })
}

test('Normal mesaj gizler ve eşik yeniden aşılınca şerit açılır', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(250000)
  const ui = await $.ui.mount(site)
  await send($, 'devam')
  await finish($)
  expect(await shown(ui)).toBe('')
  d.measure(249999)
  await finish($)
  await ui.redraw()
  d.measure(350000)
  await finish($)
  await ui.redraw()
  expect(await shown(ui)).toContain('350K')
  await ui.press({ key: 'compact' })
  await completeCard($, d)
  expect(d.compacts).toHaveLength(1)
  await ui.unmount()
})

test('Sürüm çakışmasını tekrar dener, günlük 2000 satır ve durum son 5 satırla sınırlı', async ($, on) => {
  const d = engine(on, $)
  d.conflicts = 4
  d.disk.set(logPath, Array.from({ length: 2000 }, (_, i) => JSON.stringify({
    at: new Date(i * MINUTE).toISOString(), kind: 'manual', result: 'compacted',
    tokensBefore: (i % 100) * 1000, tokensAfter: 1000,
  })).join('\n') + '\n')
  await start($)
  await $.session.compact({ trigger: 'manual', messages })
  expect(d.logTries).toBe(5)
  expect(d.records()).toHaveLength(2000)
  expect(d.records()[0].at).toBe(new Date(MINUTE).toISOString())
  const report = (await command($, 'stopover')).text
  expect(report).not.toContain('özetlendi 95K → 1K')
  for (const n of [96, 97, 98, 99]) expect(report).toContain('özetlendi ' + n + 'K → 1K')
  expect(report).toContain('Claude Code otomatik özetledi 300K → 30K')
})

for (const [status, desktop] of [
  ['busy', false], ['waiting', false], ['idle', false], [undefined, false], ['idle', true], ['busy', true],
] as const) {
  test('Masaüstü yedek yolu / ' + status + (desktop ? ' / bilinen hata' : ' / farklı hata'), async ($, on) => {
    const d = engine(on, $)
    d.measure(270000)
    d.file = heading
    let mark = ''
    on('command.run', { command: 'compact' }, (_, e) => {
      mark = e.args
      return {}
    })
    d.onCompact = async () => {
      d.status = status
      throw Error(desktop ? 'compaction here runs inside a turn' : 'Desktop compaction unavailable')
    }
    await start($)
    await command($, 'stopover-compact')
    await completeCard($, d)
    if (status === 'idle') {
      expect(mark).toContain('stopover-')
      await $.session.compact({ trigger: 'manual', messages, instructions: mark })
      expect(d.compacts.at(-1)?.instructions).toContain('keep this')
      expect(d.records()).toHaveLength(2)
      expect(d.records().at(-1)).toMatchObject({ kind: 'manual', result: 'compacted:summarizer' })
    } else {
      expect(mark).toBe('')
      expect(d.records().at(-1).result).toBe('failed:compact')
    }
  })
}


for (const cause of ['boş', 'yazma', 'geri okuma', 'kart sırasında değişti']) {
  test('Görüntü hatası yalnız Stopover özetini engeller / ' + cause, async ($, on) => {
    const d = engine(on, $)
    d.measure(270000)
    d.writeError = cause === 'yazma'
    d.corrupt = cause === 'geri okuma'
    if (cause === 'boş') d.source = 'bad\n{}'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    if (cause === 'kart sırasında değişti') {
      d.corrupt = true
      await completeCard($, d)
    }
    expect(d.compacts).toEqual([])
    expect(d.records().at(-1).result).toBe('failed:snapshot')
    expect(await $.session.compact({ trigger: 'auto', messages })).toEqual(d.result)
    expect(d.compacts).toHaveLength(1)
    expect(d.compacts[0]?.instructions).toBeUndefined()
  })
}

test('Atlanan ve alt ajan özetleri görüntü yazmaz', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages, agentId: 'other' })
  d.result = { skip: 'busy' }
  expect(await $.session.compact({ trigger: 'manual', messages })).toEqual(d.result)
  expect(d.disk.size).toBe(0)
})

test('Son 4 MiB okunur, kart dışındaki metin özetleyiciye gitmez', async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  const size = 4 * 1024 * 1024
  d.source = 'x'.repeat(size + 5) + '\n' + d.source
  d.file = '## Other\nUnrelated\n'
  await start($)
  await command($, 'stopover-compact', 'focus')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file += '\n' + heading + '\nDecision\n'
  await finish($, verified())
  await d.clock.settle()
  expect(d.range).toEqual([d.source.length - size + 64, size - 64])
  const prompt = d.compacts[0]?.instructions
  expect(prompt).toContain('focus\n\n' + SUMMARY)
  expect(prompt).toContain('Decision')
  expect(prompt).toContain('keep this')
  expect(prompt).toContain(d.transcript)
  expect(prompt).not.toContain('Unrelated')
})

test('Devir yeniden denenirken değişen kart temizlemeyi durdurur', async ($, on) => {
  const d = engine(on, $)
  d.clearAt = 2
  await start($)
  await command($, 'stopover-handoff')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file = heading + '\nDecision'
  await finish($, handedOff)
  await d.clock.settle()
  d.file += '\nEdited elsewhere'
  await d.clock.advance(4000)
  expect(d.clears).toEqual([0])
  expect((await send($, 'next')).context).toBeUndefined()
})

for (const kind of ['compact', 'handoff']) {
  test('Edit başka bölümü değiştirince tek satır uyarı verilir / ' + kind, async ($, on) => {
    const d = engine(on, $)
    const edit = noteEditor(on, $, d)
    d.measure(270000)
    d.file = heading + '\nOld\n## Other\nKeep'
    await start($)
    await command($, 'stopover-' + kind)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await edit('Old\n## Other\nKeep', 'New\n## Other\nChanged')
    await finish($, kind === 'compact' ? verified() : handedOff)
    await d.clock.settle()
    expect(d.records().at(-1).result).toBe('failed:card-others-changed')
    expect(d.toasts).toEqual(['Not alınamadı, sohbete dokunulmadı.'])
    expect(d.compacts).toEqual([])
    expect(d.clears).toEqual([])
  })
}

test('Mevcut yabancı ilk bölümle özet yapılmaz', async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  const foreign = '## Başka · foreign'
  d.file = foreign + '\nOld'
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file += '\nNew'
  await finish($, verified(foreign))
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('failed:card-owner')
  expect(d.compacts).toEqual([])
})

test('Motor transcripti değiştirmeden önce görüntü alınır', async ($, on) => {
  const d = engine(on, $)
  d.replaceTranscript = true
  await start($)
  await $.session.compact({ trigger: 'precompute', messages })
  expect(d.range).toEqual([])
  d.source = JSON.stringify({ type: 'user', origin, message: { content: 'before compact' } })
  await $.session.compact({ trigger: 'auto', messages })
  expect(d.source).toContain('after compact')
  const snapshot = [...d.disk.keys()].find(path => path.includes('/snapshots/'))!
  expect(d.disk.get(snapshot)).toContain('before compact')
  expect(d.disk.get(snapshot)).not.toContain('after compact')
})

for (const kind of ['sdk', 'task-notification', 'peer-send-message'] as const) {
  test(`/stopover-handoff kaynağı ${kind}`, async ($, on) => {
    const d = engine(on, $)
    await start($)
    const r = await $.command.run({ command: 'stopover-handoff', args: '', origin: { kind }, presentation: { isFullscreen: false, columns: 100 } })
    await d.clock.settle()
    if (kind === 'sdk') expect(d.prompts.length).toBe(1)
    else { expect(r.text).toContain('İşlem iptal edildi.'); expect(d.prompts).toEqual([]) }
  })
}

async function finishHandoff($: Engine, d: ReturnType<typeof engine>, age = 0) {
  await start($)
  await command($, 'stopover-handoff')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file = heading + '\nDecision'
  if (age) await d.clock.advance(age)
  await finish($, handedOff)
  await d.clock.settle()
  expect(d.clears).toEqual([age])
}

for (const reason of ['clear', 'resume'] as const) {
  test('Oturum kapanınca yalnız geçerli devir bağlanır / ' + reason, async ($, on) => {
    const d = engine(on, $)
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    await finishHandoff($, d)
    await $.session.end({ reason, sessionId: id, resume: { id } })
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    await d.clock.advance(3 * MINUTE)
    expect(d.records().map(r => r.result)).toEqual(['started', reason === 'clear' ? 'cleared' : 'skipped:session-changed'])
  })
}

test('SessionStart gelmeyen devir bir kez zaman aşımına uğrar', async ($, on) => {
  const d = engine(on, $)
  await finishHandoff($, d)
  await d.clock.advance(2 * MINUTE + 1)
  await $.classic.SessionStart({ source: 'clear', session_id: d.id })
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:handoff-not-cleared'])
  expect((await send($, 'devam')).context).toBeUndefined()
})

test('İptalden sonraki ikinci /clear eski notu taşımaz', async ($, on) => {
  const d = engine(on, $)
  d.clearAt = 2
  await finishHandoff($, d)
  await send($, 'dur')
  await command($, 'clear')
  expect(d.clears).toHaveLength(2)
  await $.classic.SessionStart({ source: 'clear', session_id: d.id })
  expect((await send($, 'devam')).context).toBeUndefined()
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:user-turn'])
})

test('Devir notu SessionStart olayının kimliğine bağlanır', async ($, on) => {
  const d = engine(on, $)
  d.clearAt = 2
  await finishHandoff($, d)
  const target = 'event-session'
  await $.classic.SessionStart({ source: 'clear', session_id: target })
  await d.clock.advance(1000)
  expect(d.clears).toEqual([0])
  expect((await send($, 'etkin')).context).toBeUndefined()
  d.id = target
  expect((await send($, 'devam')).context).toEqual(['Handoff note: ' + note + '\n' + heading + '\nDecision'])
})

for (const source of ['resume', 'startup', 'clear'] as const) {
  test('Farklı başlangıç veya süresi geçmiş devir bağlanmaz / ' + source, async ($, on) => {
    const d = engine(on, $)
    await finishHandoff($, d, source === 'clear' ? 2 * MINUTE + 1 : 0)
    await $.classic.SessionStart({ source, session_id: d.id })
    expect(d.records().map(row => row.result)).toEqual(['started', 'skipped:handoff-not-cleared'])
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect((await send($, 'next')).context).toBeUndefined()
  })
}

test('İptalden sonra geciken özet ikinci sonuç yazmaz', withRelay, async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  await start($)
  let result: SessionCompactResult | undefined
  d.onCompact = async e => {
    await send($, 'dur')
    result = await $.session.compact({ trigger: 'plugin', messages, instructions: e.instructions })
    return result
  }
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect(result).toEqual(d.result)
  expect(d.compacts).toHaveLength(1)
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:user-turn'])
  expect(d.toasts).toEqual([])
})

test('Alt kanca bağlamı çıkarırsa açık yedek çalışır', async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  d.stripContext = true
  const text = d.prompts[0]!
  expect((await $.prompt.submit({ text, origin: plugin, wait: false })).context).toBeUndefined()
  await $.turn.start({ text, turnId: 't1' })
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('card:inline')
  expect(d.prompts.at(-1)).toContain('STOPOVER-CARD-READY')
})

for (const action of ['stopover-compact', 'stopover-handoff']) {
  test('Enter sonrasında geciken kart istemi düşer / ' + action, async ($, on) => {
    const d = engine(on, $)
    d.measure(270000)
    await start($)
    await command($, action)
    await d.clock.settle()
    const text = d.prompts[0]!
    await send($, 'dur')
    expect((await $.prompt.submit({ text, origin: plugin, wait: false })).drop).toBeDefined()
    expect(d.prompts).toEqual([text, 'dur'])
    expect((await $.prompt.submit({ text, origin, wait: false })).drop).toBeUndefined()
  })
}

test('Varsayılan not yolu güvenli ve çalışma dizinine özgüdür', async ($, on) => {
  const d = engine(on, $)
  await start($)
  const path = async (cwd: string) => {
    d.cwd = cwd
    const text = (await command($, 'stopover')).text!
    return text.split('/notes/')[1]!.split('.md')[0]!
  }
  const first = await path('/a/demo')
  expect(first).not.toBe(await path('/b/demo'))
  expect(first).toBe(await path('/a/demo'))
  expect(/^a-b--[0-9a-f]{8}$/.test(await path('/a/a b?'))).toBe(true)
  expect(/^root-[0-9a-f]{8}$/.test(await path('/'))).toBe(true)
})

for (const change of ['diğer kart silindi', 'diğer kart eklendi', 'başka bölüm değişti', 'kendi kartı silindi']) {
  test('Masaüstü kuyruğunda / ' + change, async ($, on) => {
    const d = engine(on, $)
    d.measure(270000)
    d.file = '## Other\nKeep\n' + heading
    let mark = ''
    on('command.run', { command: 'compact' }, (_, e) => {
      mark = e.args
      return {}
    })
    d.onCompact = async () => { throw Error('Desktop compaction unavailable') }
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    if (change === 'diğer kart silindi') d.file = peer + d.file
    await completeCard($, d)
    if (change === 'diğer kart silindi') d.file = d.file.replace(peer, '')
    if (change === 'diğer kart eklendi') d.file = peer + d.file
    if (change === 'başka bölüm değişti') d.file = d.file.replace('Keep', 'Changed')
    const missing = change === 'kendi kartı silindi'
    if (missing) d.file = '## Other\nKeep\n'
    const result = await $.session.compact({ trigger: 'manual', messages, instructions: mark })
    expect(result.skip !== undefined).toBe(missing)
    expect(d.records().at(-1).result).toBe(missing ? 'skipped:command' : 'compacted:summarizer')
    expect(d.compacts).toHaveLength(missing ? 0 : 1)
  })
}

for (const [input, label] of [
  ['{}', 'Context '], ['{"language":null}', 'Context '], ['{"language":"Turkish"}', 'Bağlam '],
  ['{"language":"türkçe"}', 'Bağlam '], ['{"language":"TR"}', 'Bağlam '], ['{"language":"tr-TR"}', 'Bağlam '],
  ['{"language":"English"}', 'Context '], ['{bad', 'Context '], [undefined, 'Context '],
] as const) {
  test('Otomatik dil seçimi / ' + (input ?? 'okunamadı'), async ($, on) => {
    const d = engine(on, $)
    d.language = input
    await start($)
    expect((await command($, 'stopover')).text).toContain(label)
  })
}

for (const handoffFile of ['~user/x.md', 'notes/x.md', '', '   ']) {
  test('Durum varsayılan not yolunu gösterir / ' + JSON.stringify(handoffFile), { options: { handoffFile } }, async ($, on) => {
    engine(on, $)
    await start($)
    expect((await command($, 'stopover')).text).toContain('Not dosyası ~/.claude/stopover/notes/work-0f884e03.md')
  })
}

test('Özel eşik durum ve kartta geçerli', { options: { compactAt: 125000 } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 125K')
  await command($, 'stopover-compact')
  await d.clock.settle()
  expect(d.contexts[0]?.[0]).toContain('threshold 125000.')
})

for (const [env, handoffFile, expected, shown] of [
  [{ HOME: '/home/test/' }, '~', '/home/test', '~'],
  [{ HOME: '/home/test' }, '~/notes/x.md', '/home/test/notes/x.md', '~/notes/x.md'],
  [{ HOME: '/home/test' }, '/home/testing/x.md', '/home/testing/x.md', '/home/testing/x.md'],
  [{ HOME: 'C:\\Users\\a\\' }, '', 'C:\\Users\\a\\.claude\\stopover\\notes\\work-0f884e03.md', '~\\.claude\\stopover\\notes\\work-0f884e03.md'],
  [{ USERPROFILE: 'C:\\Users\\a' }, '~/notes/x.md', 'C:\\Users\\a\\notes\\x.md', '~\\notes\\x.md'],
  [{ HOME: 'C:\\Users\\a' }, 'C:\\Users\\a\\note.md', 'C:\\Users\\a\\note.md', '~\\note.md'],
  [{ HOME: 'C:\\Users\\a' }, 'C:/home/test/note.md', 'C:/home/test/note.md', 'C:/home/test/note.md'],
  [{ HOME: 'C:\\Users\\a' }, '\\\\server\\share\\n.md', '\\\\server\\share\\n.md', '\\\\server\\share\\n.md'],
] as const) {
  test('Durum ev dizinini kısaltır, kart tam yolu kullanır / ' + expected, { options: { handoffFile } }, async ($, on) => {
    const d = engine(on, $, env)
    await start($)
    expect((await command($, 'stopover')).text).toContain(' ' + shown + ' ·')
    if (handoffFile === '~') return
    await command($, 'stopover-compact')
    await d.clock.settle()
    expect(d.contexts[0]?.[0]).toContain('at ' + expected + '.')
  })
}

const vault = '/fixtures/Library/Mobile Documents/iCloud~md~obsidian/Documents/Vault/Günlük ✦ Notlar/'
test('iCloud yer tutucusu varsa özel not yeniden oluşturulmaz', { options: { handoffFile: vault + 'Son-Oturum.md' } }, async ($, on) => {
  const d = engine(on, $)
  d.disk.set(vault + '.Son-Oturum.md.icloud', '')
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  expect(d.prompts).toEqual([])
  expect(d.records().at(-1).result).toBe('failed:card-read')
  expect(d.toasts).toEqual(['Not alınamadı, sohbete dokunulmadı.'])
  expect(d.compacts).toEqual([])
})

for (const handoffFile of [vault + 'Son-Oturum.md', vault + 'Türkçe.md', vault + 'Türkçe.md'.normalize('NFD')]) {
  test('Yeni özel not diskte doğrulanır / ' + handoffFile, { options: { handoffFile } }, async ($, on) => {
    const d = engine(on, $)
    await start($)
    expect((await command($, 'stopover')).text).toContain(handoffFile)
    await command($, 'stopover-compact')
    await d.clock.settle()
    expect(d.contexts[0]?.[0]).toContain('at ' + handoffFile + '.')
    expect(d.disk.has(handoffFile)).toBe(false)
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    d.disk.set(handoffFile, heading + '\nYeni')
    await finish($, verified())
    await d.clock.settle()
    expect(d.compacts[0]?.instructions).toContain(heading + '\nYeni')
  })
}

test('Klasör oluşturulamazsa tek satır hata verir', { options: { handoffFile: '/yok/x.md' } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await finish($, 'Yazılamadı.')
  await d.clock.settle()
  expect(d.records().at(-1).result).toContain('failed:')
  expect(d.compacts).toEqual([])
  expect(d.toasts).toEqual(['Not dosyası oluşturulamadı. Klasörü ve yazma iznini kontrol et.'])
})

for (const changed of [false, true]) {
  test('YAML üstbilgisi ' + (changed ? 'değişirse özet durur' : 'korunursa kart eklenir'), async ($, on) => {
    const d = engine(on, $)
    const edit = noteEditor(on, $, d)
    d.file = '---\nupdated: 2026-12-15\n---\n## B\nkoru\n'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await edit('## B', heading + '\nYeni\n## B')
    if (changed) await edit('12-15', '12-16')
    await finish($, verified())
    await d.clock.settle()
    expect(d.compacts).toHaveLength(changed ? 0 : 1)
    expect(d.records().at(-1).result).toBe(changed ? 'failed:card-others-changed' : 'compacted:summarizer')
    if (changed) expect(d.toasts).toEqual(['Not alınamadı, sohbete dokunulmadı.'])
  })
}

for (const cause of ['izin', 'doğrulama', 'iCloud']) {
  test('Okunamayan not özeti durdurur / ' + cause, async ($, on) => {
    const d = engine(on, $)
    if (cause === 'iCloud') d.disk.set(root + 'notes/.work-0f884e03.md.icloud', '')
    else d.file = heading + '\nEski'
    d.readError = cause !== 'doğrulama'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    if (cause === 'doğrulama') {
      d.readError = true
      await completeCard($, d)
    } else expect(d.prompts).toEqual([])
    if (cause === 'iCloud') expect(d.file).toBeUndefined()
    expect(d.records().at(-1).result).toContain('failed:')
    expect(d.toasts).toEqual(['Not alınamadı, sohbete dokunulmadı.'])
    expect(d.compacts).toEqual([])
  })
}

for (const [change, oldText, newText] of [
  ['diğer kart silinirse', peer, ''],
  ['diğer kartın anahtarı değişirse', '44f2bcda', 'cafe1234'],
  ['giriş değişirse', 'Giriş', 'Yeni giriş'],
] as const) {
  for (const inside of [false, true]) {
    test((inside ? 'Edit içinde ' : 'İki Edit arasında ') + change, async ($, on) => {
      const d = engine(on, $)
      const edit = noteEditor(on, $, d)
      d.file = 'Giriş\n' + peer + heading + '\nA1'
      await start($)
      await command($, 'stopover-compact')
      await d.clock.settle()
      await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
      expect((await edit('A1', 'A2')).result).toMatchObject({ newString: 'A2' })
      if (inside) await edit(oldText, newText)
      else d.file = d.file.replace(oldText, newText)
      await edit('A2', 'A3')
      await finish($, verified())
      await d.clock.settle()
      expect(d.records().at(-1).result).toBe(inside ? 'failed:card-others-changed' : 'compacted:summarizer')
      expect(d.compacts).toHaveLength(inside ? 0 : 1)
    })
  }
}

test('Hata veren araçtan sonra not okunur ve araç hatası iletilir', async ($, on) => {
  const d = engine(on, $)
  d.file = peer + heading + '\nA1'
  on('tool.call', { tool: 'Bash' }, () => {
    d.file = heading + '\nA2'
    throw Error('partial write')
  })
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  // The test engine skips a throwing hook and reports the missing tool implementation.
  const failure = await tool($).catch(error => String(error))
  expect(failure).toContain('no implementation for tool.call')
  d.file = peer + d.file
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('failed:card-others-changed')
  expect(d.compacts).toEqual([])
})

test('Başka oturumun araç çağrısı kart turuna yazılmaz', async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  d.file = peer + heading + '\nA1'
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.id = '44f2bcda-1234'
  await edit(peer, '')
  d.id = id
  await edit('A1', 'A2')
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('compacted:summarizer')
})

for (const pre of [true, false]) {
  test('Araçtan ' + (pre ? 'önce' : 'sonra') + ' okuma başarısızsa tüm tur karşılaştırılır', async ($, on) => {
    const d = engine(on, $)
    const edit = noteEditor(on, $, d)
    on('tool.call', { tool: 'Bash' }, () => {
      d.readError = !pre
      return { result: { stdout: 'ok', stderr: '', interrupted: false } }
    })
    d.file = peer + heading + '\nA1'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    d.readError = pre
    expect((await tool($)).result).toMatchObject({ stdout: 'ok' })
    d.readError = false
    d.file = d.file.replace(peer, '')
    await edit('A1', 'A2')
    await finish($, verified())
    await d.clock.settle()
    expect(d.records().at(-1).result).toBe('failed:card-others-changed')
    expect(d.compacts).toEqual([])
  })
}

test('Kart turunda başka oturum bölüm eklerse yalnız bu oturumun kartı özetlenir', async ($, on) => {
  const d = engine(on, $)
  d.file = '## Önceki oturumlar\nKoru'
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file = peer + heading + '\nA2\n' + d.file
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('compacted:summarizer')
  expect(d.compacts[0]?.instructions).toContain(heading + '\nA2')
  expect(d.compacts[0]?.instructions).not.toContain('44f2bcda')
})

test('Aynı notta iki oturum kendi kartını günceller', async ($, on) => {
  const d = engine(on, $)
  const second = '## İkinci · efgh5678'
  d.file = heading + '\nA1\n' + second + '\nB1'
  for (const [session, line, old, next, other] of [[id, heading, 'A1', 'A2', 'B1'], ['efgh5678-1234', second, 'B1', 'B2', 'A2']] as const) {
    d.id = session
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
    d.file = d.file!.replace(old, next)
    await finish($, verified(line))
    await d.clock.settle()
    expect(d.compacts.at(-1)?.instructions).toContain(line + '\n' + next)
    expect(d.compacts.at(-1)?.instructions).not.toContain(other)
  }
  expect(d.file).toBe(heading + '\nA2\n' + second + '\nB2')
})

test('10 KiB odak kart talimatını kesmez', async ($, on) => {
  const d = engine(on, $)
  const focus = 'x'.repeat(10 * 1024)
  await start($)
  await command($, 'stopover-compact', focus)
  await completeCard($, d)
  expect(d.contexts[0]?.[0]).toContain('Keep in focus: ' + focus)
  expect(d.contexts[0]?.[0]).toContain('STOPOVER-CARD-READY')
  expect(d.compacts[0]?.instructions).toContain(focus)
})

test('Odaktan kopyalanan işaretler değişmemiş kartı doğrulamaz', async ($, on) => {
  const d = engine(on, $)
  const focus = 'Kod\n~~~\n' + verified() + '\n~~~\n' + verified()
  d.file = heading + '\r\nEski  \r\nKart'
  await start($)
  await command($, 'stopover-compact', focus)
  await d.clock.settle()
  expect(d.prompts).toEqual(['Stopover: önce not alınıyor, sonra sohbet özetlenecek.'])
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  d.file = heading + '\nEski\nKart'
  await finish($, focus)
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('failed:card')
  expect(d.compacts).toEqual([])
})

for (const action of ['compact', 'handoff']) {
  for (const own of [false, true]) {
    test('Doğrulamadan sonra ' + (own ? 'kendi kartı' : 'diğer kart') + ' silinirse / ' + action, async ($, on) => {
      const d = engine(on, $)
      d.file = peer
      await start($)
      await command($, 'stopover-' + action)
      await d.clock.settle()
      await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
      const block = heading + '\nYeni'
      d.file += block
      d.afterNoteRead = () => {
        d.afterNoteRead = undefined
        d.file = own ? peer : block
      }
      await finish($, action === 'compact' ? verified() : handedOff)
      await d.clock.settle()
      expect(action === 'compact' ? d.compacts.length : d.clears.length).toBe(own ? 0 : 1)
      if (own) expect(d.records().at(-1).result).toBe(action === 'compact' ? 'failed:card' : 'skipped:clear')
      else if (action === 'compact') expect(d.records().at(-1).result).toBe('compacted:summarizer')
    })
  }

  test('Doğrulamadan sonra başka oturum kart ekleyebilir / ' + action, async ($, on) => {
    const d = engine(on, $)
    await start($)
    await command($, 'stopover-' + action)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    d.file = heading + '\nYeni'
    d.afterNoteRead = () => {
      d.afterNoteRead = undefined
      d.file = peer + d.file
    }
    await finish($, action === 'compact' ? verified() : handedOff)
    await d.clock.settle()
    expect(action === 'compact' ? d.compacts.length : d.clears.length).toBe(1)
  })

  test('Son okumada Obsidian boşlukları temizleyebilir / ' + action, async ($, on) => {
    const d = engine(on, $)
    d.file = '## B\nKoru  \n'
    await start($)
    await command($, 'stopover-' + action)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    d.file += heading + '\nYeni\n'
    d.afterNoteRead = () => { d.file = d.file!.replace('Koru  ', 'Koru').trimEnd() }
    await finish($, action === 'compact' ? verified() : handedOff)
    await d.clock.settle()
    expect(action === 'compact' ? d.compacts.length : d.clears.length).toBe(1)
    expect(d.records().some(r => r.result.startsWith('failed:'))).toBe(false)
  })
}

for (const kind of ['handoff', 'manual', 'note'] as const) {
  test('Kart turunda motor özeti işi düşürmez / ' + kind, withRelay, async ($, on) => {
    const d = engine(on, $)
    d.measure(312000)
    await start($)
    await command($, kind === 'manual' ? 'stopover-compact' : 'stopover-' + kind)
    await d.clock.settle()
    expect(d.records()).toHaveLength(1)
    expect(d.records()[0]).toMatchObject({ session: id, kind, result: 'started', tokensBefore: 312000 })
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await $.session.compact({ trigger: 'auto', messages })
    d.corrupt = true
    d.file = heading + '\nDecision'
    await finish($, kind === 'handoff' ? handedOff : verified())
    await d.clock.settle()
    expect(d.compacts).toHaveLength(1)
    expect(d.compacts[0]?.trigger).toBe('auto')
    if (kind === 'handoff') {
      expect(d.clears).toEqual([0])
      await $.classic.SessionStart({ source: 'clear', session_id: d.id })
      expect((await send($, 'devam')).context).toEqual(['Handoff note: ' + note + '\n' + d.file])
    } else {
      expect(d.clears).toEqual([])
      expect((await send($, 'devam')).context?.[0]).toContain('Snapshot:')
      if (kind === 'manual') expect(d.toasts).toEqual(['Not alındı. Claude Code bu arada sohbeti kendisi özetledi.'])
    }
    const result = kind === 'manual' ? 'saved:engine-compacted' : kind === 'note' ? 'saved:note' : 'cleared'
    expect(d.records().map(r => [r.kind, r.result])).toEqual([[kind, 'started'], ['official', 'compacted'], [kind, result]])
  })
}

for (const queued of [false, true]) {
  test('Motor özeti doğrulanmış kartın bekleyen özetini kapatır / ' + (queued ? 'kuyruk' : 'istek'),
    { options: { language: 'en' } }, async ($, on) => {
      const d = engine(on, $)
      d.measure(270000)
      let mark = ''
      on('command.run', { command: 'compact' }, (_, e) => {
        mark = e.args
        return {}
      })
      d.onCompact = async () => {
        if (queued) throw Error('Desktop compaction unavailable')
        await $.session.compact({ trigger: 'auto', messages })
        return d.result
      }
      await start($)
      await command($, 'stopover-compact')
      await d.clock.advance(1)
      await completeCard($, d)
      if (queued) {
        expect(mark).toContain('stopover-')
        await $.session.compact({ trigger: 'auto', messages })
        const late = await $.session.compact({ trigger: 'manual', messages, instructions: mark })
        expect(late.skip).toBeDefined()
        await d.clock.advance(121000)
      }
      expect(d.compacts.map(e => e.trigger)).toEqual(['auto'])
      expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'saved:engine-compacted'])
      expect(d.toasts).toEqual(['Note saved. Claude Code compacted the conversation in the meantime.'])
    })
}

for (const reason of ['user-turn', 'session-changed', 'edit']) {
  test('Yarıda kalan kart tek iptal satırı yazar / ' + reason, async ($, on) => {
    const d = engine(on, $)
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    await start($)
    await command($, 'stopover-handoff')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    if (reason === 'session-changed') {
      d.id = 'other'
      await start($)
    } else if (reason === 'edit') {
      const prompt = $.prompt as typeof $.prompt & { edit: EngineCall<'prompt.edit'> }
      await prompt.edit({ text: '', cursor: 0, start: 0, end: 0, inputText: 'dur', origin })
    } else await $.turn.start({ text: 'devam', turnId: 't2' })
    d.file = heading + '\nDecision'
    await finish($, handedOff)
    await d.clock.settle()
    expect(d.records().map(r => [r.session, r.result])).toEqual([[id, 'started'], [id, 'skipped:' + reason]])
    expect(d.clears).toEqual([])
  })
}

for (const state of ['taze', 'değişmedi', 'sonraki yanıt', 'sonradan değişti', 'sıcak', 'anahtarsız', 'yinelenen']) {
  test('Devir son yanıtın kartını denetler / ' + state, async ($, on) => {
    const d = engine(on, $)
    d.measure(300000)
    await start($)
    if (state !== 'anahtarsız') {
      await command($, 'stopover-note')
      await completeCard($, d)
    }
    d.file = heading + '\nEski\n' + peer
    await $.turn.start({ text: 'devam', turnId: 't1' })
    d.file = d.file.replace('B1', 'B2')
    if (state !== 'değişmedi') d.file = d.file.replace('Eski', 'Yeni')
    await finish($)
    if (state === 'sonraki yanıt') {
      await $.turn.start({ text: 'devam', turnId: 't1' })
      await finish($)
    }
    if (state === 'sonradan değişti') d.file = d.file.replace('Yeni', 'Başka')
    if (state === 'yinelenen') d.file += heading.replace('Etiket', 'Başka') + '\nYinelenen'
    await finish($, 'Alt ajan', 'agent')
    if (state !== 'sıcak') await d.clock.advance(61 * MINUTE)
    d.prompts.length = 0
    await command($, 'stopover-handoff')
    await d.clock.settle()
    if (state === 'taze') {
      expect(d.prompts).toEqual([])
      expect(d.clears).toHaveLength(1)
      await $.classic.SessionStart({ source: 'clear', session_id: d.id })
      expect((await send($, 'devam')).context).toEqual(['Handoff note: ' + note + '\n' + heading + '\nYeni'])
      expect(d.records().filter(r => r.kind === 'handoff').map(r => r.result)).toEqual(['started', 'card:reused', 'cleared'])
    } else {
      expect(d.clears).toEqual([])
      expect(d.prompts).toEqual(['Stopover: önce not alınıyor, sonra yeni oturum açılacak.'])
    }
  })
}

test('Doğrulaması başarısız kart soğuk önbellekte yeniden kullanılmaz', async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  await start($)
  await command($, 'stopover-note')
  await completeCard($, d)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
  d.file += '\nYarım kaldı'
  await finish($, 'Eksik')
  await d.clock.advance(61 * MINUTE)
  expect(d.records().at(-1).result).toBe('failed:card')
  await command($, 'stopover-handoff')
  await d.clock.settle()
  expect(d.prompts).toHaveLength(3)
  expect(d.clears).toEqual([])
})

test('Başlangıçlar geçmişte yer kaplamaz', async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.disk.set(logPath, ['saved:engine-compacted', ...Array(6).fill('started')].map(result =>
    JSON.stringify({ at: 0, kind: 'manual', result })).join('\n'))
  await start($)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  for (const text of [await shown(ui), (await command($, 'stopover')).text]) {
    expect(text).toContain('not alındı')
    expect(text).not.toContain('started')
  }
  await ui.unmount()
})

test('Eski transkriptteki otomatik mod yeni ayarı değiştirmez', async ($, on) => {
  const d = engine(on, $)
  const legacy = { mode: 'auto', automatic: 1, paused: false, gateDisabled: false, idleSince: 0,
    cardKey: 'abcd1234', afterCompact: false, reminder: 'eski not' }
  on('state.get', { plugin: 'stopover', key: 'session' }, async (_, e, next) => {
    const result = await next(e)
    if (result.value && !result.value.value) result.value.value = { shape: 'stopover-v1', value: legacy }
    return result
  })
  bash(on)
  d.measure(390000)
  await start($)
  expect((await tool($)).deny).toBeUndefined()
  await finish($)
  await d.clock.advance(60 * MINUTE)
  expect(d.prompts).toEqual([])
  expect((await send($, 'devam')).context).toEqual(['eski not'])
  await command($, 'stopover-note')
  await completeCard($, d)
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note'])
})

const automatic = { options: { mode: 'auto' } }
const idleOptions = { options: { mode: 'auto', compactAt: 400000, meter: 'always' } }
const autoPrompt = 'Stopover: bağlam uyarı sınırını geçti. Önce not alınıyor, sonra sohbet özetlenecek.'
const idlePrompt = 'Stopover: oturum uzun süredir boşta. Önce not alınıyor, sonra sohbet özetlenecek.'

// mock.clock owns the test host's clock.after hook. Observe it from a separate plugin.
const timerProbe = { name: 'timer-probe', register(on: On) {
  on('clock.after', ($, e, next) => {
    $.ui.log('timer:' + e.ms, { to: 'debug' })
    return next(e)
  })
} }

function typeDraft($: Engine) {
  const prompt = $.prompt as typeof $.prompt & { edit: EngineCall<'prompt.edit'> }
  return prompt.edit({ text: '', cursor: 0, start: 0, end: 0, inputText: 'd', origin })
}

function shells($: Engine, running: boolean) {
  const shell = { id: 'b1', type: 'shell', status: 'running', description: 'test' }
  return $.classic.Stop({ session_id: id, stop_hook_active: false, background_tasks: running ? [shell] : [] })
}

for (const language of ['tr', 'en']) {
  test('Otomatik mod etkin eşikte not alıp özetler / ' + language,
    { plugins: [...withRelay.plugins, timerProbe], options: { mode: 'auto', language } }, async ($, on) => {
      const d = engine(on, $)
      const changes = sessionChanges(on)
      d.breakdown = summary
      d.measure(240000)
      await start($)
      await finish($)
      await d.clock.advance(2999)
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      expect(d.delays).toEqual([3000])
      expect(d.prompts).toEqual([language === 'tr' ? autoPrompt : 'Stopover: past the alert limit. Saving a note, then compacting the conversation.'])
      expect(d.contexts[0]?.[0]).toContain("Update this session's section in the handoff note")
      expect(changes.at(-1)?.autoNoted).toBe(true)
      expect(d.range).toEqual([0, d.source.length])
      expect(d.compacts).toEqual([])
      await completeCard($, d)
      expect(d.toasts).toEqual([language === 'tr' ? 'Not alındı ve sohbet özetlendi.'
        : 'Note saved and the conversation compacted.'])
      expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
        ['auto-compact', 'limit', 'started'], ['auto-compact', 'limit', 'compacted:summarizer'],
      ])
      expect(changes.at(-1)).toMatchObject({ autoNoted: false, afterCompact: true, cardKey: 'abcd1234' })
      expect(d.compacts).toHaveLength(1)
      expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged')
      expect(d.compacts[0]?.instructions).toContain('keep this')
      expect(d.clears).toEqual([])
      const status = (await command($, 'stopover')).text
      expect(status).toContain(language === 'tr' ? 'Mod Otomatik' : 'Mode Auto')
      expect(status).toContain(language === 'tr' ? 'otomatik not + özet' : 'auto note + compact')
    })
}

for (const reset of ['motor özeti', 'Stopover özeti', 'clear', 'yeni oturum', 'eşik altı']) {
  test('Otomatik not aynı geçişte bir kez alınır / ' + reset, automatic, async ($, on) => {
    const d = engine(on, $)
    d.measure(300000)
    await start($)
    await finish($)
    await d.clock.advance(3000)
    const result = d.result
    d.result = { skip: 'busy' }
    await completeCard($, d)
    d.result = result
    expect(d.records().at(-1).result).toBe('skipped:compact')
    await $.turn.start({ text: 'devam', turnId: 't1' })
    await finish($)
    await d.clock.advance(4000)
    expect(d.prompts).toEqual([autoPrompt])
    if (reset === 'motor özeti') await $.session.compact({ trigger: 'auto', messages })
    if (reset === 'Stopover özeti') {
      await command($, 'stopover-compact')
      await completeCard($, d, 'Özet için güncel')
      expect(d.compacts).toHaveLength(2)
      expect(d.records().at(-1)).toMatchObject({ kind: 'manual', result: 'compacted:summarizer' })
    }
    if (reset === 'clear') await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    if (reset === 'yeni oturum') {
      d.id = 'other'
      await start($)
    }
    if (reset === 'eşik altı') {
      d.measure(249999)
      await finish($)
      await d.clock.advance(3000)
      expect(d.prompts).toEqual([autoPrompt])
      d.measure(250000)
    }
    await finish($)
    await d.clock.advance(3000)
    expect(d.prompts.filter(text => text === autoPrompt)).toHaveLength(2)
  })
}

for (const block of ['taslak', 'meşgul', 'kabuk', 'araç', 'eşik altı', 'tur', 'yazma', 'oturum değişti', 'clear']) {
  test('Beklerken engel çıkarsa otomatik not sonraki turu bekler / ' + block, automatic, async ($, on) => {
    const d = engine(on, $)
    const changes = sessionChanges(on)
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    on('classic.Stop', () => ({}))
    on('tool.call', { tool: 'Bash' }, async () => {
      await d.clock.sleep(2500)
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    d.measure(300000)
    await finish($)
    await d.clock.advance(1000)
    const running = block === 'araç' ? tool($) : undefined
    if (block === 'kabuk') await shells($, true)
    if (block === 'taslak') d.draft = 'devam'
    if (block === 'meşgul') d.status = 'busy'
    if (block === 'eşik altı') d.measure(249999)
    if (block === 'tur') await $.turn.start({ text: 'devam', turnId: 't1' })
    if (block === 'yazma') await typeDraft($)
    if (block === 'oturum değişti') d.id = 'other'
    if (block === 'clear') await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([])
    expect(d.toasts).toEqual([])
    expect(d.records()).toEqual([])
    expect(changes.at(-1)?.autoNoted).toBe(false)
    await running
    if (block === 'kabuk') await shells($, false)
    d.draft = ''
    d.status = 'idle'
    d.id = id
    d.measure(300000)
    await finish($)
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([autoPrompt])
  })
}

for (const outcome of ['özet', 'yedek hatası', 'kart değişti']) {
  test('Son yanıtın güncel kartı model turu açmadan kullanılır / ' + outcome, automatic, async ($, on) => {
    const d = engine(on, $)
    const changes = sessionChanges(on)
    await start($)
    d.measure(300000)
    await command($, 'stopover-note')
    await completeCard($, d)
    await d.clock.advance(3000)
    await $.turn.start({ text: 'devam', turnId: 't1' })
    d.file += '\nGüncel'
    await finish($)
    await d.clock.advance(2999)
    expect(d.records().map(r => [r.kind, r.result])).toEqual([['note', 'started'], ['note', 'saved:note']])
    if (outcome === 'yedek hatası') d.corrupt = true
    if (outcome === 'kart değişti') d.file += '\nBaşka'
    await d.clock.advance(1)
    expect(d.prompts).toEqual(['Stopover: oturum notu alınıyor.'])
    const results = outcome === 'yedek hatası' ? ['started', 'failed:snapshot']
      : ['started', 'card:reused', outcome === 'özet' ? 'compacted:summarizer' : 'failed:card']
    expect(d.records().slice(2).map(r => [r.kind, r.trigger, r.result])).toEqual(
      results.map(r => ['auto-compact', 'limit', r]))
    expect(changes.at(-1)?.autoNoted).toBe(outcome !== 'özet')
    expect(d.compacts).toHaveLength(outcome === 'özet' ? 1 : 0)
    if (outcome === 'özet') {
      expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged\nGüncel')
      expect(d.compacts[0]?.instructions).toContain('-manual.md')
      expect(d.compacts[0]?.instructions).toContain('keep this')
    }
  })
}

test('Reddedilen otomatik gönderim aynı geçişte yinelenmez', automatic, async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(300000)
  d.drop = true
  await finish($)
  await d.clock.advance(3000)
  d.drop = false
  await finish($)
  await d.clock.advance(3000)
  expect(d.records().map(r => [r.kind, r.result])).toEqual([['auto-compact', 'started'], ['auto-compact', 'failed:card-submit']])
  for (const text of [autoPrompt, idlePrompt, 'Stopover: bağlam uyarı sınırını geçti, oturum notu alınıyor.']) {
    expect((await $.prompt.submit({ text, origin: plugin, wait: false })).drop).toBe('İşlem iptal edildi.')
  }
  expect(d.prompts).toEqual([])
})

test('Alt ajan ve yarıda kalan yanıt otomatik not başlatmaz', automatic, async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(300000)
  await finish($, 'yanıt', 'agent')
  await d.clock.advance(3000)
  await $.turn.complete({ answer: 'Eksik', durationMs: 100, isAborted: true, reason: 'answer', turnId: 't1' })
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([])
  expect(d.records()).toEqual([])
})

test('Manuel mod eşik üstünde ve altında zamanlayıcı kurmaz', { plugins: [timerProbe], options: { mode: 'manual' } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  for (const count of [300000, 200000]) {
    d.measure(count)
    await finish($)
    await d.clock.advance(60 * MINUTE)
  }
  expect(d.delays).toEqual([])
  expect(d.prompts).toEqual([])
  expect(d.records()).toEqual([])
})

test('Panel modu kaydeder ve manuel seçim bekleyen notu iptal eder', async ($, on) => {
  const d = engine(on, $)
  const writes = config(on)
  d.breakdown = summary
  d.measure(300000)
  await start($)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  expect((await ui.find({ key: 'manual' }))?.props.variant).toBe('primary')
  expect((await ui.find({ key: 'auto' }))?.props.variant).toBe('secondary')
  await ui.press({ key: 'auto' })
  expect((await ui.find({ key: 'manual' }))?.props.variant).toBe('secondary')
  expect((await ui.find({ key: 'auto' }))?.props.variant).toBe('primary')
  expect((await command($, 'stopover')).text).toContain('Mod Otomatik')
  await finish($)
  await ui.press({ key: 'manual' })
  expect((await command($, 'stopover')).text).toContain('Mod Manuel')
  expect(writes).toEqual([{ key: 'stopover.mode', value: 'auto' }, { key: 'stopover.mode', value: 'manual' }])
  expect(d.toasts).toEqual(['Otomatik: bağlam 240K olunca önce not alınır, Claude boşta kalınca sohbet özetlenir.',
    'Manuel: not yalnız düğmeyle alınır.'])
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([])
  await ui.unmount()
})

test('Panelde yükseltilen sınırın altına düşünce yeni geçişte not alınır', automatic, async ($, on) => {
  const d = engine(on, $)
  config(on)
  await start($)
  d.measure(300000)
  await finish($)
  await d.clock.advance(3000)
  d.result = { skip: 'busy' }
  await completeCard($, d)
  expect(d.records().at(-1).result).toBe('skipped:compact')
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  await ui.press({ key: 'threshold-400000' })
  await ui.redraw()
  await d.clock.settle()
  await ui.unmount()
  d.measure(400000)
  await $.turn.start({ text: 'devam', turnId: 't1' })
  await finish($)
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([autoPrompt, autoPrompt])
})

for (const language of ['tr', 'en']) {
  test('Eşiğin altındaki oturum 45 dakika boşta kalınca not alıp özetler / ' + language,
    { plugins: [timerProbe], options: { ...idleOptions.options, language } }, async ($, on) => {
      const d = engine(on, $)
      const changes = sessionChanges(on)
      d.measure(250000)
      await start($)
      await finish($)
      await d.clock.advance(45 * MINUTE - 1)
      expect(d.delays).toEqual([45 * MINUTE])
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      expect(d.prompts).toEqual([language === 'tr' ? idlePrompt
        : 'Stopover: the session has been idle. Saving a note, then compacting the conversation.'])
      expect(d.contexts[0]?.[0]).toContain('Measured now: context 250000 tokens, threshold 400000.')
      expect(changes.at(-1)?.autoNoted).toBe(true)
      await completeCard($, d)
      await d.clock.advance(60 * MINUTE)
      expect(d.delays).toEqual([45 * MINUTE, 0])
      expect(d.prompts).toHaveLength(1)
      expect(d.compacts).toHaveLength(1)
      expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged')
      expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
        ['auto-compact', 'idle', 'started'], ['auto-compact', 'idle', 'compacted:summarizer'],
      ])
      expect(changes.at(-1)?.autoNoted).toBe(false)
    })
}

for (const action of ['turn.start', 'prompt.edit', 'prompt.submit', 'official', 'clear', 'oturum', 'manuel', '200K altı']) {
  test('Boşta bekleyen otomatik iş durur / ' + action, idleOptions, async ($, on) => {
    const d = engine(on, $)
    config(on)
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    d.measure(250000)
    await start($)
    await finish($)
    await d.clock.advance(44 * MINUTE)
    if (action === 'turn.start') await $.turn.start({ text: 'devam', turnId: 't2' })
    if (action === 'prompt.edit') await typeDraft($)
    if (action === 'prompt.submit') await send($, 'devam')
    if (action === 'official') await $.session.compact({ trigger: 'auto', messages })
    if (action === 'clear') await $.classic.SessionStart({ source: 'clear', session_id: id })
    if (action === 'oturum') {
      d.id = 'other'
      await start($)
    }
    if (action === 'manuel') {
      const ui = await $.ui.mount(panel)
      await ui.press({ key: 'settings' })
      await ui.press({ key: 'manual' })
      await ui.press({ key: 'auto' })
      await ui.unmount()
    }
    if (action === '200K altı') d.measure(199999)
    await d.clock.advance(20 * MINUTE)
    expect(d.prompts).toEqual(action === 'prompt.submit' ? ['devam'] : [])
    expect(d.records().map(r => r.kind)).toEqual(action === 'official' ? ['official'] : [])
    expect(d.compacts).toHaveLength(action === 'official' ? 1 : 0)
  })
}

test('Boşta bekleme 200K ile başlar, kesilen ana turda yenilenir ve alt ajanı yok sayar',
  { ...idleOptions, plugins: [timerProbe] }, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(150000)
    await finish($)
    await d.clock.advance(60 * MINUTE)
    expect(d.delays).toEqual([])
    d.measure(200000)
    await finish($)
    await d.clock.advance(40 * MINUTE)
    await $.turn.complete({ answer: '', durationMs: 100, isAborted: true, reason: 'aborted', turnId: 't2' })
    await d.clock.advance(10 * MINUTE)
    await finish($, 'yanıt', 'agent')
    await d.clock.advance(35 * MINUTE - 1)
    expect(d.delays).toEqual([45 * MINUTE, 45 * MINUTE])
    expect(d.prompts).toEqual([])
    await d.clock.advance(1)
    expect(d.prompts).toEqual([idlePrompt])
  })

for (const blockedUntil of [45, 50, 55]) {
  test('Boşta beklerken kabuk için en fazla iki kez beş dakika daha bekler / ' + blockedUntil,
    { ...idleOptions, plugins: [timerProbe] }, async ($, on) => {
      const d = engine(on, $)
      const changes = sessionChanges(on)
      on('classic.Stop', () => ({}))
      d.measure(250000)
      await start($)
      await finish($)
      await shells($, true)
      await d.clock.advance(blockedUntil * MINUTE)
      expect(changes.at(-1)?.autoNoted).toBe(false)
      expect(d.toasts).toEqual([])
      expect(d.records()).toEqual([])
      expect(d.delays).toEqual(blockedUntil === 45 ? [45 * MINUTE, 5 * MINUTE] : [45 * MINUTE, 5 * MINUTE, 5 * MINUTE])
      await shells($, false)
      await d.clock.advance(5 * MINUTE - 1)
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      expect(d.prompts).toEqual(blockedUntil === 55 ? [] : [idlePrompt])
    })
}

test('Kullanıcı yüzünden atlanan otomatik iş sonraki yanıtta yeniden denenir', automatic, async ($, on) => {
  const d = engine(on, $)
  const changes = sessionChanges(on)
  on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
  await start($)
  d.measure(300000)
  await finish($)
  await d.clock.advance(3000)
  await $.turn.start({ text: autoPrompt, turnId: 't1' })
  await typeDraft($)
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:edit'])
  expect(changes.at(-1)?.autoNoted).toBe(false)
  // The cancelled card turn ends first, then the user's own answer arrives.
  await finish($)
  d.draft = ''
  await finish($)
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([autoPrompt, autoPrompt])
})

test('Otomatik kart turunda yazı girilince özet iptal edilir', automatic, async ($, on) => {
  const d = engine(on, $)
  on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
  await start($)
  d.measure(300000)
  await finish($)
  await d.clock.advance(3000)
  await $.turn.start({ text: autoPrompt, turnId: 't1' })
  await typeDraft($)
  d.file = heading + '\nGüncel'
  await finish($, verified())
  await d.clock.advance(60 * MINUTE)
  expect(d.records().map(r => [r.kind, r.result])).toEqual([['auto-compact', 'started'], ['auto-compact', 'skipped:edit']])
  expect(d.compacts).toEqual([])
})

test('Otomatik özet masaüstü kuyruğunda kart ve yedekle bir kez çalışır', automatic, async ($, on) => {
  const d = engine(on, $)
  let mark = ''
  on('command.run', { command: 'compact' }, (_, e) => {
    mark = e.args
    return {}
  })
  d.onCompact = async () => { throw Error('compaction here runs inside a turn') }
  d.measure(300000)
  await start($)
  await finish($)
  await d.clock.advance(3000)
  await completeCard($, d)
  expect(mark).toContain('stopover-')
  const input = { trigger: 'manual' as const, messages, instructions: mark }
  expect(await $.session.compact(input)).toEqual(d.result)
  expect((await $.session.compact(input)).skip).toBeDefined()
  expect(d.compacts).toHaveLength(1)
  expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged')
  expect(d.compacts[0]?.instructions).toContain('keep this')
  expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
    ['auto-compact', 'limit', 'started'], ['auto-compact', 'limit', 'compacted:summarizer'],
  ])
  expect(d.toasts).toEqual(['Not alındı ve sohbet özetlendi.'])
})
