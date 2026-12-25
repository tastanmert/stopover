import { expect, mock, test as sdkTest } from 'claude-code/testing'
import type { Engine, EngineCall, TestRest } from 'claude-code/testing'
import type { ConfigSetArgs, EngineInterface, On, StateAddress, SessionCompactInput, SessionCompactResult, SessionState, SessionUsage } from 'claude-code'
import type { StopoverSession } from '../types'
import { LESSONS, MINUTE, SUMMARY } from './logic'
import { register } from '../relay/hooks/register'
import { register as registerStopover } from './register'

// Keep the existing hook scenarios on a saved manual threshold with session cards enabled.
function test(name: string, ...rest: TestRest) {
  const [options, body] = rest.length === 1 ? [{}, rest[0]] as const : rest
  sdkTest(name, { ...options, options: { compactAt: 250000, handoffCards: true, ...options.options } }, body)
}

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
const leasePath = root + 'leases/' + id + '.json'
const logPath = root + 'log.jsonl'
function engine(on: On, client: Engine, env: Record<string, string> = { HOME: '/home/test' }, shared = {}) {
  mock.env(on, env)
  mock.store(on, shared)
  on('session.cwd', () => data.cwdError ? { deny: 'cwd' } : ({ value: data.cwd }))
  const clock = mock.clock(on)
  const u: SessionUsage = { startedAt: 0, rateLimits: [], context: { window: 1000000 } }
  const versions = new Map<string, number>()
  const data = {
    breakdown: undefined as SessionUsage['context']['breakdown'], breakdownCalls: 0, breakdownError: false,
    id, clock, u, delays: [] as number[], draft: '', cwd: '/work', drop: false as boolean | string, stripContext: false, skipHook: false,
    replaceTranscript: false, toasts: [] as string[], transcript: '/work/main.jsonl',
    source: JSON.stringify({ type: 'user', message: { content: 'keep this' } }), range: [] as (number | undefined)[],
    times: new Map<string, number>(), links: new Set<string>(),
    beforeRemove: undefined as ((path: string, version?: number) => void) | undefined,
    noteReads: 0, logReads: 0, disk: new Map<string, string>(), version: 1, corrupt: false, writeError: false, logTries: 0, conflicts: 0,
    records() { return (this.disk.get(logPath) ?? '').split('\n').filter(Boolean).map(line => JSON.parse(line)) },
    beforeCompact: undefined as (() => void) | undefined,
    onCompact: undefined as ((e: SessionCompactInput) => Promise<SessionCompactResult>) | undefined,
    contexts: [] as (readonly string[] | undefined)[],
    status: 'idle' as SessionState['status'] | undefined,
    language: '{"language":"tr"}' as string | undefined,
    get file() { return this.disk.get(note) },
    set file(value: string | undefined) { versions.set(note, ++this.version); if (value === undefined) this.disk.delete(note); else this.disk.set(note, value) },
    listError: false, readError: false, unreadableFile: '', jsonReads: [] as string[],
    leaseError: false, idError: false, transcriptMissing: false, transcriptLink: false,
    infoError: false, cwdError: false, clearAt: 1, realPaths: new Map<string, string>(),
    afterNoteRead: undefined as (() => void) | undefined,
    transcriptGate: undefined as Promise<void> | undefined,
    fallbackGate: undefined as Promise<void> | undefined,
    beforeWrite: undefined as ((path: string) => void) | undefined,
    clears: [] as number[], prompts: [] as string[],
    compacts: [] as (SessionCompactInput & { caller: string })[], commands: [] as string[],
    result: { messages, tokensBefore: 300000, tokensAfter: 30000 } as SessionCompactResult,
    measure(n: number) {
      u.context.tokens = n
      u.promptCache = { ttl: '1h', isWarm: true, expiresAt: clock.now() + 60 * MINUTE }
    },
  }
  on('tool.call', { tool: 'Edit' }, (_, e, next) => {
    if (e.tool_use_id !== 'replace') return next(e)
    const originalFile = data.disk.get(e.file_path)!
    data.disk.set(e.file_path, originalFile.replace(e.old_string, () => e.new_string))
    versions.set(e.file_path, ++data.version)
    return { result: { filePath: e.file_path, originalFile, oldString: e.old_string, newString: e.new_string,
      structuredPatch: [], userModified: false, replaceAll: false } }
  })
  on('tool.call', { tool: 'Write' }, (_, e) => {
    const originalFile = data.disk.get(e.file_path) ?? null
    data.disk.set(e.file_path, e.content)
    versions.set(e.file_path, ++data.version)
    return { result: { type: originalFile === null ? 'create' : 'update', filePath: e.file_path,
      content: e.content, originalFile, structuredPatch: [] } }
  })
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
  on('session.id', () => data.idError ? { deny: 'session' } : ({ value: data.id }))
  on('session.usage', (_, e) => {
    if (e.breakdown !== 'summary') return { value: u }
    data.breakdownCalls++
    if (data.breakdownError) return { deny: 'summary unavailable' }
    return { value: { ...u, context: { ...u.context, breakdown: data.breakdown } } }
  })
  on('session.info', () => data.infoError ? { deny: 'metadata unavailable' } : ({ value: {
    transcriptPath: data.transcript, ...(data.status ? { state: { status: data.status } } : {}),
  } }))
  on('session.compact', async (_, e, next) => {
    data.beforeCompact?.()
    const oldCount = u.context.tokens
    u.context.tokens = undefined
    if (data.replaceTranscript) data.source = JSON.stringify({ type: 'user', message: { content: 'after compact' } })
    data.compacts.push({ ...e, trigger: e.trigger ?? 'plugin', caller: next.origin.plugin })
    try {
      const result = next.origin.plugin === 'stopover' && data.onCompact ? await data.onCompact(e) : data.result
      if (result.skip !== undefined || e.trigger === 'precompute' || e.agentId !== undefined) u.context.tokens ??= oldCount
      return result
    } catch (error) {
      u.context.tokens ??= oldCount
      throw error
    }
  })
  on('prompt.read', () => ({ value: { text: data.draft, cursor: data.draft.length } }))
  on('prompt.submit', (_, e, next) => {
    // Replay queued submissions only when no other plugin already supplied context.
    if (!data.skipHook && next.origin.plugin === 'stopover' && !e.context) {
      return client.prompt.submit({ text: e.text, origin: plugin, wait: false })
    }
    if (data.drop) return { drop: data.drop === true ? 'blocked' : data.drop }
    data.prompts.push(e.text)
    data.contexts.push(e.context)
    return { text: e.text, ...(!data.stripContext && e.context ? { context: e.context } : {}) }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.exists', (_, e) => ({ value: data.disk.has(e.path) ||
    ((e.path === root + 'notes' || e.path === root + 'leases') && [...data.disk.keys()].some(path => path.startsWith(e.path + '/'))) }))
  on('fs.list', (_, e) => {
    if (e.path === root + 'notes' && data.listError) return { deny: 'disk' }
    const prefix = e.path + '/'
    const names = new Set([...data.disk.keys()].filter(path => path.startsWith(prefix))
      .map(path => path.slice(prefix.length).split('/')[0]!))
    return { value: [...names].map(name => ({ name, kind: data.disk.has(prefix + name) ? 'file' as const : 'dir' as const,
      mtimeMs: data.times.get(prefix + name) ?? 0, isLink: data.links.has(prefix + name), size: 0 })) }
  })
  // Log writes do not change the lease or note version.
  const version = (path: string) => versions.get(path) ?? data.version
  on('fs.remove', (_, e) => {
    data.beforeRemove?.(e.path, e.ifVersion)
    return { value: { isDeleted: e.ifVersion === version(e.path) && data.disk.delete(e.path), version: data.version } }
  })
  on('fs.stat', (_, e) => e.path === data.transcript && data.transcriptMissing ? { deny: 'missing' } :
    ({ value: { kind: 'file', isLink: data.links.has(e.path) || e.path === data.transcript && data.transcriptLink,
    mtimeMs: data.times.get(e.path) ?? 0, realPath: data.realPaths.get(e.path),
    size: e.path === data.transcript ? data.source.length : data.disk.get(e.path)?.length ?? 0, version: version(e.path) } }))
  on('fs.read', async (_, e) => {
    if (e.path.endsWith('-fallback.md') && data.fallbackGate) await data.fallbackGate
    if (e.path === data.transcript && data.transcriptGate) await data.transcriptGate
    if (e.path === note) data.noteReads++
    if (e.path === logPath) data.logReads++
    if (e.path.endsWith('.json') && e.length !== undefined) data.jsonReads.push(e.path)
    if (e.path === data.unreadableFile) return { deny: 'read' }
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
    data.beforeWrite?.(e.path)
    if (e.path === leasePath && data.leaseError) return { deny: 'disk' }
    if (e.path === logPath) data.logTries++
    if (e.path.endsWith('.md') && data.writeError) return { deny: 'disk' }
    if ((e.path === logPath && data.logTries <= data.conflicts) ||
        e.ifVersion !== (data.disk.has(e.path) ? version(e.path) : 0)) {
      return { value: { isSet: false, version: data.version } }
    }
    data.disk.set(e.path, e.text)
    data.times.set(e.path, clock.now())
    versions.set(e.path, data.version + 1)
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

function expectSnapshotCompact(d: ReturnType<typeof engine>) {
  expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'snapshot' })
  expect(d.compacts).toHaveLength(1)
  expect(d.compacts[0]?.instructions).not.toContain('Session handoff card:')
  const path = [...d.disk.keys()].find(p => p.endsWith('-manual.md'))!
  expect(d.toasts).toEqual(['Not doğrulanamadı; sohbet yedek kopyayla özetlendi. Yedek: ' + path.replace('/home/test', '~') + '.'])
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
const tool = ($: Engine, command = 'pwd') => $.tool.call({ tool: 'Bash', command, tool_use_id: 'u1' })
const noteTool = ($: Engine, content = heading) =>
  tool($, 'beyin.py note-edit <<EOF\n' + JSON.stringify({ path: 'notes/work-0f884e03.md', content }) + '\nEOF')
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

const write = ($: Engine, content: string, file_path = note) =>
  $.tool.call({ tool: 'Write', content, file_path, tool_use_id: 'write' })

function replaceNote($: Engine, d: ReturnType<typeof engine>, new_string: string, file_path = note) {
  return $.tool.call({ tool: 'Edit', file_path, old_string: d.disk.get(file_path)!, new_string, tool_use_id: 'replace' })
}

async function completeCard($: Engine, d: ReturnType<typeof engine>, line = 'Changed') {
  await d.clock.settle()
  await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
  await replaceNote($, d, (d.file?.includes(' · Stopover · ') ? heading : d.file!) + '\n' + line)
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
  expect(d.file).toContain(' · Stopover · abcd1234')
  expect(d.contexts[0]?.[0]).toContain('use Edit')
  expect(d.contexts[0]?.[0]).not.toContain('Write')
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
      d.measure(327000)
      await start($, false)
      expect((await command($, 'stopover')).text).toContain(compactAt === 250000 ? '/ 250K' : '/ 327K')
      const ui = await $.ui.mount(site)
      expect(await shown(ui)).toContain(compactAt === 250000 ? '/ 250K' : '/ 327K')
      await ui.unmount()
      await command($, 'stopover-compact')
      await d.clock.settle()
      expect(d.contexts[0]?.[0]).toContain(compactAt === 250000 ? 'threshold 250000.' : 'threshold 327000.')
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
  expect((await command($, 'stopover')).text).toContain('/ 250K')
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
  expect((await command($, 'stopover')).text).toContain('/ 250K')
})

test('Oturum başlangıcı ve her başarılı özet pencereyi yeniler', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.breakdown = summary
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 250K')
  d.breakdown = { ...summary, autoCompactThreshold: 260000 }
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  expect((await command($, 'stopover')).text).toContain('/ 220K')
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
        '. Handoff note: ' + note + '. Full transcript: ' + d.transcript + '. Eksik ayrıntıyı tahmin etme, bu dosyada Grep ile ara.'])
      expect((await send($, 'again')).context).toBeUndefined()
    }
    expect(d.toasts).toEqual(trigger === 'auto' ? ['Claude Code sohbeti otomatik özetledi. Yedek kopya alındı.'] : [])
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
    const edit = noteEditor(on, $, d)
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
    await edit('## Other', heading + '\nDecision\n## Other')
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
  for (const cause of ['taslak', 'kesinti', 'yanlış tur', 'oturum', 'mesaj']) {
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
      await replaceNote($, d, d.file + '\nNew')
      if (cause === 'taslak') d.draft = 'draft'
      if (cause === 'oturum') d.id = 'changed'
      if (cause === 'mesaj') await send($, 'wait')
      const answer = action === 'stopover-compact' ? verified() : handedOff
      if (cause === 'kesinti') {
        await $.turn.complete({ answer, turnId: 't1', durationMs: 100, isAborted: true, reason: 'aborted' })
      } else await finish($, answer)
      await d.clock.advance(4000)
      expect(d.compacts).toEqual([])
      expect(d.clears).toEqual([])
      expect(d.prompts).toHaveLength(cause === 'mesaj' ? 3 : 2)
      expect(d.records()).toHaveLength(2)
      expect(d.records()[0].result).toBe('started')
      expect(d.records()[1].result).toBe(cause === 'mesaj' ? 'skipped:user-turn' : cause === 'taslak' ? 'skipped:blocked'
        : cause === 'oturum' ? 'skipped:session-changed' : 'skipped:interrupted')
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
  expect(await shown(ui)).toBe('Bağlam 45K / 250K')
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
    expect(await ui.findAll({ type: 'Button' })).toHaveLength(9)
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
    env: { get: (name: string) => name === 'HOME' ? '/home/test' : undefined },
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
    registerStopover(collect as unknown as On, { compactAt, handoffCards: true })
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
  expect(d.toasts).toContain('Bu model en fazla 327K alıyor')
  await ui.press({ key: 'threshold-150000' })
  expect(writes).toHaveLength(1)
  expect(d.toasts).toContain('Kilitli')
  expect((await command($, 'stopover')).text).toContain('/ 250K')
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
    expect(changes.at(-1)?.cardKeys).toEqual(['abcd1234'])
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
  expect(changes.at(-1)?.cardKeys).toEqual(['abcd1234'])
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note'])
  d.status = 'idle'
  d.draft = ''
  expect((await command($, 'stopover-handoff')).text).toContain('Arka planda bir komut')
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect(d.compacts).toHaveLength(1)
  expect(d.clears).toEqual([])
})

test('Not işi değişmeyen sahipli kartı kullanır', async ($, on) => {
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
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note', 'started', 'card:unchanged', 'saved:unchanged'])
  expect(d.toasts.at(-1)).toBe('Not değişmedi; önceki not duruyor.')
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
  await d.clock.settle()
  expect(d.logTries).toBe(5)
  expect(d.records()).toHaveLength(2000)
  expect(d.records()[0].at).toBe(new Date(MINUTE).toISOString())
  const report = (await command($, 'stopover')).text
  expect(report).not.toContain('özetlendi 95K → 1K')
  for (const n of [96, 97, 98, 99]) expect(report).toContain('özetlendi ' + n + 'K → 1K')
  expect(report).toContain('Claude Code otomatik özetledi 300K → 30K')
})

// The kit replaces a thrown compact error with its own validation error.
// Exercise the registered hooks with the desktop host's actual rejection instead.
// Let every promise that can settle do so.
async function settle() {
  for (let i = 0; i < 500; i++) await undefined
}

function desktopHost(auto = false, disk = new Map<string, string>(), versions = new Map<string, number>(), handoffFile = note, handoffCards = true) {
  type Handler = ($: EngineInterface, event: unknown, next: (e: SessionCompactInput) => object) => Promise<SessionCompactResult>
  const hooks = new Map<string, Handler>()
  const collect = (name: string, match: Handler | object, handler?: Handler) => {
    if (!hooks.has(name)) hooks.set(name, handler ?? match as Handler)
    return { catch() {} }
  }
  registerStopover(collect as unknown as On, { handoffCards, mode: auto ? 'auto' : 'manual', compactAt: 250000, language: 'en', handoffFile })
  const state = new Map<string, { value: unknown; version: number }>()
  let now = 0
  const timers = new Set<{ at: number; run: () => Promise<void> }>()
  const result = { messages, tokensBefore: 300000, tokensAfter: 30000 }
  const d = {
    id, disk, prompts: [] as string[], toasts: [] as string[], marks: [] as string[],
    compacts: [] as SessionCompactInput[], calls: [] as number[], draft: '',
    status: 'idle' as SessionState['status'] | undefined, tokens: 300000, onCommand: undefined as (() => void) | undefined,
    agents: [] as object[], env: new Map<string, string | undefined>(),
    records: () => (d.disk.get(logPath) ?? '').trim().split('\n').map(line => JSON.parse(line)),
    reject: () => { throw Error('compaction here runs inside a turn') },
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        const timer = [...timers].sort((a, b) => a.at - b.at)[0]
        if (!timer || timer.at > end) break
        now = timer.at
        timers.delete(timer)
        // A real clock does not wait for a callback whose host call never settles.
        await Promise.race([timer.run(), settle()])
        // The work it woke can set the next timer.
        await settle()
      }
      now = end
      await settle()
    },
  }
  const source = JSON.stringify({ type: 'user', message: { content: 'keep this' } })
  const host = {
    state: {
      get: (ref: StateAddress) => state.get(ref.key + ref.id) ?? { version: 0, value: undefined },
      set: (ref: StateAddress, value: unknown, options: { ifVersion: number }) => {
        state.set(ref.key + ref.id, { value, version: options.ifVersion + 1 })
        return { isSet: true, version: options.ifVersion + 1 }
      },
    },
    session: {
      id: async () => d.id, usage: () => ({ context: { tokens: d.tokens, window: 1000000 }, promptCache: { isWarm: true, ttl: '1h', expiresAt: 60 * MINUTE } }),
      info: () => ({ transcriptPath: '/work/main.jsonl', state: { status: d.status } }),
      compact: () => { d.calls.push(now); return d.reject() },
    },
    fs: {
      exists: async (path: string) => d.disk.has(path),
      read: async (path: string) => d.disk.get(path) ?? source,
      stat: async (path: string) => ({ kind: 'file', size: (disk.get(path) ?? source).length, version: versions.get(path) ?? 1 }),
      write: async (path: string, text: string, { ifVersion }: { ifVersion: number }) => {
        const version = disk.has(path) ? versions.get(path) ?? 1 : 0
        if (version !== ifVersion) return { isSet: false, version }
        disk.set(path, text)
        const next = (versions.get(path) ?? 0) + 1
        versions.set(path, next)
        return { isSet: true, version: next }
      },
      remove: async (path: string, { ifVersion }: { ifVersion: number }) =>
        ({ isDeleted: versions.get(path) === ifVersion && disk.delete(path), version: 0 }),
    },
    clock: { now: () => now,
      sleep: (ms: number, { signal }: { signal: AbortSignal }) => new Promise<void>(resolve => {
        const timer = { at: now + ms, run: async () => resolve() }
        timers.add(timer)
        signal.addEventListener('abort', () => timers.delete(timer))
      }),
      after: (ms: number, run: () => Promise<void>) => {
        const timer = { at: now + ms, run }
        timers.add(timer)
        return { cancel: () => timers.delete(timer) }
      },
    },
    agent: { list: async () => d.agents },
    env: {
      get: (name: string) => name === 'HOME' ? '/home/test' : d.env.get(name),
      set: async (name: string, value?: string) => { d.env.set(name, value); return {} },
    },
    prompt: { read: () => ({ text: d.draft }), submit: ({ text }: { text: string }) => { d.prompts.push(text); return {} } },
    stopoverRelay: { armPrompt() {}, status: () => ({ injected: true }), disarm() {} },
    command: { register() {}, run: async ({ args }: { args: string }) => { d.onCommand?.(); d.marks.push(args) } },
    ui: { toast: (text: string) => d.toasts.push(text), log() {} },
  } as unknown as EngineInterface
  const stopped = new AbortController()
  const dispatch = (name: string, event: object, next: (e: SessionCompactInput) => object = () => ({})) =>
    hooks.get(name)!(host, event, Object.assign((e: SessionCompactInput) => next(e), { signal: stopped.signal, origin: { plugin: 'engine' } }))
  return Object.assign(d, {
    dispatch, host, state, stopped,
    async start(before = '', load = false) {
      if (before) d.disk.set(note, before)
      if (load) await dispatch('session.load', { id }, () => ({ id }))
      else await dispatch('session.start', {})
      if (auto) await d.advance(3000)
      else await dispatch('command.run', { command: 'stopover-compact', args: '' })
      await dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
      await dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note + ' "' + heading + '"' }, () => {
        d.disk.set(note, before + heading + '\nChanged')
        versions.set(note, (versions.get(note) ?? 1) + 1)
        return {}
      })
      await dispatch('turn.complete', { reason: 'answer', answer: verified(), turnId: 't1' })
      await d.advance(0)
    },
    deliver: (mark?: string) => dispatch('session.compact',
      { trigger: mark ? 'manual' : 'auto', instructions: mark, messages }, e => { d.compacts.push(e); return result }),
  })
}

for (const status of ['idle', undefined] as const) {
  test('Masaüstü yedek yolu / ' + status, async () => {
    const d = desktopHost()
    d.reject = () => { d.status = status; throw Error('Desktop compaction unavailable') }
    await d.start()
    expect(d.marks[0]).toContain('stopover-')
    await d.deliver(d.marks[0])
    expect(d.compacts[0]?.instructions).toContain('keep this')
    expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
  })
}

// Claude Code 2.1.354 rejects with this text after a Stop until someone sends input.
const stopReason = 'the session was stopped and nobody has sent input since'
const held = () => { throw Error('HooksError: stopover: $.command.run: ' + stopReason) }

async function desktopAuto(cards = false) {
  const d = desktopHost(true, undefined, undefined, note, cards)
  const answer = async (turnId: string) => {
    await d.dispatch('turn.start', { text: 'Devam', turnId })
    await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId })
  }
  // These scenarios outlast the default host's one-hour cache.
  const breakdown = { ...summary, rawMaxTokens: 1000000, autoCompactThreshold: 967000 }
  d.host.session.usage = (async () => ({ context: { tokens: d.tokens, window: 1000000, breakdown }, promptCache: { isWarm: true, ttl: '1h' } })) as unknown as EngineInterface['session']['usage']
  await d.dispatch('session.start', {})
  // One model response and the tools it asked for.
  const step = async (tokens: number, tools = 1, turnId = 't1') => {
    d.tokens = tokens
    const usage = { input_tokens: tokens, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-fable' }
    const stream = d.dispatch('turn.step', { turnId, index: 0 }, async function* () {
      return { usage, toolUses: Array(tools).fill({ name: 'Bash', input: {} }) }
    } as never) as unknown as AsyncGenerator
    while (!(await stream.next()).done);
    for (let i = 0; i < tools; i++) await d.dispatch('tool.call', { tool: 'Bash', command: 'pwd' })
  }
  // What Claude Code does before its next request once its own limit is below the context.
  const engine = (answer: () => object = () => ({ messages, tokensBefore: d.tokens, tokensAfter: 30000 })) =>
    d.dispatch('session.compact', { trigger: 'auto', messages }, e => { d.compacts.push(e); return answer() })
  return Object.assign(d, { answer, step, engine, results: () => d.records().map(r => r.result) })
}

type Auto = Awaited<ReturnType<typeof desktopAuto>>
const percent = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'

test('Stop sonrası reddedilen komut deneme saymaz ve sonraki yanıttan sonra özetler', async () => {
  const d = await desktopAuto()
  d.onCommand = held
  await d.advance(3000)
  expect(d.results()).toEqual(['started', 'skipped:stopped'])
  expect(d.records().at(-1).error).toContain('$.command.run: ' + stopReason)
  expect(d.records()[0].error).toBeUndefined()
  expect(d.disk.has(leasePath)).toBe(false)
  // Without new input every retry would be refused too.
  await d.advance(60 * MINUTE)
  await d.dispatch('turn.start', { text: 'Yarım', turnId: 't1' })
  await d.dispatch('turn.complete', { reason: 'aborted', isAborted: true, answer: '', turnId: 't1' })
  await d.advance(60 * MINUTE)
  expect(d.results()).toEqual(['started', 'skipped:stopped'])
  expect(d.toasts).toEqual([])
  d.onCommand = undefined
  await d.answer('t2')
  await d.advance(3000)
  await d.deliver(d.marks[0])
  expect(d.results()).toEqual(['started', 'skipped:stopped', 'started', 'compacted:summarizer'])
  expect(d.records().at(-1).error).toBeUndefined()
})

test('Stop sonrası elle özet nedeni ve çıkış yolunu söyler', async () => {
  const d = desktopHost(false, undefined, undefined, note, false)
  await d.dispatch('session.start', {})
  d.onCommand = held
  await d.dispatch('command.run', { command: 'stopover-compact', args: '' })
  await d.advance(0)
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:stopped'])
  expect(d.toasts).toHaveLength(1)
  expect(d.toasts[0]).toContain('type /compact')
})

test('Komut hatası maskeli kaydedilir ve seyrelen aralıklarla yeniden denenir', async () => {
  const d = await desktopAuto()
  const secret = 'sk-ant-' + 'a1B2'.repeat(10)
  d.onCommand = () => { throw Error('queue closed\n  token=' + secret + ' ' + 'x'.repeat(500)) }
  await d.advance(3000)
  const failures = ['started', 'failed:command']
  for (const [i, minutes] of [1, 5, 10, 20].entries()) {
    expect(d.results()).toEqual(Array(i + 1).fill(failures).flat())
    await d.advance(minutes * MINUTE - 1)
    expect(d.results()).toHaveLength(2 * (i + 1))
    await d.advance(1)
  }
  for (const row of d.records().filter(r => r.result !== 'started')) {
    expect(row.error).toContain('queue closed')
    expect(row.error).not.toContain('sk-ant')
    expect(row.error).not.toContain('\n')
    expect(row.error.length).toBeLessThanOrEqual(300)
  }
  expect(d.toasts).toHaveLength(1)
  d.onCommand = undefined
  await d.advance(20 * MINUTE)
  await d.deliver(d.marks[0])
  expect(d.results().slice(-2)).toEqual(['started', 'compacted:summarizer'])
})

test('Arka plan ajanı çalışırken tur biter bitmez özetlenir ve özet ajanı adıyla bilir', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Devam', turnId: 't1' })
  d.status = 'busy'
  d.agents = [{ id: 'a1b2', description: 'depo\ntaraması', type: 'Explore', name: 'tarayici', status: 'running' },
    { id: 'c3d4', description: 'bitti', type: 'Explore', status: 'completed' }]
  // The agent is in the middle of its own tools.
  void d.dispatch('tool.call', { tool: 'Write', file_path: '/work/a', content: '', agentId: 'a1b2' }, () => new Promise(() => {}))
  await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
  // The person's message put the attempt off by a minute.
  await d.advance(MINUTE)
  expect(d.marks).toHaveLength(1)
  await d.deliver(d.marks[0])
  expect(d.results()).toEqual(['started', 'compacted:summarizer'])
  expect(d.compacts[0]?.instructions).toContain('- depo taraması (Explore, id a1b2, name tarayici)')
  expect(d.compacts[0]?.instructions).not.toContain('c3d4')
})

test('Ana tur sürerken ya da durumu bilinmezken meşgul oturum özetlenmez, boşalınca beklemeden özetlenir', async () => {
  const d = await desktopAuto()
  d.status = 'busy'
  // Loaded beside a running turn: no turn event has told the plugin that the main conversation is free.
  await d.advance(20 * MINUTE)
  expect(d.marks).toEqual([])
  expect(d.results()).toEqual(['deferred:busy'])
  d.status = 'idle'
  await d.dispatch('session.state', { status: 'idle' })
  await d.advance(3000)
  expect(d.marks).toHaveLength(1)
})

test('Ajan raporunun başlattığı tur denemeyi ertelemez, kullanıcının turu erteler', async () => {
  for (const [text, wait] of [['<task-notification>\n<task-id>a1</task-id>', 3000], ['Devam', MINUTE]] as const) {
    const d = await desktopAuto()
    await d.dispatch('turn.start', { text, turnId: 't1' })
    await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
    await d.advance(wait - 1)
    expect(d.marks).toEqual([])
    await d.advance(1)
    expect(d.marks).toHaveLength(1)
  }
})

test('Uzun turda sınır aşılınca motor turu bölmeden özetler, kendi sınırı hemen geri gelir', async () => {
  for (const previous of [undefined, '80']) {
    const d = await desktopAuto()
    d.env.set(percent, previous)
    await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
    await d.step(249999)
    expect(d.env.get(percent)).toBe(previous)
    d.agents = [{ id: 'a1b2', description: 'tarama', type: 'Explore', status: 'running' }]
    let during: string | undefined = 'unset'
    d.tokens = 300000
    await d.step(300000, 2)
    expect(d.env.get(percent)).toBe('28')
    await d.engine(() => {
      during = d.env.get(percent)
      return { messages, tokensBefore: 300000, tokensAfter: 30000 }
    })
    // An agent or a program that starts during the summary must see the person's own value.
    expect(during).toBe(previous)
    expect(d.compacts[0]?.instructions).toContain('- tarama (Explore, id a1b2)')
    expect(d.compacts[0]?.instructions).toContain(LESSONS)
    await settle()
    expect(d.records().map(r => [r.kind, r.trigger, r.result, r.backup, r.tokensBefore, r.tokensAfter])).toEqual([
      ['auto-compact', 'limit', 'started', undefined, 300000, null],
      ['auto-compact', 'limit', 'compacted:in-turn', 'transcript', 300000, 30000],
    ])
    expect(d.toasts).toHaveLength(1)
    expect(d.toasts[0]).toContain('Conversation compacted. Snapshot saved at')
    // Nothing ended the turn or sent a prompt.
    expect(d.marks).toEqual([])
    expect(d.prompts).toEqual([])
    await d.step(45000)
    await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
    await d.advance(20 * MINUTE)
    expect(d.compacts).toHaveLength(1)
    expect(d.records().at(-1).contextAfter).toBe(45000)
  }
})

test('Tur içi özet bütün paralel araçların bitmesini bekler', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  let release = () => {}
  await d.step(300000, 0)
  const gate = new Promise<void>(resolve => { release = resolve })
  // Streaming starts the tools before the response has ended.
  const stream = d.dispatch('turn.step', { turnId: 't1', index: 1 }, async function* () {
    return { usage: { input_tokens: 300000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'm' },
      toolUses: [{ name: 'Bash', input: {} }, { name: 'Bash', input: {} }] }
  } as never) as unknown as AsyncGenerator
  const response = stream.next()
  const slow = d.dispatch('tool.call', { tool: 'Bash', command: 'a' }, () => gate as never)
  await d.dispatch('tool.call', { tool: 'Bash', command: 'b' })
  await response
  expect(d.env.get(percent)).toBeUndefined()
  release()
  await slow
  expect(d.env.get(percent)).toBe('28')
})

test('Tur içi özet reddedilir, atlanır ya da hiç başlamazsa tur sürer ve sonraki deneme aralıkla gelir', async () => {
  for (const outcome of ['veto', 'hata', 'başlamadı', 'yedek yok']) {
    const d = await desktopAuto()
    const write = d.host.fs.write
    if (outcome === 'yedek yok') {
      d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
        if (path.includes('/snapshots/')) throw Error('disk')
        return write(path, text, options)
      }) as EngineInterface['fs']['write']
    }
    await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
    await d.step(300000)
    expect(d.env.get(percent)).toBe('28')
    if (outcome === 'veto') expect((await d.engine(() => ({ skip: 'PreCompact blocked' }))).skip).toBe('PreCompact blocked')
    if (outcome === 'hata') await expect(d.engine(() => { throw Error('overloaded') })).rejects.toThrow('overloaded')
    if (outcome === 'yedek yok') {
      expect((await d.engine()).skip).toContain('couldn’t save a note or backup')
      expect(d.compacts).toEqual([])
    }
    const result = { veto: 'skipped:compact', hata: 'failed:compact', başlamadı: 'skipped:engine-declined', 'yedek yok': 'skipped:no-backup' }[outcome]!
    // The engine sends its next request right away, still inside the same turn.
    await d.step(301000)
    expect(d.env.get(percent)).toBeUndefined()
    expect(d.results().filter(r => r !== 'snapshot:none')).toEqual(['started', result])
    if (outcome === 'veto') expect(d.records().at(-1).error).toBe('PreCompact blocked')
    if (outcome === 'hata') expect(d.records().at(-1).error).toContain('overloaded')
    d.host.fs.write = write
    await d.advance(MINUTE - 1)
    await d.step(302000)
    expect(d.env.get(percent)).toBeUndefined()
    await d.advance(1)
    await d.step(303000)
    expect(d.env.get(percent)).toBe('28')
    await d.engine()
    await settle()
    expect(d.results().at(-1)).toBe('compacted:in-turn')
  }
})

test('Tur içi özet yalnız Auto kipinde ve engel yokken istenir, nedeni bir kez yazılır', async () => {
  const cases: [string, string | undefined, (d: Awaited<ReturnType<typeof desktopAuto>>) => unknown][] = [
    ['kartlar', 'deferred:turn-cards', () => {}],
    ['taslak', 'deferred:draft', d => { d.draft = 'yarım' }],
    ['motor özeti kapalı', 'deferred:turn-engine-off', d => {
      d.host.session.usage = (async () => ({ context: { tokens: d.tokens, window: 1000000 }, promptCache: { isWarm: true, ttl: '1h' } })) as unknown as EngineInterface['session']['usage']
    }],
    ['yazma yasağı', 'deferred:turn-denied', d => { d.host.env.set = (async () => ({ deny: 'managed' })) as EngineInterface['env']['set'] }],
    ['eşik altı', undefined, d => { d.tokens = 200000 }],
  ]
  for (const [name, reason, prepare] of cases) {
    const d = await desktopAuto(name === 'kartlar')
    await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
    await prepare(d)
    // The cached engine reading outlives a change made before the first turn.
    await d.advance(2 * MINUTE)
    for (let i = 0; i < 3; i++) await d.step(name === 'eşik altı' ? 200000 : 300000 + i)
    expect(d.env.get(percent)).toBeUndefined()
    expect(d.disk.has(logPath) ? d.results() : []).toEqual(reason ? [reason] : [])
  }
  const manual = desktopHost(false, undefined, undefined, note, false)
  await manual.dispatch('session.start', {})
  await manual.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  await manual.dispatch('tool.call', { tool: 'Bash', command: 'pwd' })
  expect(manual.env.size).toBe(0)
})

test('Yarıda kesilen tur motor sınırını geri getirir', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  await d.step(300000)
  expect(d.env.get(percent)).toBe('28')
  await d.dispatch('turn.complete', { reason: 'aborted', isAborted: true, answer: '', turnId: 't1' })
  expect(d.env.get(percent)).toBeUndefined()
  // A Stop blocks plugin requests, so the next answer comes first.
  await d.advance(60 * MINUTE)
  expect(d.results()).toEqual(['started', 'skipped:stopped'])
  expect(d.marks).toEqual([])
  await d.answer('t2')
  await d.advance(3000)
  expect(d.marks).toHaveLength(1)
})

test('Tur içi özet sürerken Stop sonucu yitirmez ve hata sayılmaz', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  await d.step(300000)
  const { write } = d.host.fs
  await expect(d.engine(() => {
    // Claude Code cancels the host calls of a hook that was running when the person pressed Stop.
    d.host.fs.write = (async () => { throw Error('remote-cancel') }) as EngineInterface['fs']['write']
    d.stopped.abort()
    throw Error('Request was aborted')
  })).rejects.toThrow('aborted')
  const stream = d.dispatch('turn.step', { turnId: 't1', index: 1 }, async function* () { throw Error('Request was aborted') } as never) as unknown as AsyncGenerator
  await expect(stream.next()).rejects.toThrow('aborted')
  d.host.fs.write = write
  await d.dispatch('turn.complete', { reason: 'aborted', isAborted: true, answer: '', turnId: 't1' })
  await d.advance(60 * MINUTE)
  expect(d.results()).toEqual(['started', 'skipped:stopped'])
  expect(d.env.get(percent)).toBeUndefined()
  await d.answer('t2')
  await d.advance(3000)
  expect(d.marks).toHaveLength(1)
})

test('Auto kipini bekleyen motor deneme hakkı yakmaz, aralıkla yeniden denenir', async () => {
  const d = await desktopAuto()
  d.onCommand = () => { throw Error('$.command.run: the session is waiting for auto mode') }
  await d.advance(3000)
  expect(d.results()).toEqual(['started', 'skipped:host-wait'])
  await d.advance(MINUTE + 10 * 5 * MINUTE)
  expect(d.results()).toHaveLength(24)
  expect(new Set(d.results())).toEqual(new Set(['started', 'skipped:host-wait']))
  expect(d.toasts).toEqual([])
  d.onCommand = undefined
  await d.advance(5 * MINUTE)
  await d.deliver(d.marks[0])
  expect(d.results().at(-1)).toBe('compacted:summarizer')
})

test('Hatayla biten tur bir dakika sonra özetlenir', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Devam', turnId: 't1' })
  // The first minute belongs to the interrupted timer. Start from a clean crossing.
  d.tokens = 100000
  await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
  await d.dispatch('turn.start', { text: 'Devam', turnId: 't2' })
  d.tokens = 300000
  await d.dispatch('turn.complete', { reason: 'error', answer: '', turnId: 't2' })
  await d.advance(MINUTE - 1)
  expect(d.marks).toEqual([])
  await d.advance(1)
  expect(d.marks).toHaveLength(1)
})

test('Ölçüm ya da ana makine hatası nöbeti bitirmez', async () => {
  for (const fault of ['ölçüm yok', 'turda hata', 'zamanlayıcıda hata']) {
    const d = await desktopAuto()
    const usage = d.host.session.usage
    const fail = (async () => { throw Error('usage unavailable') }) as EngineInterface['session']['usage']
    if (fault === 'zamanlayıcıda hata') d.host.session.usage = fail
    else {
      if (fault === 'ölçüm yok') d.tokens = undefined as never
      else d.host.session.usage = fail
      await d.answer('t1')
    }
    await d.advance(3000)
    expect(d.marks).toEqual([])
    if (fault === 'zamanlayıcıda hata') expect(d.records().at(-1)).toMatchObject({ result: 'deferred:error', error: 'Error: usage unavailable' })
    d.tokens = 300000
    d.host.session.usage = usage
    await d.advance(5 * MINUTE)
    expect(d.results()).toContain('started')
  }
})

const never = (() => new Promise(() => {})) as never

test('Sonuçlanmayan ana araç, tur bitince Auto kipini tutmaz', async () => {
  const d = await desktopAuto()
  await d.dispatch('turn.start', { text: 'Devam', turnId: 't1' })
  void d.dispatch('tool.call', { tool: 'Bash', command: 'pwd' }, never)
  await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
  await d.advance(MINUTE)
  expect(d.marks).toHaveLength(1)
})

test('Sonuç bildirmeyen motor özeti Auto kipini on beş dakikadan uzun tutmaz', async () => {
  const d = await desktopAuto()
  void d.engine(never)
  await d.advance(14 * MINUTE)
  expect(d.marks).toEqual([])
  expect(d.results()).toEqual(['deferred:engine-compacting'])
  await d.advance(3 * MINUTE)
  expect(d.results()).toContain('started')
})

test('Hazırlıkta takılan dosya çağrısı iki dakikada bırakılır', async () => {
  const d = await desktopAuto()
  const { stat } = d.host.fs
  d.host.fs.stat = never
  await d.advance(3000)
  expect(d.marks).toEqual([])
  d.host.fs.stat = stat
  await d.advance(2 * MINUTE)
  expect(d.results()).toEqual(['started', 'failed:timeout'])
  expect(d.disk.has(leasePath)).toBe(false)
  await d.advance(MINUTE)
  expect(d.marks).toHaveLength(1)
})

test('Yanıt vermeyen özet isteği on yedi dakikada bırakılır', async () => {
  const d = await desktopAuto()
  d.host.session.compact = never
  await d.advance(3000 + 17 * MINUTE - 1)
  expect(d.results()).toEqual(['started'])
  await d.advance(1)
  expect(d.results()).toEqual(['started', 'failed:timeout'])
  d.host.session.compact = (async () => ({ messages, tokensBefore: 300000, tokensAfter: 30000 })) as EngineInterface['session']['compact']
  await d.advance(MINUTE)
  expect(d.results().at(-1)).toBe('compacted:summarizer')
})

test('Diske yazılamayan hatırlatma Auto kipini yarım dakikadan uzun tutmaz', async () => {
  const d = await desktopAuto()
  // The index of reminders goes to the store after the session state has it.
  Object.assign(d.host, { store: { set: never, delete: async () => {}, get: async () => undefined, keys: async () => [] } })
  await d.engine()
  await settle()
  // The first answer sets the new base, the second one is past the limit again.
  d.tokens = 40000
  void d.answer('t2')
  await settle()
  await d.advance(5000)
  d.tokens = 300000
  void d.answer('t3')
  await settle()
  await d.advance(15_000)
  expect(d.results()).toEqual(['compacted'])
  await d.advance(2 * MINUTE)
  expect(d.results()).toContain('started')
})

test('Tur sonunda takılan günlük yazımı aynı turun özetini engellemez', async () => {
  const d = await desktopAuto()
  await d.engine()
  await settle()
  const { stat } = d.host.fs
  const log = (answer: () => unknown) => {
    d.host.fs.stat = ((path: string) => path === logPath ? answer() : stat(path)) as EngineInterface['fs']['stat']
  }
  // The size after the compaction could not be logged, so the next turn end tries again and hangs.
  log(() => { throw Error('disk') })
  d.tokens = 40000
  await d.answer('t2')
  log(never)
  d.tokens = 300000
  void d.answer('t3')
  await settle()
  await d.advance(4000)
  d.host.fs.stat = stat
  await d.advance(MINUTE)
  expect(d.results()).toContain('started')
})

test('Kutu gönderimle boşalır ya da mesaj düşürülürse Auto tur beklemeden geri gelir', async () => {
  for (const action of ['yerel komut', 'düşen mesaj', 'yoklama sırasında düşen mesaj']) {
    const d = await desktopAuto()
    if (action === 'yoklama sırasında düşen mesaj') {
      // Only a look is pending here, not an attempt.
      d.onCommand = () => { throw Error('queue closed') }
      await d.dispatch('command.run', { command: 'stopover-compact', args: '' })
      await d.advance(0)
      d.onCommand = undefined
    } else await d.advance(1000)
    // Sending a local command empties the box without prompt.edit and starts no turn.
    if (action === 'yerel komut') await d.dispatch('prompt.edit', { inputText: '/cost' })
    else await d.dispatch('prompt.submit', { text: 'x', origin }, () => ({ drop: 'blocked' }))
    const before = d.marks.length
    await d.advance(8 * MINUTE)
    expect(d.marks.length).toBeGreaterThan(before)
  }
})

test('Sonuç yazıldıktan sonra ölçüm hata verse ya da takılsa da yeni deneme gelir', async () => {
  for (const fault of [never, (async () => { throw Error('usage unavailable') }) as never]) {
    const d = await desktopAuto()
    const { usage } = d.host.session
    d.onCommand = () => {
      d.host.session.usage = fault
      throw Error('queue closed')
    }
    await d.advance(3000).catch(() => {})
    await settle()
    expect(d.results()).toEqual(['started', 'failed:command'])
    d.host.session.usage = usage
    d.onCommand = undefined
    await d.advance(10 * MINUTE)
    expect(d.results().slice(2)).toContain('started')
  }
})

test('Özet sürerken yazılıp silinen harf, özet hata verince nöbeti bitirmez', async () => {
  const d = await desktopAuto()
  let fail = (_: unknown) => {}
  d.host.session.compact = (() => new Promise((_, reject) => { fail = reject })) as never
  await d.advance(3000)
  await d.dispatch('prompt.edit', { inputText: 'a' })
  await d.dispatch('prompt.edit', { inputText: '' })
  fail(Error('overloaded'))
  await d.advance(0)
  expect(d.results()).toEqual(['started', 'skipped:edit'])
  d.host.session.compact = (async () => ({ messages, tokensBefore: 300000, tokensAfter: 30000 })) as EngineInterface['session']['compact']
  await d.advance(5 * MINUTE)
  expect(d.results().at(-1)).toBe('compacted:summarizer')
})

test('Tur içi hata mesajlarla ya da tek uzun turda sıkı döngüye girmez', async () => {
  const fail = async (d: Auto) => {
    if (d.env.get(percent) === undefined) return 0
    await d.engine(() => { throw Error('overloaded') }).catch(() => {})
    return 1
  }
  const chat = await desktopAuto()
  let asked = 0
  for (let i = 0; i < 20; i++) {
    const turnId = 'm' + i
    await chat.dispatch('turn.start', { text: 'Devam', turnId })
    await chat.step(300000 + i, 1, turnId)
    asked += await fail(chat)
    await chat.step(300000 + i, 0, turnId)
    await chat.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId })
    await chat.advance(MINUTE / 2)
  }
  // Ten minutes of messages: at the start, after one minute and after five more.
  expect(asked).toBeLessThanOrEqual(3)

  const long = await desktopAuto()
  await long.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  asked = 0
  for (let i = 0; i < 24 * 12; i++) {
    await long.step(300000 + i)
    asked += await fail(long)
    await long.advance(5 * MINUTE)
  }
  expect(asked).toBe(6)
  await long.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
  await long.advance(3000)
  expect(long.marks).toHaveLength(1)
})

test('Yanıtsız kalan elle özet Auto kipini tutmaz', async () => {
  const d = await desktopAuto()
  d.host.session.compact = never
  await d.dispatch('command.run', { command: 'stopover-compact', args: '' })
  await d.advance(17 * MINUTE)
  expect(d.records().at(-1)).toMatchObject({ kind: 'manual', result: 'failed:timeout' })
  await d.advance(2 * MINUTE)
  expect(d.records().at(-1)).toMatchObject({ kind: 'auto-compact', result: 'started' })
})

test('Geç yanıtlanan sınır yazımı değeri düşük bırakmaz ve elle /compact işini sahiplenmez', async () => {
  const d = await desktopAuto()
  const { set } = d.host.env
  let release = () => {}
  let calls = 0
  d.host.env.set = (async (name: string, value?: string) => {
    if (!calls++) await new Promise<void>(resolve => { release = resolve })
    return set(name, value)
  }) as EngineInterface['env']['set']
  await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  const running = d.step(300000)
  await settle()
  // The turn waits three seconds for this at most.
  await d.advance(3000)
  await running
  await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
  release()
  await settle()
  expect(d.env.get(percent)).toBeUndefined()
  await d.dispatch('session.compact', { trigger: 'manual', messages }, () => ({ messages, tokensBefore: 300000, tokensAfter: 30000 }))
  await settle()
  expect(d.records().at(-1)).toMatchObject({ kind: 'official', result: 'compacted' })
})

test('Sınır ana sohbet için düşükken arka plan ajanı özetlenmez', async () => {
  const d = await desktopAuto()
  const agent = () => d.dispatch('session.compact', { trigger: 'auto', messages, agentId: 'a1' }, () => ({ messages }))
  await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
  expect((await agent()).skip).toBeUndefined()
  await d.step(300000)
  expect((await agent()).skip).toBeDefined()
  await d.engine()
  expect((await agent()).skip).toBeUndefined()
})

test('Erteleme nedeni değiştikçe bir kez yazılır', async () => {
  const d = await desktopAuto()
  await d.answer('t1')
  d.draft = 'yarım'
  await d.advance(31 * MINUTE)
  expect(d.results()).toEqual(['deferred:draft'])
  d.draft = ''
  d.status = 'waiting'
  await d.advance(10 * MINUTE)
  expect(d.results()).toEqual(['deferred:draft', 'deferred:busy'])
  expect(d.records().at(-1)).toMatchObject({ kind: 'auto-compact', trigger: 'limit', tokensBefore: 300000, session: id })
  // The history names it without crowding out the last results of the band.
  const status = await d.dispatch('command.run', { command: 'stopover', args: '' }) as unknown as { text: string }
  expect(status.text).toContain('postponed')
})

const refuse = (d: Auto, part: string) => {
  const { write } = d.host.fs
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    if (path.includes(part)) throw Error('disk')
    return write(path, text, options)
  }) as EngineInterface['fs']['write']
}
const whenLeased = (d: Auto, then: () => void) => {
  const { write } = d.host.fs
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    if (path === leasePath) then()
    return write(path, text, options)
  }) as EngineInterface['fs']['write']
}
const cardTurn = async (d: Auto, reason: string) => {
  await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
  await d.dispatch('turn.complete', { reason, isAborted: reason === 'aborted', answer: '', turnId: 't1' })
}

// Every result Stopover can write, and what brings Auto back while the context is still past the limit.
// timer: on its own. Otherwise the event that does it: answer or turn (the running turn ends).
// done: compacted, or another conversation. user: only a button or a typed command ends this way.
// tests/release.test.mjs fails when the code writes a result that is missing here.
const outcomes: Record<string, { next: 'timer' | 'answer' | 'turn' | 'done' | 'user'; cards?: boolean; cause?: (d: Auto) => unknown }> = {
  'compacted': { next: 'done', cause: async d => { await d.engine(); await settle() } },
  'compacted:summarizer': { next: 'done', cause: async d => { await d.advance(3000); await d.deliver(d.marks[0]) } },
  'compacted:in-turn': { next: 'done', cause: async d => {
    await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
    await d.step(300000)
    await d.engine()
    await settle()
  } },
  'compacted:detected': { next: 'done', cause: async d => { await d.advance(3000); d.tokens = 40000; await d.advance(2 * MINUTE) } },
  'compacted:by-other': { next: 'done', cause: async d => { await d.advance(3000); await d.engine(); await settle() } },
  'saved:engine-compacted': { next: 'done' },
  'skipped:session-changed': { next: 'done', cause: async d => { await d.advance(3000); await d.dispatch('session.load', { id: 'other' }, () => ({ id: 'other' })) } },
  'skipped:blocked': { next: 'timer', cause: async d => { whenLeased(d, () => { d.draft = 'yarım' }); await d.advance(3000) } },
  'skipped:command': { next: 'timer', cause: async d => { await d.advance(3000); d.draft = 'yarım'; await d.deliver(d.marks[0]) } },
  'skipped:host-wait': { next: 'timer', cause: async d => { d.onCommand = () => { throw Error('the session is waiting for auto mode') }; await d.advance(3000) } },
  'skipped:other-process': { next: 'timer', cause: async d => {
    d.disk.set(leasePath, JSON.stringify({ owner: 'other', attempt: 'x', expiresAt: 5 * MINUTE }))
    await d.advance(3000)
  } },
  'skipped:lease-error': { next: 'timer', cause: async d => { refuse(d, '/leases/'); await d.advance(3000) } },
  'skipped:no-backup': { next: 'timer', cause: async d => { refuse(d, '/snapshots/'); await d.advance(3000) } },
  'skipped:compact': { next: 'timer', cause: async d => {
    await d.advance(3000)
    await d.dispatch('session.compact', { trigger: 'manual', instructions: d.marks[0], messages }, () => ({ skip: 'PreCompact blocked' }))
  } },
  'skipped:engine-declined': { next: 'turn', cause: async d => {
    await d.dispatch('turn.start', { text: 'Uzun iş', turnId: 't1' })
    await d.step(300000)
    await d.step(300000, 0)
  } },
  'skipped:engine-compacted': { next: 'timer', cause: async d => {
    // Claude Code starts its own compaction during the backup, and a hook then vetoes it.
    const { stat } = d.host.fs
    let veto = (_: object) => {}
    d.host.fs.stat = (async (path: string) => {
      if (path === '/work/main.jsonl') {
        d.host.fs.stat = stat
        void d.engine(() => new Promise(resolve => { veto = resolve }))
      }
      return stat(path)
    }) as EngineInterface['fs']['stat']
    await d.advance(3000)
    await settle()
    veto({ skip: 'PreCompact blocked' })
    await settle()
  } },
  'skipped:interrupted': { next: 'timer', cards: true, cause: async d => { await d.advance(3000); await cardTurn(d, 'aborted') } },
  'failed:card-submit': { next: 'timer', cards: true, cause: async d => { d.host.prompt.submit = (async () => ({ drop: 'blocked' })) as never; await d.advance(3000) } },
  'failed:command': { next: 'timer', cause: async d => { d.onCommand = () => { throw Error('queue closed') }; await d.advance(3000) } },
  'failed:compact': { next: 'timer', cause: async d => { d.reject = () => { throw Error('network') }; await d.advance(3000 + 155_000) } },
  'failed:timeout': { next: 'timer', cause: async d => { await d.advance(3000 + 4 * MINUTE) } },
  'failed:preparation': { next: 'timer', cause: async d => {
    const { usage } = d.host.session
    d.host.session.usage = (async (args?: { breakdown?: string }) => {
      if (d.disk.has(logPath)) d.host.session.usage = usage
      if (!args && ++calls === 2) throw Error('usage unavailable')
      return usage(args as never)
    }) as EngineInterface['session']['usage']
    let calls = 0
    await d.advance(3000)
  } },
  'skipped:stopped': { next: 'answer', cause: async d => { d.onCommand = held; await d.advance(3000) } },
  'skipped:cold-cache': { next: 'answer', cards: true, cause: async d => {
    const { usage } = d.host.session
    whenLeased(d, () => { d.host.session.usage = (async () => ({ ...await usage(), promptCache: { isWarm: false, ttl: '1h' } })) as EngineInterface['session']['usage'] })
    await d.advance(3000)
  } },
  'skipped:user-turn': { next: 'turn', cause: async d => { await d.advance(3000); await d.dispatch('turn.start', { text: 'Devam', turnId: 't1' }) } },
  'skipped:edit': { next: 'timer', cause: async d => { await d.advance(3000); await d.dispatch('prompt.edit', { inputText: 'y' }) } },
  // The button starts its own compaction in place of the waiting one.
  'skipped:replaced': { next: 'user' },
  'cleared': { next: 'user' }, 'saved:note': { next: 'user' }, 'saved:unchanged': { next: 'user' }, 'waiting:handoff': { next: 'user' },
  'failed:note': { next: 'user' }, 'failed:clear': { next: 'user' }, 'failed:reminder': { next: 'user' },
  'skipped:clear': { next: 'user' }, 'skipped:handoff-not-cleared': { next: 'user' },
}

for (const [result, { next, cards, cause }] of Object.entries(outcomes)) {
  if (!cause) continue
  test('Sınır üstündeki her sonucun devamı vardır / ' + result, async () => {
    const d = await desktopAuto(cards)
    const host = { fs: { ...d.host.fs }, session: { ...d.host.session }, prompt: { ...d.host.prompt } }
    const { reject } = d
    await cause(d)
    const rows = d.results().filter(r => !/^(?:started|snapshot:|card:|deferred:)/.test(r))
    expect(rows.at(-1)).toBe(result)
    // The cause goes away. The context stays past the limit unless it was compacted.
    Object.assign(d.host.fs, host.fs)
    Object.assign(d.host.session, host.session)
    Object.assign(d.host.prompt, host.prompt)
    Object.assign(d, { reject, onCommand: undefined, draft: '', status: 'idle' })
    const starts = () => d.results().filter(r => r === 'started').length
    const before = starts()
    if (next === 'done') {
      d.tokens = 40000
      await d.answer('t9')
      await d.advance(60 * MINUTE)
      return expect(starts()).toBe(before)
    }
    if (next !== 'timer') {
      await d.advance(60 * MINUTE)
      expect(starts()).toBe(before)
      if (next === 'answer') await d.answer('t9')
      if (next === 'turn') await d.dispatch('turn.complete', { reason: 'answer', answer: 'Bitti', turnId: 't1' })
    }
    await d.advance(20 * MINUTE)
    expect(starts()).toBeGreaterThan(before)
  })
}

test('Elle başlatılan iş özetleyemezse Auto bir dakika sonra devralır', async () => {
  const d = await desktopAuto()
  d.onCommand = () => { throw Error('queue closed') }
  await d.dispatch('command.run', { command: 'stopover-compact', args: '' })
  await d.advance(0)
  expect(d.records().at(-1)).toMatchObject({ kind: 'manual', result: 'failed:command' })
  d.onCommand = undefined
  await d.advance(MINUTE + 3000)
  expect(d.records().at(-1)).toMatchObject({ kind: 'auto-compact', result: 'started' })
})

test('Komut içindeki özet hatası da nedeniyle kaydedilir', async () => {
  const d = await desktopAuto()
  await d.advance(3000)
  await d.dispatch('session.compact', { trigger: 'manual', instructions: d.marks[0], messages }, () => { throw Error('API Error: overloaded') })
  expect(d.records().at(-1)).toMatchObject({ result: 'failed:command', error: 'Error: API Error: overloaded' })
})

for (const status of ['busy', 'waiting', 'idle', undefined] as const) {
  test('Geçici hata masaüstü kuyruğuna girmez / ' + status, async ($, on) => {
    const d = engine(on, $)
    d.onCompact = async () => { d.status = status; throw Error('network error') }
    await start($)
    await command($, 'stopover-compact')
    await completeCard($, d)
    expect(d.records().map(r => r.result)).toEqual(['started'])
    d.status = 'idle'
    d.onCompact = undefined
    await d.clock.advance(5000)
    expect(d.records().at(-1).result).toBe('compacted:summarizer')
  })
}

for (const cause of ['boş', 'yazma', 'geri okuma', 'kart sırasında değişti']) {
  test('Görüntü hatasında transkript yolu kullanılır / ' + cause, async ($, on) => {
    const d = engine(on, $)
    d.measure(270000)
    d.writeError = cause === 'yazma'
    if (d.writeError) d.file = heading
    d.corrupt = cause === 'geri okuma'
    if (cause === 'boş') d.source = 'bad\n{}'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    if (cause === 'kart sırasında değişti') d.corrupt = true
    await completeCard($, d)
    expect(d.compacts).toHaveLength(1)
    if (cause === 'boş') {
      expect(d.compacts[0]?.instructions).toContain('Transcript pointer')
      expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:pointer', 'compacted:summarizer'])
    } else {
      expect(d.compacts[0]?.instructions).toBe(SUMMARY + '\n\nSession handoff card:\n' + heading +
        '\nChanged\n\nFull transcript: ' + d.transcript + '. If a detail is missing, read it from there instead of guessing.\n\n' + LESSONS)
      expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:none', 'compacted:summarizer'])
    }
    expect(await $.session.compact({ trigger: 'auto', messages })).toEqual(d.result)
    expect(d.compacts).toHaveLength(2)
    expect(d.compacts[1]?.instructions).toBeUndefined()
  })
}

sdkTest('Yedek hiç dönmezse motor sonucu ikinci sürenin sonunda yedeksiz döner', async ($, on) => {
  const d = engine(on, $)
  await start($)
  let release!: () => void
  d.fallbackGate = d.transcriptGate = new Promise<void>(resolve => { release = resolve })
  let result: SessionCompactResult | undefined
  const compacting = $.session.compact({ trigger: 'auto', messages }).then(value => { result = value })
  await d.clock.advance(5000)
  await d.clock.settle()
  expect(d.compacts).toHaveLength(1)
  await d.clock.advance(4999)
  expect(result).toBeUndefined()
  await d.clock.advance(1)
  await d.clock.settle()
  const returned = result
  release()
  await compacting
  await d.clock.settle()
  expect(returned).toEqual(d.result)
  expect(d.records().filter(r => r.result === 'compacted').map(r => r.backup)).toEqual(['none'])
  expect((await send($, 'next')).context).toEqual(['This session was compacted.'])
})

for (const phase of ['ilk beklemede', 'motor başladıktan sonra']) {
  test('Reddedilen yedek motor sonucunu engellemez ve bir kez kaydedilir / ' + phase, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    d.host.session.info = async () => { await gate; throw Error('disk') }
    const write = d.host.fs.write
    d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
      if (path.endsWith('-fallback.md')) throw Error('disk')
      return write(path, text, options)
    }) as typeof write
    const logs: string[] = []
    d.host.ui.log = text => {
      if (text.includes('transcript path')) throw Error('logger')
      if (text.includes('logger')) logs.push(text)
    }
    const compacting = d.deliver()
    await clock.settle()
    await d.advance(phase === 'ilk beklemede' ? 4999 : 5000)
    await clock.settle()
    expect(d.compacts).toHaveLength(phase === 'ilk beklemede' ? 0 : 1)
    release()
    expect(await compacting).toEqual({ messages, tokensBefore: 300000, tokensAfter: 30000 })
    expect(d.compacts).toHaveLength(1)
    expect(logs).toHaveLength(1)
    await clock.settle()
    expect(d.records().at(-1)).toMatchObject({ result: 'compacted', backup: 'none' })
  })
}

test('Deneme kimliği alınamazsa motor yine çalışır', async () => {
  const d = desktopHost()
  d.host.clock.now = async () => { throw Error('clock') }
  expect((await d.deliver()).skip).toBeUndefined()
  expect(d.compacts).toHaveLength(1)
})

test('Oturum kimliği takılsa da iki bekleme süresi aşılmaz', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  d.host.session.id = () => new Promise(() => {})
  let result: SessionCompactResult | undefined
  void d.deliver().then(value => { result = value })
  await d.advance(5000)
  await clock.settle()
  expect(d.compacts).toHaveLength(1)
  await d.advance(5000)
  await clock.settle()
  expect(result).toEqual({ messages, tokensBefore: 300000, tokensAfter: 30000 })
})

test('clock.after reddedilse ve uyku kurulamazsa yedek beklenmez', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  d.host.clock.after = () => { throw Error('refused') }
  d.host.clock.sleep = async () => { throw Error('refused') }
  d.host.session.info = () => new Promise(() => {})
  let result: SessionCompactResult | undefined
  void d.deliver().then(value => { result = value })
  await clock.settle()
  expect(d.compacts).toHaveLength(1)
  expect(result).toEqual({ messages, tokensBefore: 300000, tokensAfter: 30000 })
})

test('Günlük yazımı takılsa da motor sonucu ve ilk istemin hatırlatması hazırdır', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const write = d.host.fs.write
  let blocked = false
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    if (path !== logPath) return write(path, text, options)
    blocked = true
    return new Promise(() => {})
  }) as typeof write
  let result: SessionCompactResult | undefined
  void d.deliver().then(value => { result = value })
  await clock.settle()
  expect(blocked).toBe(true)
  expect(result).toEqual({ messages, tokensBefore: 300000, tokensAfter: 30000 })
  const reply = await d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as { context?: string[] }
  expect(reply.context?.[0]).toContain('/snapshots/')
})

// The SDK test kit skips a hook that forwards an empty messages array.
for (const late of ['transkript', 'canlı mesajlar']) {
  test('Boş olay mesajlarıyla geç okuma yedeğe girmez / ' + late, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const read = d.host.fs.read
    let reading = ''
    d.host.fs.read = (async (path: string) => {
      if (path !== '/work/main.jsonl') return read(path)
      if (late !== 'transkript') return 'bad'
      reading = 'transkript'
      await gate
      return JSON.stringify({ type: 'user', message: { content: 'after compact' } })
    }) as typeof read
    d.host.session.messages = (async () => {
      reading = 'canlı mesajlar'
      await gate
      return [{ role: 'user' as const, text: 'after compact', toolUses: [] }]
    }) as unknown as typeof d.host.session.messages
    const compacting = d.dispatch('session.compact', { trigger: 'auto', messages: [] }, e => {
      d.compacts.push(e)
      return { messages }
    })
    await clock.settle()
    expect(reading).toBe(late)
    await d.advance(4999)
    expect(d.compacts).toHaveLength(0)
    await d.advance(1)
    await clock.settle()
    expect(d.compacts).toHaveLength(1)
    release()
    expect(await compacting).toEqual({ messages })
    await clock.settle()
    expect([...d.disk.keys()].filter(path => path.includes('/snapshots/'))).toEqual([])
    expect(d.records().at(-1)).toMatchObject({ result: 'compacted', backup: 'none' })
    const reply = await d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as { context?: string[] }
    expect(reply.context?.[0]).toContain('Full transcript: /work/main.jsonl')
    expect(reply.context?.[0]).not.toContain('Snapshot:')
  })
}

test('İkinci süre sonunda oturum değişirse hatırlatma kaynak oturuma döner', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const info = d.host.session.info
  d.host.session.info = () => new Promise(() => {})
  const read = d.host.fs.read
  d.host.fs.read = (async (path: string) => path.endsWith('-fallback.md') ? new Promise<never>(() => {}) : read(path)) as typeof read
  const compacting = d.deliver()
  await clock.settle()
  await d.advance(5000)
  await clock.settle()
  const getId = d.host.session.id
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  d.host.session.id = async () => { await gate; return d.id }
  await d.advance(5000)
  await compacting
  d.host.session.id = getId
  d.host.session.info = info
  d.id = 'other'
  await d.dispatch('session.start', {})
  release()
  const prompt = () => d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as Promise<{ context?: string[] }>
  expect((await prompt()).context).toBeUndefined()
  d.id = id
  await d.dispatch('session.start', {})
  expect((await prompt()).context?.[0]).toContain('This session was compacted.')
  expect((await prompt()).context).toBeUndefined()
})

test('Yavaş diskte motor özeti beklemez, geç biten görüntü hatırlatmaya girer', async ($, on) => {
  const d = engine(on, $)
  await start($)
  let release = () => {}
  d.replaceTranscript = true
  d.source = JSON.stringify({ type: 'user', message: { content: 'before compact' } })
  d.transcriptGate = new Promise<void>(resolve => { release = resolve })
  const compacting = $.session.compact({ trigger: 'auto', messages })
  await d.clock.advance(4999)
  expect(d.compacts).toHaveLength(0)
  await d.clock.advance(1)
  await d.clock.settle()
  expect(d.compacts).toHaveLength(1)
  release()
  expect(await compacting).toEqual(d.result)
  const saved = [...d.disk.keys()].find(path => path.includes('/snapshots/'))
  expect(saved).toBeDefined()
  expect(d.disk.get(saved!)).toContain('Devam')
  expect(d.disk.get(saved!)).not.toContain('after compact')
  expect((await send($, 'next')).context?.join('\n')).toContain(saved!)
})

test('Alt ajan atlanır, motorun reddettiği ana özetin görüntüsü korunur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages, agentId: 'other' })
  expect(d.disk.size).toBe(0)
  d.result = { skip: 'busy' }
  expect(await $.session.compact({ trigger: 'manual', messages })).toEqual(d.result)
  expect([...d.disk.values()][0]).toContain('keep this')
  expect((await send($, 'next')).context).toBeUndefined()
})

test('Son 4 MiB okunur, kart dışındaki metin özetleyiciye gitmez', async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  d.measure(270000)
  const size = 4 * 1024 * 1024
  d.source = 'x'.repeat(size + 5) + '\n' + d.source
  d.file = '## Other\nUnrelated\n'
  await start($)
  await command($, 'stopover-compact', 'focus')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await edit('Unrelated', 'Unrelated\n\n' + heading + '\nDecision')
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
  await replaceNote($, d, heading + '\nDecision')
  await finish($, handedOff)
  await d.clock.settle()
  d.file += '\nEdited elsewhere'
  await d.clock.advance(4000)
  expect(d.clears).toEqual([0])
  expect((await send($, 'next')).context).toBeUndefined()
})

for (const kind of ['compact', 'handoff']) {
  test('Komşu bölümü değiştiren Edit reddedilir ve model düzeltir / ' + kind, async ($, on) => {
    const d = engine(on, $)
    const edit = noteEditor(on, $, d)
    d.measure(270000)
    d.file = heading + '\nOld\n## Other\nKeep'
    await start($)
    await command($, 'stopover-' + kind)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    expect((await edit('Old\n## Other\nKeep', 'New\n## Other\nChanged')).deny).toContain('## Other')
    expect((await write($, heading + '\nNew')).deny).toContain('Use Edit')
    expect(d.file).toBe(heading + '\nOld\n## Other\nKeep')
    expect((await edit('Old', 'New')).deny).toBeUndefined()
    await finish($, kind === 'compact' ? verified() : handedOff)
    await d.clock.settle()
    if (kind === 'handoff') await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect(d.records().map(r => r.result)).toEqual(['started', kind === 'compact' ? 'compacted:summarizer' : 'cleared'])
    expect(d.file).toBe(heading + '\nNew\n## Other\nKeep')
  })
}

test('Mevcut yabancı ilk bölüm özete girmez', async ($, on) => {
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
  expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'snapshot' })
  expect(d.compacts[0]?.instructions).not.toContain(foreign)
  expect(d.compacts[0]?.instructions).toContain('keep this')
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
  await replaceNote($, d, heading + '\nDecision')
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
  await d.clock.advance(10 * MINUTE + 1)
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
    await finishHandoff($, d)
    if (source === 'clear') await d.clock.advance(10 * MINUTE + 1)
    await $.classic.SessionStart({ source, session_id: d.id })
    const expired = source !== 'startup'
    expect(d.records().map(row => row.result)).toEqual(expired
      ? ['started', source === 'resume' ? 'skipped:session-changed' : 'skipped:handoff-not-cleared'] : ['started'])
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect((await send($, 'next')).context).toEqual(expired ? undefined : ['Handoff note: ' + note + '\n' + heading + '\nDecision'])
  })
}

test('Mesaj sırasında tamamlanan özet tek başarı yazar', withRelay, async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  await start($)
  let result: SessionCompactResult | undefined
  d.onCompact = async () => {
    await send($, 'dur')
    result = d.result
    return result
  }
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect(result).toEqual(d.result)
  expect(d.compacts).toHaveLength(1)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
  expect(d.toasts).toEqual(['Not alındı ve sohbet özetlendi.'])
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
  test('Masaüstü kuyruğunda / ' + change, async () => {
    const d = desktopHost()
    const intro = '## Other\nKeep\n'
    await d.start((change === 'diğer kart silindi' ? peer : '') + intro)
    const file = d.disk.get(note)!
    if (change === 'diğer kart silindi') d.disk.set(note, file.replace(peer, ''))
    if (change === 'diğer kart eklendi') d.disk.set(note, peer + file)
    if (change === 'başka bölüm değişti') d.disk.set(note, file.replace('Keep', 'Changed'))
    const missing = change === 'kendi kartı silindi'
    if (missing) d.disk.set(note, intro)
    expect(d.marks).toHaveLength(1)
    expect((await d.deliver(d.marks[0])).skip).toBeUndefined()
    expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: missing ? 'snapshot' : 'verified' })
    expect(d.compacts).toHaveLength(1)
    expect(d.compacts[0]?.instructions?.includes(heading)).toBe(!missing)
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
  expectSnapshotCompact(d)
})

for (const handoffFile of [vault + 'Son-Oturum.md', vault + 'Türkçe.md', vault + 'Türkçe.md'.normalize('NFD')]) {
  test('Yeni özel not diskte doğrulanır / ' + handoffFile, { options: { handoffFile } }, async ($, on) => {
    const d = engine(on, $)
    await start($)
    expect((await command($, 'stopover')).text).toContain(handoffFile)
    await command($, 'stopover-compact')
    await d.clock.settle()
    expect(d.contexts[0]?.[0]).toContain('at ' + handoffFile + '.')
    expect(d.disk.get(handoffFile)).toContain(' · Stopover · abcd1234')
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, heading + '\nYeni', handoffFile)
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
  expectSnapshotCompact(d)
})

for (const changed of [false, true]) {
  test('YAML üstbilgisi ' + (changed ? 'değişirse özet sürer' : 'korunursa kart eklenir'), async ($, on) => {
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
    expect(d.compacts).toHaveLength(1)
    expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
    expect(d.compacts[0]?.instructions).toContain(heading)
  })
}

for (const cause of ['izin', 'doğrulama', 'iCloud']) {
  test('Okunamayan notta yedekle özet / ' + cause, async ($, on) => {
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
    expectSnapshotCompact(d)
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
      if (inside) expect((await edit(oldText, newText)).deny).toContain('Only change')
      else d.file = d.file.replace(oldText, newText)
      await edit('A2', 'A3')
      await finish($, verified())
      await d.clock.settle()
      expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
      expect(d.compacts[0]?.instructions).toContain('A3')
      expect(d.file?.includes(oldText)).toBe(inside)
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
  const failure = await noteTool($).catch(error => String(error))
  expect(failure).toContain('no implementation for tool.call')
  d.file = peer + d.file
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().map(r => r.result)).toEqual(['started', 'card:others-changed-kept', 'card:unchanged', 'compacted:summarizer'])
  expect(d.records().at(-1).card).toBe('previous')
  expect(d.compacts[0]?.instructions).toContain('A2')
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
  test('Araçtan ' + (pre ? 'önce' : 'sonra') + ' okuma başarısızsa pencere dışındaki değişiklik yok sayılır', async ($, on) => {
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
    expect((await noteTool($)).result).toMatchObject({ stdout: 'ok' })
    d.readError = false
    d.file = d.file.replace(peer, '')
    await edit('A1', 'A2')
    await finish($, verified())
    await d.clock.settle()
    expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
    expect(d.compacts[0]?.instructions).toContain('A2')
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
  const edit = noteEditor(on, $, d)
  const second = '## İkinci · efgh5678'
  d.file = heading + '\nA1\n' + second + '\nB1'
  for (const [session, line, old, next, other] of [[id, heading, 'A1', 'A2', 'B1'], ['efgh5678-1234', second, 'B1', 'B2', 'A2']] as const) {
    d.id = session
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
    await edit(old, next)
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

test('Odaktan kopyalanan işaretler eski kartı yeni göstermez', async ($, on) => {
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
  expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'previous' })
  expect(d.compacts[0]?.instructions).toContain('Eski')
})

for (const action of ['compact', 'handoff']) {
  for (const own of [false, true]) {
    test('Doğrulamadan sonra ' + (own ? 'kendi kartı' : 'diğer kart') + ' silinirse / ' + action, async ($, on) => {
      const d = engine(on, $)
      const edit = noteEditor(on, $, d)
      d.file = peer
      await start($)
      await command($, 'stopover-' + action)
      await d.clock.settle()
      await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
      const block = heading + '\nYeni'
      await edit('B1', 'B1\n' + block)
      d.afterNoteRead = () => {
        d.afterNoteRead = undefined
        d.file = own ? peer : block
      }
      await finish($, action === 'compact' ? verified() : handedOff)
      await d.clock.settle()
      if (action === 'compact') {
        expect(d.compacts).toHaveLength(1)
        expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: own ? 'snapshot' : 'verified' })
      } else {
        expect(d.clears).toHaveLength(own ? 0 : 1)
        if (own) expect(d.records().at(-1).result).toBe('waiting:handoff')
      }
    })
  }

  test('Doğrulamadan sonra başka oturum kart ekleyebilir / ' + action, async ($, on) => {
    const d = engine(on, $)
    await start($)
    await command($, 'stopover-' + action)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, heading + '\nYeni')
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
    const edit = noteEditor(on, $, d)
    d.file = '## B\nKoru  \n'
    await start($)
    await command($, 'stopover-' + action)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await edit('Koru  ', 'Koru  \n' + heading + '\nYeni')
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
    await replaceNote($, d, heading + '\nDecision')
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

test('Motor özeti bekleyen özet isteğini kapatır', { options: { language: 'en' } }, async ($, on) => {
  const d = engine(on, $)
  d.measure(270000)
  d.onCompact = async () => {
    await $.session.compact({ trigger: 'auto', messages })
    return d.result
  }
  await start($)
  await command($, 'stopover-compact')
  await d.clock.advance(1)
  await completeCard($, d)
  expect(d.compacts.map(e => e.trigger)).toEqual(['plugin', 'auto'])
  expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'compacted:by-other'])
  expect(d.toasts).toEqual(['Note saved. Claude Code compacted the conversation in the meantime.'])
})

test('Motor özeti masaüstü kuyruğunu kapatır', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.start()
  expect(d.marks[0]).toContain('stopover-')
  await d.deliver()
  expect((await d.deliver(d.marks[0])).skip).toBeDefined()
  await d.advance(121000)
  await clock.settle()
  expect(d.compacts.map(e => e.trigger)).toEqual(['auto'])
  expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'compacted:by-other'])
  expect(d.toasts).toEqual(['Note saved. Claude Code compacted the conversation in the meantime.'])
})

for (const reason of ['user-turn', 'session-changed', 'edit']) {
  test('Yarıda kalan kart tek iptal satırı yazar / ' + reason, async ($, on) => {
    const d = engine(on, $)
    d.file = heading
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
    await replaceNote($, d, heading + '\nDecision')
    await finish($, handedOff)
    await d.clock.settle()
    expect(d.records().map(r => [r.session, r.result])).toEqual([[id, 'started'], [id, 'skipped:' + reason]])
    expect(d.clears).toEqual([])
  })
}

for (const state of ['taze', 'değişmedi', 'sonraki yanıt', 'sonradan değişti', 'sıcak', 'anahtarsız', 'yinelenen']) {
  test('Devir son yanıtın kartını denetler / ' + state, async ($, on) => {
    const d = engine(on, $)
    const edit = noteEditor(on, $, d)
    d.measure(300000)
    await start($)
    if (state !== 'anahtarsız') {
      await command($, 'stopover-note')
      await completeCard($, d)
    }
    d.file = heading + '\nEski\n' + peer
    await $.turn.start({ text: 'devam', turnId: 't1' })
    d.file = d.file.replace('B1', 'B2')
    if (state !== 'değişmedi') {
      const updated = d.file.replace('Eski', 'Yeni')
      if (state === 'anahtarsız') d.file = updated
      else await edit('Eski', 'Yeni')
    }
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
  d.file = '## Kayıp'
  await finish($, 'Eksik')
  await d.clock.advance(61 * MINUTE)
  expect(d.records().at(-1).result).toBe('failed:note')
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
    // Seven minutes is the guard behind every step of Auto. It has tests of its own.
    if (e.ms !== 420_000) $.ui.log('timer:' + e.ms, { to: 'debug' })
    return next(e)
  })
} }

function typeDraft($: Engine, inputText = 'd') {
  const prompt = $.prompt as typeof $.prompt & { edit: EngineCall<'prompt.edit'> }
  return prompt.edit({ text: '', cursor: 0, start: 0, end: 0, inputText, origin })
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
      d.measure(250000)
      await start($)
      await finish($)
      await d.clock.advance(2999)
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      // The two-minute timer guards the preparation.
      expect(d.delays).toEqual([3000, 3000, 2 * MINUTE, 5 * MINUTE])
      expect(d.prompts).toEqual([language === 'tr' ? autoPrompt : 'Stopover: past the alert limit. Saving a note, then compacting the conversation.'])
      expect(d.contexts[0]?.[0]).toContain("Update this session's section in the handoff note")
      expect(changes.at(-1)?.auto).toBeNull()
      expect(d.range).toEqual([0, d.source.length])
      expect(d.compacts).toEqual([])
      await completeCard($, d)
      expect(d.toasts).toEqual([language === 'tr' ? 'Not alındı ve sohbet özetlendi.'
        : 'Note saved and the conversation compacted.'])
      expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
        ['auto-compact', 'limit', 'started'], ['auto-compact', 'limit', 'compacted:summarizer'],
      ])
      expect(changes.at(-1)).toMatchObject({ auto: null, afterCompact: true, cardKeys: ['abcd1234'], lastCompactAfter: 0, awaitingContext: true })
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
    if (reset === 'motor özeti' || reset === 'Stopover özeti') {
      d.measure(160000)
      await finish($)
      d.measure(300000)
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

for (const block of ['taslak', 'meşgul', 'araç', 'eşik altı', 'tur', 'yazma', 'oturum değişti', 'clear']) {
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
    if (block === 'taslak') d.draft = 'devam'
    if (block === 'meşgul') d.status = 'waiting'
    if (block === 'eşik altı') d.measure(249999)
    if (block === 'tur') await $.turn.start({ text: 'devam', turnId: 't1' })
    if (block === 'yazma') await typeDraft($)
    if (block === 'oturum değişti') d.id = 'other'
    if (block === 'clear') await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([])
    expect(d.toasts).toEqual([])
    expect(d.records().map(r => [r.kind, r.result, r.tokensBefore])).toEqual(block === 'taslak' ? [['auto-compact', 'deferred:draft', 300000]]
      : block === 'meşgul' || block === 'araç' ? [['auto-compact', 'deferred:busy', 300000]] : [])
    const interrupted = block === 'tur' || block === 'yazma'
    if (interrupted) expect(changes.at(-1)?.auto).toMatchObject({ attempts: 0, nextAt: 61000 })
    else expect(changes.at(-1)?.auto).toBeNull()
    await running
    d.draft = ''
    d.status = 'idle'
    d.id = id
    d.measure(300000)
    await finish($)
    if (interrupted) {
      await d.clock.advance(56999)
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
    } else await d.clock.advance(3000)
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
    await replaceNote($, d, d.file + '\nGüncel')
    await finish($)
    await d.clock.advance(2999)
    expect(d.records().map(r => [r.kind, r.result])).toEqual([['note', 'started'], ['note', 'saved:note']])
    if (outcome === 'yedek hatası') d.corrupt = true
    if (outcome === 'kart değişti') d.file += '\nBaşka'
    await d.clock.advance(1)
    expect(d.prompts).toEqual(['Stopover: oturum notu alınıyor.'])
    const results = ['started', ...(outcome === 'yedek hatası' ? ['snapshot:none'] : []), 'card:reused', 'compacted:summarizer']
    expect(d.records().slice(2).map(r => [r.kind, r.trigger, r.result])).toEqual(
      results.map(r => ['auto-compact', 'limit', r]))
    expect(changes.at(-1)?.auto).toBeNull()
    expect(d.compacts).toHaveLength(1)
    expect(d.records().at(-1).card).toBe(outcome === 'kart değişti' ? 'previous' : 'verified')
    if (outcome === 'özet') {
      expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged\nGüncel')
      expect(d.compacts[0]?.instructions).toContain('-manual.md')
      expect(d.compacts[0]?.instructions).toContain('keep this')
    }
  })
}

test('Reddedilen otomatik gönderim bir dakika sonra yinelenir', automatic, async ($, on) => {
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
  await d.clock.advance(57000)
  expect(d.prompts).toEqual([autoPrompt])
})

test('Alt ajan ve yarıda kalan yanıt otomatik not başlatmaz', automatic, async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(300000)
  await finish($, 'yanıt', 'agent')
  await d.clock.advance(3000)
  await $.turn.complete({ answer: 'Eksik', durationMs: 100, isAborted: true, reason: 'answer', turnId: 't1' })
  await d.clock.advance(60 * MINUTE)
  expect(d.prompts).toEqual([])
  expect(d.records().map(r => r.result)).toEqual(['deferred:stopped'])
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
  expect(d.toasts).toEqual(['Otomatik: bağlam 250K olunca önce not alınır, Claude boşta kalınca sohbet özetlenir.',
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
      d.measure(275000)
      await start($)
      await finish($)
      await d.clock.advance(45 * MINUTE - 1)
      expect(d.delays).toEqual([45 * MINUTE, 45 * MINUTE])
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      expect(d.prompts).toEqual([language === 'tr' ? idlePrompt
        : 'Stopover: the session has been idle. Saving a note, then compacting the conversation.'])
      expect(d.contexts[0]?.[0]).toContain('Measured now: context 275000 tokens, threshold 400000.')
      expect(changes.at(-1)?.auto).toBeNull()
      await completeCard($, d)
      await d.clock.advance(60 * MINUTE)
      expect(d.delays).toEqual([45 * MINUTE, 45 * MINUTE, 2 * MINUTE, 5 * MINUTE, 0, 30_000])
      expect(d.prompts).toHaveLength(1)
      expect(d.compacts).toHaveLength(1)
      expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged')
      expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
        ['auto-compact', 'idle', 'started'], ['auto-compact', 'idle', 'compacted:summarizer'],
      ])
      expect(changes.at(-1)?.auto).toBeNull()
    })
}

for (const action of ['turn.start', 'prompt.edit', 'prompt.submit', 'official', 'clear', 'oturum', 'manuel', '200K altı']) {
  test('Boşta bekleyen otomatik iş durur / ' + action, idleOptions, async ($, on) => {
    const d = engine(on, $)
    config(on)
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    d.measure(275000)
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
      d.u.context.tokens = undefined
      d.u.promptCache = undefined
      await start($)
    }
    if (action === 'manuel') {
      const ui = await $.ui.mount(panel)
      await ui.press({ key: 'settings' })
      await ui.press({ key: 'manual' })
      await ui.unmount()
    }
    if (action === '200K altı') d.measure(199999)
    await d.clock.advance(20 * MINUTE)
    expect(d.prompts).toEqual(action === 'prompt.submit' ? ['devam'] : [])
    expect(d.records().map(r => r.kind)).toEqual(action === 'official' ? ['official'] : [])
    expect(d.compacts).toHaveLength(action === 'official' ? 1 : 0)
  })
}

test('Boşta bekleme son yanıttan başlar, kesilen tur ve alt ajan süreyi uzatmaz',
  { ...idleOptions, plugins: [timerProbe] }, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(150000)
    await finish($)
    await d.clock.advance(60 * MINUTE)
    expect(d.delays).toEqual([])
    d.measure(275000)
    await finish($)
    await d.clock.advance(40 * MINUTE)
    await $.turn.complete({ answer: '', durationMs: 100, isAborted: true, reason: 'aborted', turnId: 't2' })
    await d.clock.advance(2 * MINUTE)
    await finish($, 'yanıt', 'agent')
    await d.clock.advance(3 * MINUTE - 1)
    expect(d.delays).toEqual([45 * MINUTE, 5 * MINUTE])
    expect(d.prompts).toEqual([])
    await d.clock.advance(1)
    expect(d.prompts).toEqual([idlePrompt])
  })

for (const blockedUntil of [45, 50, 55, 60]) {
  test('Boşta beklerken taslak, önbellek soğuyana kadar beşer dakika bekletir / ' + blockedUntil,
    { ...idleOptions, plugins: [timerProbe] }, async ($, on) => {
      const d = engine(on, $)
      const changes = sessionChanges(on)
      on('classic.Stop', () => ({}))
      d.measure(275000)
      await start($)
      await finish($)
      d.draft = 'draft'
      await d.clock.advance(blockedUntil * MINUTE)
      expect(changes.at(-1)?.auto).toBeNull()
      expect(d.toasts).toEqual([])
      expect(d.records()).toEqual([])
      expect(d.delays).toEqual([45 * MINUTE, 45 * MINUTE, ...Array((blockedUntil - 40) / 5).fill(5 * MINUTE)])
      d.draft = ''
      await d.clock.advance(5 * MINUTE - 1)
      expect(d.prompts).toEqual([])
      await d.clock.advance(1)
      expect(d.prompts).toEqual(blockedUntil === 60 ? [] : [idlePrompt])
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
  expect(changes.at(-1)?.auto).toMatchObject({ attempts: 0, nextAt: 63000 })
  // The cancelled card turn ends first, then the user's own answer arrives.
  await finish($)
  d.draft = ''
  await finish($)
  await d.clock.advance(10 * MINUTE - 1)
  expect(d.prompts).toEqual([autoPrompt])
  await d.clock.advance(1)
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
  d.draft = 'd'
  d.file = heading + '\nGüncel'
  await finish($, verified())
  await d.clock.advance(60 * MINUTE)
  expect(d.records().map(r => [r.kind, r.result])).toEqual([['auto-compact', 'started'], ['auto-compact', 'skipped:edit'],
    ['auto-compact', 'deferred:draft'], ['auto-compact', 'deferred:cold-cache']])
  expect(d.compacts).toEqual([])
})

test('Otomatik özet masaüstü kuyruğunda kart ve yedekle bir kez çalışır', async () => {
  const d = desktopHost(true)
  await d.start()
  expect(d.marks[0]).toContain('stopover-')
  expect((await d.deliver(d.marks[0])).skip).toBeUndefined()
  expect((await d.deliver(d.marks[0])).skip).toBeDefined()
  expect(d.compacts).toHaveLength(1)
  expect(d.compacts[0]?.instructions).toContain(heading + '\nChanged')
  expect(d.compacts[0]?.instructions).toContain('keep this')
  expect(d.records().map(r => [r.kind, r.trigger, r.result])).toEqual([
    ['auto-compact', 'limit', 'started'], ['auto-compact', 'limit', 'compacted:summarizer'],
  ])
  expect(d.toasts).toEqual(['Note saved and the conversation compacted.'])
})

test('Kuyruk iki dakika sonra bir kez yenilenir', async () => {
  const d = desktopHost()
  await d.start()
  await d.advance(120000)
  expect(d.marks).toHaveLength(2)
  expect(d.marks[0]).not.toBe(d.marks[1])
  expect((await d.deliver(d.marks[0])).skip).toBeDefined()
  await d.advance(120000)
  expect(d.records().map(r => r.result)).toEqual(['started', 'failed:timeout'])
  expect(d.prompts).toHaveLength(1)
})

for (const mode of ['manual', 'limit', 'idle']) {
  const auto = mode !== 'manual'
  const options = { mode: auto ? 'auto' : 'manual', compactAt: mode === 'idle' ? 400000 : 250000 }
  const delay = mode === 'idle' ? 45 * MINUTE : 3000
  for (const rename of [false, true]) {
    test('Karttan önce Bash ile yazılan proje kartı / ' + mode + (rename ? ' / saat' : ' / aynı başlık'),
      { options }, async ($, on) => {
        const d = engine(on, $)
        const states = sessionChanges(on)
        d.file = peer
        const label = heading.replace('abcd1234', 'cd66ff27')
        const latest = rename ? label.replace('16:41', '16:43') : label
        let body = label + '\nÖnce\n'
        on('tool.call', { tool: 'Bash' }, () => {
          d.file = body + peer
          return { result: { stdout: '', stderr: '', interrupted: false } }
        })
        d.measure(300000)
        await start($)
        await command($, 'stopover-note')
        await d.clock.settle()
        await $.turn.start({ text: d.prompts[0]!, turnId: 'note' })
        await noteTool($, body)
        await $.turn.complete({ answer: verified(label), durationMs: 1, isAborted: false, reason: 'answer', turnId: 'note' })
        await d.clock.settle()
        d.prompts.length = 0
        expect(states.at(-1)?.cardKeys).toEqual(['cd66ff27'])
        if (auto) {
          await finish($)
          await d.clock.advance(delay)
        }
        else await command($, 'stopover-compact')
        await d.clock.settle()
        await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
        body = label + '\nSonra\n'
        await noteTool($, body)
        if (rename) {
          body = latest + '\nSonra\n'
          await noteTool($, body)
        }
        await finish($, 'Tamam.')
        await d.clock.settle()
        expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'verified' })
        expect(d.compacts[0]?.instructions).toContain(latest + '\nSonra')
        expect(d.compacts[0]?.instructions).not.toContain('B1')
        expect(d.prompts).toHaveLength(1)
      })
  }

  for (const action of ['note', 'compact', 'handoff']) {
    for (const outcome of ['verified', 'previous', 'foreign', 'missing', 'error', 'aborted', 'archive']) {
      test('Sonuç ve bildirim / ' + mode + ' / ' + action + ' / ' + outcome, { options }, async ($, on) => {
        const d = engine(on, $)
        const edit = noteEditor(on, $, d)
        d.measure(300000)
        const states = sessionChanges(on)
        const before = (outcome === 'previous' ? heading + '\nÖnceki\n' : '') + peer + '## Önceki oturumlar\nEski'
        d.file = before
        on('tool.call', { tool: 'Bash' }, () => {
          d.file = outcome === 'foreign' ? before.replace('B1', 'Yabancı')
            : heading + '\nGüncel\n## Önceki oturumlar\nArşive taşındı'
          return { result: { stdout: '', stderr: '', interrupted: false } }
        })
        await start($)
        const automatic = auto && action === 'compact'
        if (automatic) await d.clock.advance(delay)
        else await command($, 'stopover-' + action)
        await d.clock.settle()
        expect(d.prompts).toHaveLength(1)
        await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
        const changed = outcome === 'verified' || outcome === 'archive'
        if (outcome === 'verified') await edit('## 2026', heading + '\nGüncel\n## 2026')
        const others = outcome === 'archive' || outcome === 'foreign'
        if (others) await noteTool($, outcome === 'archive' ? heading : peer)
        if (outcome === 'error' || outcome === 'aborted') {
          await $.turn.complete({ answer: '', durationMs: 100, isAborted: outcome === 'aborted', reason: outcome, turnId: 't1' })
        } else await finish($, outcome === 'foreign' ? verified(peer.split('\n')[0]) : action === 'handoff' ? handedOff : 'Kaydedildi')
        await d.clock.settle()
        const aborted = outcome === 'aborted'
        const previous = outcome === 'previous'
        const valid = changed || previous
        const clear = changed && action === 'handoff'
        expect(d.clears).toHaveLength(clear ? 1 : 0)
        if (clear) await $.classic.SessionStart({ source: 'clear', session_id: d.id })
        const records = d.records()
        expect(new Set(records.map(r => r.attempt)).size).toBe(1)
        expect(typeof records[0].attempt).toBe('string')
        const result = aborted ? 'skipped:interrupted' : action === 'compact' ? 'compacted:summarizer'
          : action === 'note' ? changed ? 'saved:note' : previous ? 'saved:unchanged' : 'failed:note' : clear ? 'cleared' : 'waiting:handoff'
        expect(records.map(r => r.result)).toEqual(['started', ...(others ? ['card:others-changed-kept'] : []),
          ...(previous ? ['card:unchanged'] : []), result])
        expect(d.compacts).toHaveLength(action === 'compact' && !aborted ? 1 : 0)
        if (aborted) expect(d.toasts).toEqual(automatic ? [] : ['İşlem iptal edildi.'])
        else if (action === 'compact') {
          expect(records.at(-1).card).toBe(changed ? 'verified' : previous ? 'previous' : 'snapshot')
          expect(d.compacts[0]?.instructions).not.toContain('Yabancı')
          expect(d.compacts[0]?.instructions).not.toContain('44f2bcda')
          if (valid) {
            expect(d.compacts[0]?.instructions).toContain(previous ? 'Önceki' : 'Güncel')
            expect(d.toasts).toEqual(['Not alındı ve sohbet özetlendi.'])
          } else expectSnapshotCompact(d)
        } else if (action === 'handoff') {
          expect(d.toasts).toEqual(clear ? [] : ['Not doğrulanamadı, yeni oturum açılmadı. Tekrar bas ya da /clear yaz; not yolu yeni oturuma taşınacak.'])
        } else {
          const reason = outcome === 'error' ? 'model yanıtı yarıda kaldı' : 'bu oturumun bölümü bulunamadı'
          expect(d.toasts).toEqual([previous ? 'Not değişmedi; önceki not duruyor.' : changed ? 'Not alındı, sohbet olduğu gibi duruyor.' : 'Not doğrulanamadı: ' + reason + '. Sohbet olduğu gibi duruyor.'])
        }
        if (others) {
          const path = [...d.disk.keys()].find(p => p.startsWith(root + 'snapshots/' + id + '/note-before-'))!
          expect(d.disk.get(path)).toBe(before)
          expect(d.file).toContain(outcome === 'archive' ? 'Arşive taşındı' : 'Yabancı')
          expect(states.at(-1)?.cardKeys).not.toContain('44f2bcda')
          const reminder = (await send($, 'devam')).context?.[0]
          expect(reminder).toContain('44f2bcda')
          expect(reminder).toContain(path)
          expect(reminder).not.toContain('Yabancı')
        }
      })
    }
  }
}

test('Kart turu harcayan ama özetlenemeyen deneme üç kezle sınırlıdır, sonra yanıt bekler', automatic, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  for (const [i, delay] of [MINUTE, 5 * MINUTE, 0].entries()) {
    expect(d.prompts).toHaveLength(i + 1)
    d.status = 'waiting'
    await completeCard($, d, String(i))
    await d.clock.advance(14249)
    expect(d.records().at(-1).result).toBe('started')
    await d.clock.advance(1)
    d.status = 'idle'
    expect(states.at(-1)?.auto).toMatchObject({ attempts: i + 1, waits: !delay, nextAt: d.clock.now() + (delay || 10 * MINUTE) })
    if (delay) {
      await d.clock.advance(delay - 1)
      expect(d.prompts).toHaveLength(i + 1)
      await d.clock.advance(1)
    }
  }
  await d.clock.advance(30 * MINUTE)
  expect(d.prompts).toHaveLength(3)
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:blocked', 'started', 'skipped:blocked', 'started', 'skipped:blocked'])
  expect(d.toasts).toEqual(['Otomatik özet üç kez yapılamadı. Aralıklarla yeniden denenecek. Özetle, devam et ile elle de deneyebilirsin.'])
  d.measure(300000)
  await finish($)
  await d.clock.advance(3000)
  expect(d.prompts).toHaveLength(4)
})

test('Süren hata seyrelen aralıklarla denenir, tek uyarı verir ve sonra yanıt bekler', { options: { mode: 'auto', handoffCards: false } }, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.onCompact = async () => { throw Error('network error') }
  d.measure(300000)
  // The host's cache stays warm here, so only the retry rules end the attempts.
  d.u.promptCache = { ttl: '1h', isWarm: true }
  await start($)
  const starts = () => d.records().filter(r => r.result === 'started').map(r => Date.parse(r.at))
  await d.clock.advance(24 * 60 * MINUTE)
  // Each attempt first retries the same request after 5, 30 and 120 seconds.
  const inner = 155_000
  const gaps = starts().slice(1).map((at, i) => at - starts()[i]!)
  expect(gaps).toEqual([1, 5, 10, 20, 20].map(n => n * MINUTE + inner))
  expect(states.at(-1)?.auto).toMatchObject({ attempts: 6, waits: true })
  expect(d.toasts).toHaveLength(1)
  await finish($)
  await d.clock.advance(3000)
  expect(starts()).toHaveLength(7)
  d.onCompact = undefined
  await d.clock.advance(5000)
  expect(d.records().at(-1).result).toBe('compacted:summarizer')
})

test('Başarısız otomatik özet şeritte mesajdan sonra da kalır, yalnız Gizle kaldırır', { options: { mode: 'auto', handoffCards: false } }, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.measure(300000)
  d.onCompact = async () => { throw Error('network error') }
  await start($)
  const ui = await $.ui.mount(site)
  await send($, 'devam')
  await finish($)
  await d.clock.advance(15 * MINUTE)
  expect(d.records().at(-1)).toMatchObject({ result: 'failed:compact', error: expect.any(String) })
  expect(states.at(-1)?.auto?.attempts).toBe(3)
  const time = () => new Date(states.at(-1)!.auto!.nextAt!).toTimeString().slice(0, 5)
  const warning = 'Bağlam Otomatik özet yapılamadı, saat ' + time() + ' olunca yeniden denenecek · 300K / 250K · uyarı sınırı geçildi'
  await ui.redraw()
  expect(await shown(ui)).toBe(warning)
  expect((await command($, 'stopover')).text).toContain('saat ' + time() + ' olunca yeniden denenecek')
  await send($, 'başka bir şey')
  await finish($)
  await ui.redraw()
  expect(await shown(ui)).toBe(warning)
  await ui.press({ key: 'dismiss' })
  expect(await shown(ui)).toBe('')
  // The same crossing keeps failing, which the person has already read and hidden.
  await d.clock.advance(14 * MINUTE)
  expect(states.at(-1)?.auto?.attempts).toBe(4)
  await ui.redraw()
  expect(await shown(ui)).toBe('')
  d.onCompact = undefined
  await d.clock.advance(20 * MINUTE)
  expect(d.records().at(-1).result).toBe('compacted:summarizer')
  await ui.redraw()
  expect(await shown(ui)).not.toContain('yapılamadı')
  await ui.unmount()
})

test('Stop kart isteğini düşürürse şerit bekler, sonraki yanıt yeniden dener', automatic, async ($, on) => {
  const d = engine(on, $)
  d.drop = stopReason
  d.measure(300000)
  await start($)
  const ui = await $.ui.mount(site)
  await d.clock.advance(30 * MINUTE)
  expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:stopped'])
  expect(d.records().at(-1).error).toContain(stopReason)
  await ui.redraw()
  expect(await shown(ui)).toContain('Tur durduruldu, otomatik özet sonraki yanıttan sonra denenecek')
  d.drop = false
  await finish($)
  await d.clock.advance(3000)
  expect(d.prompts).toHaveLength(1)
  await ui.unmount()
})

test('Karttan sonra boşta durumuna geçiş beklenir', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  d.status = 'busy'
  await completeCard($, d)
  await d.clock.advance(4249)
  expect(d.compacts).toHaveLength(0)
  d.status = 'idle'
  await d.clock.advance(1)
  expect(d.compacts).toHaveLength(1)
})

test('Arka plan ajanı oturumu meşgul tutarken elle sıkıştırma beklemenin sonunda yapılır', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  d.status = 'busy'
  await completeCard($, d)
  await d.clock.advance(14249)
  expect(d.compacts).toHaveLength(0)
  await d.clock.advance(1)
  expect(d.compacts).toHaveLength(1)
})

test('Beklerken yeni tur başlarsa elle sıkıştırma yapılmaz', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  d.status = 'busy'
  await completeCard($, d)
  await d.clock.advance(4250)
  await $.turn.start({ text: 'yeni istek', turnId: 't9' })
  await d.clock.advance(60000)
  expect(d.compacts).toHaveLength(0)
})

test('Esc deneme sayılmaz ve yeni kart turunu on dakika erteler', automatic, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  for (const delay of [MINUTE, 5 * MINUTE]) {
    await $.turn.start({ text: autoPrompt, turnId: 't1' })
    await $.turn.complete({ answer: '', durationMs: 10, isAborted: true, reason: 'aborted', turnId: 't1' })
    expect(d.records().at(-1).result).toBe('skipped:interrupted')
    expect(states.at(-1)?.auto).toMatchObject({ attempts: 0, nextAt: d.clock.now() + delay })
    const count = d.prompts.length
    await d.clock.advance(10 * MINUTE - 1)
    expect(d.prompts).toHaveLength(count)
    await d.clock.advance(1)
    expect(d.prompts).toHaveLength(count + 1)
  }
})

test('Oturum yüklenince otomatik zamanlayıcı kurulur', async () => {
  const d = desktopHost(true)
  await d.start('', true)
  expect(d.prompts).toHaveLength(1)
  expect(d.calls).toEqual([3000])
})

for (const trigger of ['init', 'mode']) {
  test('Sonraki turu beklemeden otomatik özet, açık kabuk / ' + trigger,
    { options: { mode: trigger === 'mode' ? 'manual' : 'auto' } }, async ($, on) => {
      const d = engine(on, $)
      config(on)
      on('classic.Stop', () => ({}))
      d.measure(300000)
      await start($)
      await shells($, true)
      if (trigger === 'mode') {
        const ui = await $.ui.mount(panel)
        await ui.press({ key: 'settings' })
        await ui.press({ key: 'auto' })
        await ui.unmount()
      }
      await d.clock.advance(3000)
      expect(d.prompts).toEqual([autoPrompt])
      await completeCard($, d)
      expect(d.compacts).toHaveLength(1)
    })
}

test('Üç geçici hata aynı kart ve aynı yedekle yeniden denenir', async ($, on) => {
  const d = engine(on, $)
  const calls: number[] = []
  const prompts = new Set<string | undefined>()
  d.onCompact = async e => {
    prompts.add(e.instructions)
    calls.push(d.clock.now())
    if (calls.length < 4) throw Error('network')
    return d.result
  }
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  d.draft = 'taslak'
  await d.clock.advance(5000)
  expect(calls).toEqual([0])
  d.draft = ''
  await d.clock.advance(155000)
  expect(calls).toEqual([0, 10000, 40000, 160000])
  expect(prompts.size).toBe(1)
  expect([...prompts][0]).toContain('keep this')
  expect([...prompts][0]).toContain('Changed')
  expect(d.prompts).toHaveLength(1)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
})

test('Motorun açık ret gerekçesi bir kez gösterilir, ret kalkınca özetlenir', { options: { mode: 'auto', handoffCards: false } }, async ($, on) => {
  const d = engine(on, $)
  const result = d.result
  d.measure(300000)
  d.result = { skip: 'PreCompact blocked' }
  await start($)
  await d.clock.advance(3000)
  expect(d.records().at(-1)).toMatchObject({ result: 'skipped:compact', error: 'PreCompact blocked' })
  await d.clock.advance(MINUTE)
  expect(d.compacts).toHaveLength(2)
  expect(d.toasts).toEqual(['Claude Code özeti atladı: PreCompact blocked'])
  d.result = result
  await d.clock.advance(5 * MINUTE)
  expect(d.compacts).toHaveLength(3)
  expect(d.records().at(-1).result).toBe('compacted:summarizer')
})

test('Özet sırasında yazı başarı sonucunu değiştirmez', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
  d.onCompact = async () => { await typeDraft($); return d.result }
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
  expect(states.at(-1)?.afterCompact).toBe(true)
  expect(d.toasts).toEqual(['Not alındı ve sohbet özetlendi.'])
})

for (const failed of [true, false]) {
  test('Bekleyen devir elle /clear yazılınca taşınır / ' + failed, async ($, on) => {
    const d = engine(on, $)
    d.clearAt = 5
    if (failed) {
      await finishHandoff($, d, 3 * MINUTE)
      await d.clock.advance(3000)
      expect(d.clears).toHaveLength(4)
    } else {
      d.file = heading + '\nDecision'
      await start($)
      await command($, 'stopover-handoff')
      await d.clock.settle()
      await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
      await finish($)
      await d.clock.settle()
      expect(d.clears).toHaveLength(0)
      d.clearAt = 1
    }
    await d.clock.advance(9 * MINUTE)
    await command($, 'clear')
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    const context = (await send($, 'devam')).context?.[0]
    expect(context).toContain(note)
    expect(context).toContain('/snapshots/')
    expect(context).toContain('Decision')
    expect((await send($, 'devam')).context).toBeUndefined()
    expect(d.records().map(r => r.result)).toEqual(failed ? ['started', 'failed:clear'] : ['started', 'card:unchanged', 'waiting:handoff'])
  })
}

for (const previous of [false, true]) {
  test('Yüzde 95 dolu pencerede kart turu açılmaz / ' + previous, automatic, async ($, on) => {
    const d = engine(on, $)
    d.measure(380000)
    if (previous) d.file = heading + '\nMevcut'
    await start($)
    d.breakdown = summary
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([])
    expect(d.records().map(r => r.result)).toEqual(['started', 'card:skipped-full',
      ...(previous ? ['card:unchanged'] : []), 'compacted:summarizer'])
    expect(d.records().at(-1).card).toBe(previous ? 'previous' : 'snapshot')
    expect(d.compacts[0]?.instructions).toContain('keep this')
    expect(d.compacts[0]?.instructions?.includes('Mevcut')).toBe(previous)
  })
}

test('Son özetin tabanı motor sınırını aşarsa yeni otomatik tur açılmaz', automatic, async ($, on) => {
  const d = engine(on, $)
  d.breakdown = { ...summary, autoCompactThreshold: 90000 }
  d.result = { messages, tokensBefore: 85000, tokensAfter: 70000 }
  await start($)
  await $.session.compact({ trigger: 'manual', messages })
  d.measure(120000)
  await finish($)
  await d.clock.advance(60 * MINUTE)
  expect((await command($, 'stopover')).text).toContain('/ 160K')
  expect(d.prompts).toHaveLength(0)
})

test('Mesajlardan alınan yedek sınırlı ve maskeli', async ($, on) => {
  const d = engine(on, $)
  d.source = 'x'.repeat(4 * 1024 * 1024)
  on('session.messages', (_, e) => {
    expect(e.last).toBe(32)
    return { value: [{ role: 'user', text: 'PASSWORD=hidden\n' + 'y'.repeat(40000), toolUses: [] }] }
  })
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  const path = [...d.disk.keys()].find(p => p.endsWith('-fallback.md'))!
  expect(d.disk.get(path)?.length).toBeLessThanOrEqual(24000)
  expect(d.compacts[0]?.instructions).toContain('PASSWORD=[redacted]')
  expect(d.compacts[0]?.instructions).not.toContain('hidden')
  expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:fallback', 'compacted:summarizer'])
})

test('Bozuk günlük satırı ve başarısız motor yedeği önceki kaydı korur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  d.disk.set(logPath, d.disk.get(logPath) + 'broken\n')
  expect((await command($, 'stopover')).text).toContain('Claude Code otomatik özetledi')
  d.writeError = true
  await $.session.compact({ trigger: 'manual', messages })
  expect((await send($, 'devam')).context?.[0]).toContain('Snapshot:')
})

test('Ayrı pencerelerde eklenen proje kartlarından yalnız seçilenin anahtarı saklanır', async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  const states = sessionChanges(on)
  const a = '## A · proje-a'
  const b = '## B · proje-b'
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await replaceNote($, d, a + '\nBir')
  await edit('Bir', 'Bir\n' + b + '\nİki')
  expect(states).toEqual([])
  await finish($, verified(a) + '\nSon.')
  await d.clock.settle()
  expect(states.at(-1)?.cardKeys).toEqual(['proje-a'])
  expect(d.compacts[0]?.instructions).toContain(a)
  expect(d.compacts[0]?.instructions).not.toContain(b)
})

test('Elle istenen notta okuma hatası açıklanır', async ($, on) => {
  const d = engine(on, $)
  d.file = peer
  d.readError = true
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  expect(d.toasts).toEqual(['Not doğrulanamadı: dosya okunamadı. Sohbet olduğu gibi duruyor.'])
  expect(d.records().map(r => r.result)).toEqual(['started', 'failed:note'])
})

test('Elle gönderim reddedilirse bildirim verilir ve tekrar kullanıcıya bırakılır', async ($, on) => {
  const d = engine(on, $)
  d.drop = true
  await start($)
  await command($, 'stopover-compact')
  await d.clock.advance(10 * MINUTE)
  expect(d.records().map(r => r.result)).toEqual(['started', 'failed:card-submit'])
  expect(d.toasts).toEqual(['Gönderilemedi, tekrar dene.'])
})

test('Reddedilen otomatik istem seyrelen aralıklarla yeniden gönderilir', automatic, async ($, on) => {
  const d = engine(on, $)
  d.drop = true
  d.measure(300000)
  await start($)
  await d.clock.advance(17 * MINUTE)
  expect(d.records().map(r => r.result)).toEqual(Array(4).fill(['started', 'failed:card-submit']).flat())
  d.drop = false
  await d.clock.advance(20 * MINUTE)
  expect(d.prompts).toEqual([autoPrompt])
})

test('Not değişmediyse yeniden okunmaz, 4 MiB üzeri ve alt ajan yazısı atlanır', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  bash(on)
  d.file = peer
  await start($)
  await noteTool($)
  await noteTool($)
  expect(d.noteReads).toBe(1)
  d.file = 'x'.repeat(4 * 1024 * 1024 + 1)
  await noteTool($)
  expect(d.noteReads).toBe(1)
  d.file = peer
  await $.tool.call({ tool: 'Write', file_path: note, content: peer + heading + '\nAlt ajan',
    tool_use_id: 'child-write', agentId: 'child' })
  expect(states).toEqual([])
  expect(d.noteReads).toBe(1)
})

test('Edit komşu kartı silmeden reddedilir', async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  d.file = peer + heading + '\nÖnce'
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  expect((await edit(peer, '')).deny).toContain('44f2bcda')
  expect(d.file).toBe(peer + heading + '\nÖnce')
  await edit('Önce', 'Sonra')
  await finish($)
  await d.clock.settle()
  expect(d.records().map(r => r.result)).toEqual(['started', 'saved:note'])
  expect(d.file).toBe(peer + heading + '\nSonra')
})

for (const [repro, mode] of [['A1', 'manual'], ['A2', 'auto'], ['A3', 'handoff']] as const) {
  for (const phase of ['dışında', 'içinde', 'iki yeni anahtar']) {
    test('REPRO-' + repro + ' / ' + mode + ' / kart turu ' + phase,
      { options: { mode: mode === 'auto' ? 'auto' : 'manual' } }, async ($, on) => {
        const d = engine(on, $)
        const states = sessionChanges(on)
        const outside = phase === 'dışında'
        const ambiguous = phase === 'iki yeni anahtar'
        d.file = heading + '\nA1'
        on('tool.call', { tool: 'Bash' }, () => {
          d.file = peer + (ambiguous ? '## C · another\nC1\n' : '') + d.file
          return { result: { stdout: '', stderr: '', interrupted: false } }
        })
        await start($)
        d.measure(300000)
        await $.turn.start({ text: 'iş', turnId: 't0' })
        if (outside) await tool($, 'npm test')
        await $.turn.complete({ answer: 'tamam', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't0' })
        if (mode === 'auto') await d.clock.advance(3000)
        else {
          d.u.promptCache = { ttl: '5m', isWarm: false, expiresAt: 0 }
          await command($, mode === 'manual' ? 'stopover-compact' : 'stopover-handoff')
        }
        await d.clock.settle()
        expect(d.prompts).toHaveLength(1)
        await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
        if (!outside) await tool($, ambiguous ? 'note-edit ' + note : 'date')
        await finish($, verified(peer.split('\n')[0]))
        await d.clock.settle()
        expect(states.at(-1)?.cardKeys).toEqual([])
        expect(d.records().some(r => r.result === 'card:reused')).toBe(false)
        expect(d.clears).toEqual([])
        expect(d.records().at(-1)).toMatchObject({ card: 'previous',
          result: mode === 'handoff' ? 'waiting:handoff' : 'compacted:summarizer' })
        if (mode !== 'handoff') {
          expect(d.compacts).toHaveLength(1)
          expect(d.compacts[0]?.instructions).toContain('A1')
          expect(d.compacts[0]?.instructions).not.toContain('B1')
          expect(d.compacts[0]?.instructions).not.toContain('C1')
        }
      })
  }
}

for (const owned of [false, true]) {
  test('Kart öncesi Bash iki anahtarı değiştirince yalnız sahipli olan taze kalır / ' + owned, automatic, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    on('tool.call', { tool: 'Bash' }, () => {
      d.file = (owned ? heading : '## C · another') + '\nA2\n' + peer
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    d.measure(300000)
    await $.turn.start({ text: 'iş', turnId: 't1' })
    await noteTool($, (owned ? heading : '## C · another') + '\nA2\n' + peer)
    await finish($)
    await d.clock.advance(3000)
    expect(states.at(-1)?.cardKeys).toEqual(owned ? ['abcd1234'] : [])
    expect(states.at(-1)?.lastVerifiedKey).toBe(owned ? 'abcd1234' : undefined)
    expect(d.prompts).toHaveLength(owned ? 0 : 1)
    if (!owned) await completeCardWithoutEdit($, d)
    expect(d.records().at(-1).card).toBe(owned ? 'verified' : 'snapshot')
    expect(d.compacts[0]?.instructions).not.toContain('B1')
    expect(d.compacts[0]?.instructions?.includes('A2')).toBe(owned)
  })
}

async function completeCardWithoutEdit($: Engine, d: ReturnType<typeof engine>) {
  await d.clock.settle()
  await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
  await finish($)
  await d.clock.settle()
}

for (const own of [true, false]) {
  test('Önceki kart ile Edit uyarısı aynı anahtarı seçer / oturum kimliği var ' + own, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const edit = noteEditor(on, $, d)
    const a = '## A · verified-key\nDoğrulandı'
    const b = '## B · later-key\nSonradan'
    await start($)
    await command($, 'stopover-note')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, a)
    await finish($)
    await d.clock.settle()
    await edit('Doğrulandı', 'Doğrulandı\n' + b)
    expect(states.at(-1)).toMatchObject({ lastVerifiedKey: 'verified-key', cardKeys: ['verified-key'] })
    d.file = peer + d.file + (own ? '\n' + heading + '\nKimlik' : '')
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts.at(-1)!, turnId: 't1' })
    expect((await edit('B1', 'B2')).deny).toContain(own ? 'abcd1234' : 'verified-key')
    await finish($)
    await d.clock.settle()
    expect(d.records().at(-1).card).toBe('previous')
    expect(d.compacts[0]?.instructions).toContain(own ? 'Kimlik' : 'Doğrulandı')
    expect(d.compacts[0]?.instructions).not.toContain('Sonradan')
    expect(states.at(-1)?.lastVerifiedKey).toBe('verified-key')
  })
}

for (const action of ['compact', 'note', 'handoff', 'different', 'second']) {
  test('Komut turu yalnız ilk eşleşen metne bağlanır / ' + action, async ($, on) => {
    const d = engine(on, $)
    await start($)
    const cmd = '/stopover-' + (action === 'different' || action === 'second' ? 'compact' : action)
    await command($, cmd.slice(1))
    await d.clock.settle()
    const text = action === 'different' ? 'Başka iş' : action === 'compact' ? cmd + '\n' + d.prompts[0]
      : '  ' + cmd + '   ' + d.prompts[0] + '  \n'
    await $.turn.start({ text, turnId: 't1' })
    if (action === 'second') await $.turn.start({ text, turnId: 't2' })
    if (action === 'different' || action === 'second') {
      expect(d.records().map(r => r.result)).toEqual(['started', 'skipped:user-turn'])
      return
    }
    await replaceNote($, d, heading + '\nYeni')
    await finish($, action === 'handoff' ? handedOff : 'Bitti')
    await d.clock.settle()
    if (action === 'handoff') await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect(d.records().map(r => r.result)).toEqual(['started',
      action === 'handoff' ? 'cleared' : action === 'note' ? 'saved:note' : 'compacted:summarizer'])
  })
}

test('Stopover hatası diğer dosyalara Write çağrısını engellemez', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.turn.start({ text: 'iş', turnId: 't1' })
  d.cwdError = true
  expect((await write($, 'x', 'other.md')).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Write', content: 'x', file_path: 'agent.md', tool_use_id: 'w2', agentId: 'a1' } as never)).deny).toBeUndefined()
})

test('Paylaşılan notta komşuyu koruyan Write bile reddedilir, yol açılır ve gerçek yol denetlenir', async ($, on) => {
  const d = engine(on, $)
  d.realPaths.set('/alias.md', '/resolved.md')
  d.realPaths.set(note, '/resolved.md')
  d.file = peer + heading + '\nA1'
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  for (const file of [note, '/alias.md', '~/.claude/stopover/notes/../notes/work-0f884e03.md']) {
    if (file.startsWith('~')) d.realPaths.clear()
    expect((await write($, peer + heading + '\nA2', file)).deny).toContain("Use Edit on this session's section only; the note is shared.")
  }
  expect(d.file).toBe(peer + heading + '\nA1')
  expect((await write($, 'unrelated', '/other.md')).deny).toBeUndefined()
  d.file = heading + '\nA1'
  expect((await write($, heading + '\nA2')).deny).toContain('Use Edit')
  await replaceNote($, d, heading + '\nA2')
  await finish($)
  await d.clock.settle()
  expect(d.records().at(-1).result).toBe('saved:note')
})

test('Devir hazırlığında ilk kontrolün hemen ardından silinen kart /clear çalıştırmaz', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-handoff')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await replaceNote($, d, heading + '\nYeni')
  let reads = 0
  d.afterNoteRead = () => { if (++reads === 2) d.file = undefined }
  await finish($, handedOff)
  await d.clock.advance(4000)
  expect(d.clears).toEqual([])
  expect(d.records().at(-1).result).toBe('waiting:handoff')
  await command($, 'clear')
  await $.classic.SessionStart({ source: 'clear', session_id: d.id })
  expect((await send($, 'devam')).context?.[0]).toContain(note)
})

for (const expired of [false, true]) {
  test('Bekleyen devri compact ve aynı kimlikli clear tüketmez / süresi geçti ' + expired, async ($, on) => {
    const d = engine(on, $)
    await start($)
    await command($, 'stopover-handoff')
    await completeCardWithoutEdit($, d)
    await $.classic.SessionStart({ source: 'compact', session_id: d.id })
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    await d.clock.advance(expired ? 10 * MINUTE + 1 : 9 * MINUTE)
    await command($, 'clear')
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    const context = (await send($, 'devam')).context
    if (expired) expect(context).toBeUndefined()
    else expect(context?.[0]).toContain(note)
    expect((await send($, 'devam')).context).toBeUndefined()
  })
}

for (const event of ['taslak silindi', 'tur bitti']) {
  test('Zamanlayıcısız nextAt yeniden değerlendirilir / ' + event, automatic, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    d.measure(300000)
    await start($)
    await typeDraft($)
    expect(states.at(-1)?.auto).toMatchObject({ attempts: 0, nextAt: MINUTE })
    if (event === 'taslak silindi') await typeDraft($, '')
    else await finish($)
    await d.clock.advance(MINUTE - 1)
    expect(d.prompts).toEqual([])
    await d.clock.advance(1)
    expect(d.prompts).toEqual([autoPrompt])
  })
}

for (const draft of [true, false]) {
  test('Özet yeniden denenirken engel yoklaması on dakikada biter / taslak ' + draft, automatic, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.measure(300000)
    d.onCompact = async () => { throw Error('network') }
    await start($)
    await d.clock.advance(3000)
    await completeCard($, d)
    if (draft) d.draft = 'açık'
    else d.status = 'waiting'
    await d.clock.advance(10 * MINUTE - 1)
    expect(d.records().at(-1).result).toBe('started')
    await d.clock.advance(1)
    expect(d.records().map(r => r.result)).toEqual(['started', draft ? 'skipped:edit' : 'skipped:blocked'])
    expect(states.at(-1)?.auto?.attempts).toBe(draft ? 0 : 1)
    expect(d.compacts).toHaveLength(1)
    d.draft = ''
    d.status = 'idle'
    await command($, 'stopover-note')
    await d.clock.settle()
    expect(d.prompts).toHaveLength(2)
  })
}

for (const trigger of ['plugin', 'manual', 'auto'] as const) {
  test('Araya giren başarılı özet bekleyen yeniden denemeyi kapatır / ' + trigger, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.measure(300000)
    d.onCompact = async () => { throw Error('network') }
    await start($)
    await command($, 'stopover-compact')
    await completeCard($, d)
    expect(d.compacts.map(e => e.caller)).toEqual(['stopover'])
    await d.clock.advance(4000)
    await $.session.compact({ trigger, messages, instructions: 'başka' })
    await d.clock.advance(15 * MINUTE)
    expect(d.compacts).toHaveLength(2)
    expect(d.compacts[1]?.instructions).toBe('başka')
    expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'compacted:by-other'])
    expect(states.at(-1)).toMatchObject({ afterCompact: true, lastCompactAfter: 0, awaitingContext: true, auto: null })
  })
}

test('Reddedilen harici özet yeniden denemeyi tüketmez', async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.onCompact = async () => { throw Error('network') }
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  d.result = { skip: 'veto' }
  await $.session.compact({ trigger: 'plugin', messages })
  d.onCompact = undefined
  d.result = { messages, tokensAfter: 40000 }
  await d.clock.advance(5000)
  expect(d.compacts).toHaveLength(3)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:summarizer'])
})

test('Bağlam %60 düzeyinde tekrar denenir, altına inince ikinci deneme yapılmaz', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.measure(300000)
  d.onCompact = async () => { throw Error('network') }
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  d.measure(180000)
  await d.clock.advance(5000)
  expect(d.compacts).toHaveLength(2)
  d.measure(179999)
  await d.clock.advance(10 * MINUTE)
  expect(d.compacts).toHaveLength(2)
  expect(d.records().map(r => r.result)).toEqual(['started', 'compacted:detected'])
  expect(states.at(-1)).toMatchObject({ afterCompact: true, lastCompactAfter: 179999, auto: null })
})

for (const idle of [true, false]) {
  test('Taze motor eşiği zamanlayıcıyı değiştirir / önce boşta ' + idle, idleOptions, async ($, on) => {
    const d = engine(on, $)
    const low = { ...summary, autoCompactThreshold: 260000 }
    d.measure(250000)
    d.breakdown = idle ? summary : low
    await start($)
    d.breakdown = idle ? low : summary
    await d.clock.advance(idle ? 45 * MINUTE : 3000)
    expect(d.prompts).toEqual([])
    await d.clock.advance((idle ? 3000 : 45 * MINUTE - 3000) - 1)
    expect(d.prompts).toEqual([])
    await d.clock.advance(1)
    expect(d.prompts).toEqual([idle ? autoPrompt : idlePrompt])
  })
}

for (const atStart of [false, true]) {
  test('Metadata hatası özeti engellemez / baştan erişilemiyor ' + atStart, async ($, on) => {
    const d = engine(on, $)
    on('session.messages', () => ({ value: messages }))
    await start($)
    d.infoError = atStart
    await command($, 'stopover-compact')
    d.infoError = true
    await completeCard($, d)
    expect(d.compacts).toHaveLength(1)
    const prompt = d.compacts[0]?.instructions
    expect(prompt).toContain(SUMMARY)
    expect(prompt).toContain('Changed')
    expect(prompt).toContain(atStart ? '-fallback.md' : '-manual.md')
    expect(prompt).toContain(atStart ? 'Devam' : d.transcript)
    expect(d.records().map(r => r.result)).toEqual(['started', ...(atStart ? ['snapshot:fallback'] : []), 'compacted:summarizer'])
    expect(d.records().at(-1)).toMatchObject({ card: 'verified', backup: atStart ? 'messages' : 'transcript' })
  })
}

for (const outcome of ['error', 'unchanged', 'missing']) {
  test('Sadece not sonucu ve İngilizce bildirim / ' + outcome, { options: { language: 'en' } }, async ($, on) => {
    const d = engine(on, $)
    if (outcome !== 'missing') d.file = heading + '\nEski'
    await start($)
    await command($, 'stopover-note')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    if (outcome === 'error') await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, reason: 'error', turnId: 't1' })
    else await finish($)
    await d.clock.settle()
    expect(d.records().at(-1).result).toBe(outcome === 'unchanged' ? 'saved:unchanged' : 'failed:note')
    const reason = outcome === 'error' ? 'the model stopped mid-reply' : 'no section found for this session'
    expect(d.toasts).toEqual([outcome === 'unchanged' ? 'The note did not change; the previous note is kept.'
      : 'Could not verify the note: ' + reason + '. The conversation is unchanged.'])
  })
}

test('Kart ve yedek yoksa odak, SUMMARY ve transkript korunur', async ($, on) => {
  const d = engine(on, $)
  d.writeError = true
  d.file = heading
  await start($)
  await command($, 'stopover-compact', 'odak')
  await completeCardWithoutEdit($, d)
  expect(d.compacts[0]?.instructions).toBe('odak\n\n' + SUMMARY + '\n\nFull transcript: ' + d.transcript +
    '. If a detail is missing, read it from there instead of guessing.\n\n' + LESSONS)
  expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:none', 'compacted:summarizer'])
  expect(d.records().at(-1).backup).toBe('none')
})

for (const measured of [true, false]) {
  test('tokensAfter yoksa ilk yanıtı bekler ve önceki eşiği korur / ölçüldü ' + measured, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.measure(300000)
    d.onCompact = async () => {
      d.u.context.tokens = measured ? 100000 : undefined
      d.breakdown = { ...summary, autoCompactThreshold: 90000 }
      return { messages, tokensBefore: 300000 }
    }
    await start($)
    await command($, 'stopover-compact')
    await completeCard($, d)
    expect(states.at(-1)?.lastCompactAfter).toBe(0)
    expect((await command($, 'stopover')).text).toContain('/ 250K')
    expect(d.records().at(-1).tokensAfter).toBeNull()
    expect(d.records().at(-1).contextAfter).toBeUndefined()
    await finish($)
    expect(states.at(-1)?.lastCompactAfter).toBe(measured ? 100000 : 0)
    expect((await command($, 'stopover')).text).toContain(measured ? '/ 140K' : '/ 250K')
    expect(d.records().at(-1).contextAfter).toBe(measured ? 100000 : undefined)
  })
}

for (const matches of [true, false]) {
  test('Hedefli Bash ile değişen sahipli kart yanındaki yeni kartı sahiplenmez / ipucu ' + matches, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.file = heading + '\nA1'
    on('tool.call', { tool: 'Bash' }, () => {
      d.file = heading + '\nA2\n' + peer
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await noteTool($)
    await finish($, verified(matches ? heading : peer.split('\n')[0]))
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys).toEqual(matches ? ['abcd1234'] : [])
    expect(states.at(-1)?.lastVerifiedKey).toBe(matches ? 'abcd1234' : undefined)
    expect(d.records().at(-1).card).toBe(matches ? 'verified' : 'previous')
    expect(d.compacts[0]?.instructions).toContain('A2')
    expect(d.compacts[0]?.instructions).not.toContain('B1')
  })
}

for (const hint of [undefined, heading, '## A · proje-a']) {
  test('Tek Edit ile eklenen iki yeni anahtar yalnız tam eşleşmeyle seçilir / ' + hint, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, '## A · proje-a\nBir\n## B · proje-b\nİki')
    await finish($, hint ? verified(hint) : 'Bitti')
    await d.clock.settle()
    if (hint === '## A · proje-a') {
      expect(states.at(-1)).toMatchObject({ cardKeys: ['proje-a'], lastVerifiedKey: 'proje-a' })
      expect(d.records().at(-1).card).toBe('verified')
      expect(d.compacts[0]?.instructions).toContain('Bir')
      expect(d.compacts[0]?.instructions).not.toContain('İki')
    } else {
      expect(states.at(-1)?.cardKeys).toEqual([])
      expectSnapshotCompact(d)
    }
  })
}

test('Motor özeti ölçülemezse son etkin eşik korunur', async ($, on) => {
  const d = engine(on, $)
  d.breakdown = { ...summary, autoCompactThreshold: 190000 }
  d.result = { messages }
  await start($)
  expect((await command($, 'stopover')).text).toContain('/ 150K')
  d.breakdown = { ...summary, autoCompactThreshold: 90000 }
  await $.session.compact({ trigger: 'manual', messages })
  await d.clock.settle()
  expect((await command($, 'stopover')).text).toContain('/ 150K')
})

test('Stopover çalışırken başka eklentinin özeti tek sonuçla kapatır', async ($, on) => {
  const d = engine(on, $)
  d.onCompact = async () => {
    await $.session.compact({ trigger: 'plugin', messages, instructions: 'başka eklenti' })
    throw Error('network')
  }
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d)
  await d.clock.advance(10 * MINUTE)
  expect(d.compacts).toHaveLength(2)
  expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'compacted:by-other'])
})

for (const scenario of ['RV-X1', 'RV-X3', 'Edit ret', 'Edit hata', 'Edit bulunamadı', 'Write ret']) {
  test(scenario + ' / başarısız veya hesaplanamayan çağrı yabancı kartı sahiplenmez', async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const before = '# Notlar\n'
    if (scenario !== 'Write ret') d.file = before
    on('tool.call', { tool: 'Edit' }, (_, e) => {
      d.file = peer + before
      if (scenario === 'Edit hata') return { isError: true, result: 'Edit failed' }
      if (scenario === 'Edit bulunamadı') return { result: { filePath: note, originalFile: before,
        oldString: e.old_string, newString: e.new_string, structuredPatch: [], userModified: false, replaceAll: false } }
      return { deny: 'User rejected' }
    })
    await start($)
    d.measure(300000)
    await $.turn.start({ text: 'iş', turnId: 't0' })
    const possible = scenario === 'Edit ret' || scenario === 'Edit hata'
    const result = scenario === 'Write ret' ? await write($, peer)
      : await $.tool.call({ tool: 'Edit', file_path: note, old_string: possible ? before : 'x',
        new_string: possible ? peer + before : 'y', tool_use_id: 'e1' })
    if (scenario === 'Edit hata') expect(result.isError).toBe(true)
    else if (scenario === 'Edit bulunamadı') expect(result.result).toBeDefined()
    else if (scenario === 'Write ret') {
      expect(result.deny).toContain('Use Edit')
      expect(d.file).toBeUndefined()
      d.file = peer
    } else expect(result.deny).toBe('User rejected')
    await $.turn.complete({ answer: 'tamam', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't0' })
    expect(d.file).toContain(peer)
    expect(states.at(-1)?.cardKeys).toEqual([])
    const handoff = scenario === 'RV-X1'
    if (handoff) d.u.promptCache = { ttl: '5m', isWarm: false, expiresAt: 0 }
    await command($, handoff ? 'stopover-handoff' : 'stopover-compact')
    await d.clock.settle()
    expect(d.prompts).toHaveLength(1)
    await completeCardWithoutEdit($, d)
    expect(states.some(s => s.cardKeys.includes('44f2bcda'))).toBe(false)
    expect(d.records().some(r => r.result === 'card:reused' || r.card === 'verified')).toBe(false)
    expect(d.clears).toEqual([])
    if (handoff) expect(d.records().at(-1).result).toBe('waiting:handoff')
    else {
      expectSnapshotCompact(d)
      expect(d.compacts[0]?.instructions).not.toContain('B1')
    }
  })
}

for (const action of ['handoff', 'compact']) {
  test('RV-X2 / cat sırasında eklenen yabancı kart kanıt sayılmaz / ' + action, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.file = '# Notlar\n'
    on('tool.call', { tool: 'Bash' }, () => {
      d.file = peer + d.file
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    await command($, 'stopover-' + action)
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await tool($, 'cat ' + note)
    await finish($, action === 'handoff' ? handedOff : 'Bitti')
    await d.clock.advance(5000)
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys).toEqual([])
    expect(d.records().some(r => r.result === 'card:reused' || r.card === 'verified')).toBe(false)
    expect(d.clears).toEqual([])
    if (action === 'handoff') expect(d.records().at(-1).result).toBe('waiting:handoff')
    else {
      expectSnapshotCompact(d)
      expect(d.compacts[0]?.instructions).not.toContain('B1')
    }
  })
}

for (const method of ['Edit', 'Write', 'Bash başlık', 'Bash anahtar']) {
  test('Eşzamanlı yabancı kartın yanında yalnız aracın yazdığı kart doğrulanır / ' + method, async ($, on) => {
    const label = heading.replace('abcd1234', method === 'Bash başlık' ? 'proje' : 'cd66ff27')
    const own = label + '\nBizim\n'
    const before = '# Notlar\n'
    const d = engine(on, $)
    const states = sessionChanges(on)
    if (method !== 'Write') d.file = before
    on('tool.call', { tool: 'Edit' }, (_, e) => {
      d.file = e.new_string + peer
      return { result: { filePath: note, originalFile: before, oldString: e.old_string, newString: e.new_string,
        structuredPatch: [], userModified: false, replaceAll: false } }
    })
    on('tool.call', { tool: 'Bash' }, () => {
      d.file = before + own + peer
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    const edit = { old_string: before, new_string: before + own }
    if (method === 'Edit') await $.tool.call({ tool: 'Edit', file_path: note, ...edit, tool_use_id: 'e1' })
    else if (method === 'Write') {
      expect((await write($, own)).deny).toContain('Use Edit')
      await $.tool.call({ tool: 'Edit', file_path: note, old_string: d.file!, new_string: own, tool_use_id: 'e2' })
    } else await noteTool($, method === 'Bash başlık' ? own : 'cd66ff27')
    await finish($)
    await d.clock.settle()
    const key = label.split(' · ').at(-1)!
    expect(states.at(-1)).toMatchObject({ cardKeys: [key], lastVerifiedKey: key })
    expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'verified' })
    expect(d.compacts[0]?.instructions).toContain(own.trim())
    expect(d.compacts[0]?.instructions).not.toContain('B1')
  })
}

for (const [file, flag, format] of [
  ['/work/.beyin-note-write/x.json', '--file .beyin-note-write/x.json', 'json'],
  ['/work/.beyin-note-write/x y.json', '--file=".beyin-note-write/x y.json"', 'json'],
  ['/work/.beyin-note-write/x y.json', '"--file=.beyin-note-write/x y.json"', 'json'],
  ['/home/test/.beyin-note-write/x y.json', '--file "~/.beyin-note-write/x y.json"', 'json'],
  ['/work/.beyin-note-write/x y.json', "--file '/work/.beyin-note-write/x y.json'", 'raw'],
] as const) {
  const handoffFile = vault + 'Last-Session.md'
  test('Bash öncesi JSON dosyası yalnız kendi kartını doğrular / ' + flag, { options: { handoffFile } }, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const before = '## 2026-12-18 22:31 · Eski · 6e0a2b2a\nÖnceki\n'
    const label = '## 2026-12-19 00:40 · Seçim · proje-a'
    const own = label + '\nBizim\n'
    d.disk.set(handoffFile, before)
    on('tool.call', { tool: 'Bash' }, () => {
      d.disk.delete(file)
      d.disk.set(handoffFile, own + before + peer)
      d.version++
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    const payload = { source: '🔮 850-Companion/Last-Session.md', expected_sha256: '0'.repeat(64),
      edits: [{ old: before.split('\n')[0], new: own + '\n' + before }] }
    await write($, format === 'json' ? JSON.stringify(payload).replace('ç', '\\u00e7') : payload.source + '\n' + own, file)
    await tool($, 'python3 beyin.py note-edit ' + flag + ' --json')
    await finish($, verified(label))
    await d.clock.settle()
    expect(states.at(-1)).toMatchObject({ cardKeys: ['proje-a'], lastVerifiedKey: 'proje-a' })
    expect(d.records().at(-1).card).toBe('verified')
    expect(d.compacts[0]?.instructions).toContain(own.trim())
    expect(d.compacts[0]?.instructions).not.toContain('B1')
  })
}

for (const scenario of ['not adı yok', 'büyük', 'okunamıyor', 'eksik', 'dördüncü', 'notun kendisi']) {
  const self = scenario === 'notun kendisi'
  const handoffFile = self ? '/work/not.json' : note
  test('Bash JSON kanıtı atlanır / ' + scenario, { options: { handoffFile } }, async ($, on) => {
    const file = self ? handoffFile : '/work/x.json'
    const d = engine(on, $)
    const states = sessionChanges(on)
    const before = self ? '# Notlar\nÖrnek: ' + peer : '# Notlar\n'
    d.disk.set(handoffFile, before)
    if (scenario === 'okunamıyor') d.unreadableFile = file
    on('tool.call', { tool: 'Bash' }, () => {
      d.disk.set(handoffFile, before + peer)
      d.version++
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    if (!self && scenario !== 'eksik') {
      const payload = JSON.stringify({ source: scenario === 'not adı yok' ? 'other.md' : note, edits: [{ new: peer }],
        padding: scenario === 'büyük' ? 'x'.repeat(64 * 1024) : '' })
      await write($, payload, file)
    }
    const args = scenario === 'dördüncü' ? 'a.json ./a.json b.json c.json ' : ''
    await tool($, 'beyin.py note-edit ' + args + '--file ' + file)
    await finish($, verified(peer.split('\n')[0]))
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys).toEqual([])
    expectSnapshotCompact(d)
    if (self || scenario === 'büyük' || scenario === 'dördüncü') expect(d.jsonReads).not.toContain(file)
  })
}

for (const duplicate of [false, true]) {
  test('Kıvrık tırnaklı Edit yalnız tek eşleşmede kart kanıtı olur / ' + duplicate, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const prefix = heading + '\r\n'
    const remainder = duplicate ? 'A‚nın notu\r\nBitti\r\n' : ''
    const before = prefix + 'A’nın notu\r\nBitti\r\n' + remainder
    d.file = before
    on('tool.call', { tool: 'Edit' }, (_, e) => {
      d.file = prefix + 'Bizim\r\n' + remainder
      return { result: { filePath: note, originalFile: before, oldString: e.old_string, newString: e.new_string,
        structuredPatch: [], userModified: false, replaceAll: false } }
    })
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await $.tool.call({ tool: 'Edit', file_path: note, old_string: "A'nın notu\nBitti\n", new_string: 'Bizim\n', tool_use_id: 'e1' })
    await finish($, verified())
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys).toEqual(duplicate ? [] : ['abcd1234'])
    expect(d.records().at(-1).card).toBe(duplicate ? 'previous' : 'verified')
  })
}

for (const action of ['compact', 'handoff', 'note', 'note-empty']) {
  test('Kanıtlı tek aday ipucuyla uyuşmazsa doğrulanmaz / ' + action, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const previous = action === 'note-empty' ? '' : heading + '\nÖnceki\n'
    d.file = previous
    await start($)
    await command($, 'stopover-' + (action === 'note-empty' ? 'note' : action))
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, previous + peer)
    await finish($, action === 'handoff' ? handedOff : verified())
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys ?? []).toEqual([])
    expect(d.clears).toEqual([])
    const result = action === 'compact' ? 'compacted:summarizer' : action === 'handoff' ? 'waiting:handoff'
      : previous ? 'saved:unchanged' : 'failed:note'
    expect(d.records().at(-1)).toMatchObject({ result, card: previous ? 'previous' : 'snapshot' })
    if (action === 'compact') {
      expect(d.compacts[0]?.instructions).toContain('Önceki')
      expect(d.compacts[0]?.instructions).not.toContain('B1')
    }
  })
}

for (const failure of ['deny', 'isError', 'old_string yok']) {
  test('Kart turunda başarısız Edit eşleşen ipucuyla bile devre izin vermez / ' + failure, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const before = '# Notlar\n'
    d.file = before
    on('tool.call', { tool: 'Edit' }, () => {
      d.file = before + peer
      return failure === 'deny' ? { deny: 'Rejected' } : { isError: true, result: 'Edit failed' }
    })
    await start($)
    await command($, 'stopover-handoff')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    const result = await $.tool.call({ tool: 'Edit', file_path: note, tool_use_id: 'e1',
      old_string: failure === 'old_string yok' ? 'yok' : before, new_string: before + peer })
    if (failure === 'deny') expect(result.deny).toBe('Rejected')
    else expect(result.isError).toBe(true)
    await finish($, handedOff.replace(heading, peer.split('\n')[0]!))
    await d.clock.settle()
    expect(d.clears).toEqual([])
    expect(states.at(-1)?.cardKeys).toEqual([])
    expect(d.records().at(-1)).toMatchObject({ result: 'waiting:handoff', card: 'snapshot' })
  })
}

for (const method of ['Edit', 'Bash', 'cat']) {
  test('Kart turunda yalnız doğrulanan proje anahtarı yeniden kullanılır / ' + method, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const before = '# Notlar\n'
    config(on)
    const label = heading.replace('abcd1234', 'cd66ff27')
    const own = label + '\nBizim\n'
    d.file = before
    on('tool.call', { tool: 'Edit' }, (_, e) => {
      d.file = e.new_string + peer
      return { result: { filePath: note, originalFile: before, oldString: e.old_string, newString: e.new_string,
        structuredPatch: [], userModified: false, replaceAll: false } }
    })
    on('tool.call', { tool: 'Bash' }, () => {
      d.file = before + (method === 'cat' ? '' : own) + peer
      return { result: { stdout: '', stderr: '', interrupted: false } }
    })
    d.measure(300000)
    await start($)
    await command($, 'stopover-note')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    if (method === 'Edit') await $.tool.call({ tool: 'Edit', file_path: note, tool_use_id: 'e1',
      old_string: before, new_string: before + own })
    else if (method === 'Bash') await noteTool($, own)
    else await tool($, 'cat ' + note)
    await finish($, verified(label))
    await d.clock.settle()
    expect(states.at(-1)?.cardKeys).toEqual(method === 'cat' ? [] : ['cd66ff27'])
    const ui = await $.ui.mount(panel)
    await ui.press({ key: 'settings' })
    await ui.press({ key: 'auto' })
    await ui.unmount()
    await d.clock.advance(3000)
    expect(d.records().some(r => r.result === 'card:reused')).toBe(method !== 'cat')
    if (method === 'cat') await completeCardWithoutEdit($, d)
    else expect(d.compacts[0]?.instructions).toContain(own.trim())
    expect(d.records().at(-1).card).toBe(method === 'cat' ? 'snapshot' : 'verified')
    expect(d.compacts[0]?.instructions).not.toContain('B1')
  })
}

for (const source of ['Stopover', 'Claude Code']) {
  test(source + ' özeti ilk gerçek bağlamı aynı günlük satırına yazar', async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    const compact = async () => {
      d.measure(343000)
      if (source === 'Stopover') {
        await command($, 'stopover-compact')
        await completeCard($, d)
      } else await $.session.compact({ trigger: 'manual', messages })
    }
    d.result = { messages, tokensBefore: 343000, tokensAfter: 45000 }
    await start($)
    await compact()
    expect((await command($, 'stopover')).text).toContain('343K → 45K')
    await finish($)
    expect(states.at(-1)?.awaitingContext).toBe(true)
    d.measure(160000)
    await finish($, 'Alt ajan', 'agent')
    expect(d.records().at(-1).contextAfter).toBeUndefined()
    const rows = d.records().length
    if (source === 'Stopover') await finish($)
    else await command($, 'stopover')
    expect(d.records()).toHaveLength(rows)
    expect(d.records().at(-1)).toMatchObject({ tokensAfter: 45000, contextAfter: 160000 })
    expect(states.at(-1)?.lastCompactAfter).toBe(160000)
    expect((await command($, 'stopover')).text).toContain('343K → 160K')
    await compact()
    d.measure(240000)
    await finish($)
    expect((await command($, 'stopover')).text).toContain('/ 280K')
    expect(d.toasts.filter(t => t.includes('tabanın büyük'))).toEqual([
      "Özetten sonra bağlam hâlâ 160K: tabanın büyük (araçlar, MCP, skill'ler).",
    ])
  })
}

sdkTest('Varsayılan otomatik eşik ve panelden elle eşiğe geçiş', { options: { meter: 'always', language: 'en' } },
  async ($, on) => {
    const d = engine(on, $)
    const writes = config(on)
    d.measure(160000)
    await start($)
    const ui = await $.ui.mount(panel)
    await ui.press({ key: 'settings' })
    expect((await ui.find({ key: 'threshold-0' }))?.props.variant).toBe('primary')
    expect(await shown(ui)).toContain('160K / 257.1K (auto)')
    await ui.press({ key: 'threshold-400000' })
    expect(await shown(ui)).toContain('160K / 400K')
    await ui.press({ key: 'threshold-0' })
    expect(writes).toEqual([{ key: 'stopover.compactAt', value: 400000 }, { key: 'stopover.compactAt', value: 0 }])
    expect(await shown(ui)).toContain('160K / 257.1K (auto)')
    await ui.unmount()
  })

test('Akışta geciken ilk araç yanıtı tabanı belirler ve Fable çağrıları tek tek sayılır',
  { options: { compactAt: 0 } }, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    on('turn.step', async function* (_, e) {
      const n = 160000 + 2200 * e.index
      if (e.index > 0) d.measure(n)
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [],
        stopReason: 'tool_use', usage: { model: e.model, input_tokens: 1000,
          output_tokens: 100, cache_read_input_tokens: n - 1000, cache_creation_input_tokens: 0 } }
    })
    await start($)
    await $.session.compact({ trigger: 'manual', messages })
    await d.clock.settle()
    for (let index = 0; index < 4; index++) {
      const response = $.turn.step({ turnId: 't1', index, model: 'claude-fable', messageCount: index + 1 })
      for await (const _ of response) { /* Drain the stream. */ }
      await response.result
      if (index === 0) {
        expect(d.records().at(-1).contextAfter).toBeUndefined()
        d.measure(160000)
      }
    }
    await finish($)
    expect(d.records().at(-1).contextAfter).toBe(160000)
    expect(states.at(-1)).toMatchObject({ contextCalls: 3, contextModel: 'claude-fable' })
    expect((await command($, 'stopover')).text).toContain('/ 253.3K (otomatik)')
  })

test('Ölçümsüz açılışta ilk ana yanıt tabanı belirler', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  await start($)
  d.measure(31000)
  await finish($)
  d.measure(34000)
  await finish($)
  expect(states.at(-1)).toMatchObject({ firstContext: 31000, contextCalls: 1 })
  expect(d.breakdownCalls).toBe(1)
})

for (const breakdown of [false, true]) {
  test('Resume açılış boyutunu taban saymaz / breakdown ' + breakdown, async ($, on) => {
    const d = engine(on, $)
    const states = sessionChanges(on)
    d.measure(350000)
    if (breakdown) d.breakdown = { ...summary, categories: [
      { id: 'system_prompt', tokens: 21000, kind: 'used' },
      { id: 'skills', tokens: 7000, kind: 'used' },
      { id: 'messages', tokens: 322000, kind: 'used' },
      { id: 'mcp_tools_deferred', tokens: 10000, kind: 'deferred' },
      { id: 'free_space', tokens: 50000, kind: 'free' },
    ].map(row => ({ ...row, name: '', color: '', isDeferred: row.kind === 'deferred' })) as NonNullable<SessionUsage['context']['breakdown']>['categories'] }
    await start($)
    await $.classic.SessionStart({ source: 'resume', session_id: id })
    d.measure(351000)
    await finish($)
    expect(states.at(-1)?.firstContext).toBe(breakdown ? 28000 : undefined)
  })
}

for (const expires of [false, true]) {
  test('Soğuk önbellek otomatik kartı sonraki yanıta bırakır / süre doldu ' + expires, automatic, async ($, on) => {
    const d = engine(on, $)
    d.measure(310000)
    if (expires) d.u.promptCache!.expiresAt = 2000
    else d.u.promptCache!.isWarm = false
    await start($)
    await d.clock.advance(60 * MINUTE)
    expect(d.prompts).toEqual([])
    expect(d.records().map(r => [r.result, r.tokensBefore])).toEqual([['deferred:cold-cache', 310000]])
    d.measure(311000)
    await finish($)
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([autoPrompt])
  })
}

test('Motor özeti gönderilmiş kartta diğer bölümleri korur', automatic, async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  d.file = heading + '\nBizim\n' + peer
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([autoPrompt])
  await $.session.compact({ trigger: 'auto', messages })
  d.measure(40000)
  await $.turn.start({ text: autoPrompt, turnId: 't1' })
  expect((await edit('B1', 'BOZULDU')).deny).toContain('Only change')
  await edit('Bizim', 'Güncel')
  await finish($, verified())
  await d.clock.settle()
  expect(d.records().at(-1)).toMatchObject({ result: 'saved:engine-compacted', card: 'verified' })
  expect(d.compacts).toHaveLength(1)
})

for (const source of ['resume', 'fork'] as const) {
  test('Bekleyen devir başka oturumun /clear işlemine taşınmaz / ' + source, async ($, on) => {
    const d = engine(on, $)
    await start($)
    await command($, 'stopover-handoff')
    await completeCardWithoutEdit($, d)
    expect(d.records().at(-1).result).toBe('waiting:handoff')
    d.id = 'other'
    await $.classic.SessionStart({ source, session_id: d.id })
    await command($, 'clear')
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect((await send($, 'devam')).context).toBeUndefined()
  })
}

for (const language of ['tr', 'en']) {
  test('Dar pencerede özet motora kalır, bilgi bir kez gösterilir / ' + language,
    { options: { mode: 'auto', compactAt: 0, language } }, async ($, on) => {
      const d = engine(on, $)
      d.u.context.window = 200000
      await start($)
      d.measure(160000)
      await finish($)
      await d.clock.advance(46 * MINUTE)
      expect(d.prompts).toEqual([])
      expect(d.toasts).toHaveLength(1)
      expect(d.toasts[0]).toContain('160K')
      expect((await command($, 'stopover')).text).toContain('Claude Code')
    })
}

test('Yeniden yükleme boşta bekleme süresini sıfırlamaz', idleOptions, async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  await d.clock.advance(40 * MINUTE)
  await start($)
  await d.clock.advance(5 * MINUTE - 1)
  expect(d.prompts).toEqual([])
  await d.clock.advance(1)
  expect(d.prompts).toEqual([idlePrompt])
})

for (const count of [319999, 320000]) {
  test('Boşta özet 240K taban ile 400K sınırın ortasında başlar / ' + count, idleOptions, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.measure(240000)
    await finish($)
    d.measure(count)
    await finish($)
    await d.clock.advance(45 * MINUTE)
    expect(d.prompts).toEqual(count === 320000 ? [idlePrompt] : [])
  })
}

test('Beş dakikalık önbellek boşta özetten önce soğur', idleOptions, async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.u.promptCache = { ttl: '5m', isWarm: true, expiresAt: 5 * MINUTE }
  await start($)
  await d.clock.advance(45 * MINUTE)
  expect(d.records()).toEqual([])
})

test('Stopover eski kartı etiketler ve sonraki mesaja yolları bir kez ekler', async ($, on) => {
  const d = engine(on, $)
  d.file = heading + '\nEski'
  await start($)
  await command($, 'stopover-compact')
  await completeCardWithoutEdit($, d)
  expect(d.compacts[0]?.instructions).toContain('Earlier card, may be outdated; the snapshot below is newer.')
  expect(d.compacts[0]?.instructions).toContain('Put the current session handoff card at the end of the summary verbatim. If the card is marked as earlier, use it only as background.')
  const reminder = (await send($, 'devam')).context?.[0]
  expect(reminder).toContain(note)
  expect(reminder).toContain([...d.disk.keys()].find(p => p.endsWith('-manual.md'))!)
  expect(reminder).toContain(d.transcript)
  expect((await send($, 'devam')).context).toBeUndefined()
})

test('Özet kartı yerel saati verir ve başka dosya güncellemesi istemez', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await d.clock.settle()
  const instruction = d.contexts[0]?.[0]!
  const local = new Date(d.clock.now())
  const date = local.getFullYear() === 1970 ? '1970-01-01' : '1969-12-31'
  expect(instruction).toContain('Local time: ' + date + ' ' + local.toTimeString().slice(0, 5))
  expect(instruction).toContain('Do not write a receipt or update any other file.')
  for (const text of ['closing protocol', 'Read the section back', '`date ']) expect(instruction).not.toContain(text)
})

test('Normal turda tek yabancı düzenleme sahiplik ve taze kart kazandırmaz', automatic, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  const edit = noteEditor(on, $, d)
  d.file = peer
  await start($)
  d.measure(300000)
  await $.turn.start({ text: 'iş', turnId: 't1' })
  await edit('B1', 'B2')
  await finish($)
  await d.clock.advance(3000)
  expect(states.at(-1)?.cardKeys).toEqual([])
  expect(d.prompts).toEqual([autoPrompt])
  await completeCardWithoutEdit($, d)
  expect(d.compacts[0]?.instructions).not.toContain('B2')
  expect(d.records().at(-1).card).toBe('snapshot')
})

for (const reason of ['resume', 'clear'] as const) {
  test('Bekleyen devir yalnız kendi oturumunun kapanışında korunur / ' + reason, async ($, on) => {
    const d = engine(on, $)
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    await start($)
    await command($, 'stopover-handoff')
    await completeCardWithoutEdit($, d)
    await $.session.end({ reason, sessionId: 'other', resume: { id: 'other' } })
    d.id = 'new'
    await $.classic.SessionStart({ source: 'clear', session_id: d.id })
    expect((await send($, 'devam')).context).toBeUndefined()
  })
}

test('Saklama sınırı tüm oturumlarda eski yedekleri ve altıncı kopyayı temizler', async ($, on) => {
  const d = engine(on, $)
  const day = 24 * 60 * MINUTE
  const dir = root + 'snapshots/' + id + '/'
  const old = root + 'snapshots/other/'
  await d.clock.advance(15 * day)
  for (const path of [old + 'note-before-1.md', old + '20261201-101500.000.md', old + 'abc-xyz-fallback.md', old + 'notes.md']) {
    d.disk.set(path, 'old')
  }
  for (let i = 1; i <= 6; i++) {
    const path = dir + 'note-before-' + i + '.md'
    d.disk.set(path, 'note')
    d.times.set(path, 14 * day + i)
    for (const age of [1, 2]) {
      const snapshot = dir + age + '-' + i + '-fallback.md'
      d.disk.set(snapshot, 'copy')
      d.times.set(snapshot, (15 - age) * day + i)
    }
  }
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  expect([...d.disk.keys()].filter(p => p.startsWith(old))).toEqual([old + 'notes.md'])
  expect([...d.disk.keys()].filter(p => p.startsWith(dir))).toHaveLength(18)
  expect(d.disk.has(dir + '2-1-fallback.md')).toBe(false)
  expect([...d.disk.keys()].filter(p => p.startsWith(dir + 'note-before-')))
    .toEqual([1, 2, 3, 4, 5, 6].map(i => dir + 'note-before-' + i + '.md'))
})

test('Bekleyen devir altıncı sıraya düşen yedeğini korur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-handoff')
  await completeCardWithoutEdit($, d)
  const backup = [...d.disk.keys()].find(path => path.endsWith('-manual.md'))!
  for (let i = 0; i < 6; i++) {
    await d.clock.advance(1000)
    await $.session.compact({ trigger: 'auto', messages })
  }
  expect(d.disk.has(backup)).toBe(true)
  await command($, 'clear')
  await $.classic.SessionStart({ source: 'clear', session_id: d.id })
  expect((await send($, 'devam')).context?.[0]).toContain(backup)
})

for (const handoffFile of ['notes/session.md', '/work/test.md\n', '/work/test\rfile.md']) {
  test('Geçersiz handoffFile bir kez bildirilir ve durumda görünür / ' + JSON.stringify(handoffFile),
    { options: { handoffFile } }, async ($, on) => {
      const d = engine(on, $)
      await start($)
      await start($)
      expect(d.toasts).toHaveLength(1)
      expect(d.toasts[0]).toContain('handoffFile')
      const status = (await command($, 'stopover')).text!
      expect(status).toContain(d.toasts[0]!)
      expect(status).toContain('~/.claude/stopover/notes/')
      expect(status).not.toContain(handoffFile)
    })
}

// The SDK test host cannot return a synthetic successful session.load result.
for (const action of ['resume', 'fork', 'clear']) {
  test('session.load devri yalnız kaynak oturum temizlenince bağlar / ' + action, async () => {
    const d = desktopHost()
    await d.dispatch('session.start', {})
    await d.dispatch('command.run', { command: 'stopover-handoff', origin })
    await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
    await d.dispatch('turn.complete', { reason: 'answer', answer: 'Done', turnId: 't1' })
    await d.advance(0)
    expect(d.records().at(-1).result).toBe('waiting:handoff')
    const input = action === 'resume' ? { id: 'loaded' } : { messages: action === 'fork' ? messages : [] }
    await d.dispatch('session.load', input, () => {
      d.id = 'loaded'
      return { id: d.id }
    })
    if (action !== 'clear') d.id = 'new'
    await d.dispatch('classic.SessionStart', { source: 'clear', session_id: d.id })
    const reply = await d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as { context?: string[] }
    if (action === 'clear') expect(reply.context?.[0]).toContain(note)
    else expect(reply.context).toBeUndefined()
  })
}

test('Başka oturumun hatırlatması eski yedeği korur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  const saved = [...d.disk.keys()].find(p => p.endsWith('.md'))!
  await d.clock.advance(15 * 24 * 60 * MINUTE)
  d.id = 'other'
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  expect(d.disk.has(saved)).toBe(true)
})

test('Oturum değişirse bekleyen ölçüm yeni tabana yazılmaz', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const usage = d.host.session.usage
  d.host.session.usage = async () => {
    d.host.session.usage = async () => ({ ...await usage(), context: { window: 1000000 } })
    d.id = 'next'
    await d.dispatch('session.start', {})
    return { ...await usage(), context: { window: 1000000, tokens: 350000 } }
  }
  await d.dispatch('turn.complete', { reason: 'answer', turnId: 'late' })
  expect(JSON.stringify([...d.state])).not.toContain('350000')
})

test('YAML silen Write ve alan değiştiren Edit reddedilir', async ($, on) => {
  const d = engine(on, $)
  const edit = noteEditor(on, $, d)
  d.file = '---\nowner: shared\n---\n' + heading + '\nEski'
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  expect((await edit('owner: shared', 'owner: mine')).deny).toBeDefined()
  expect((await write($, heading + '\nYeni')).deny).toBeDefined()
  expect((await edit('Eski', 'Yeni')).deny).toBeUndefined()
})

for (const initial of [undefined, '', '  \n']) {
  test('Yer tutucu yalnız Edit ile karta dönüşür / ' + initial?.length, async ($, on) => {
    const d = engine(on, $)
    d.file = initial
    await start($)
    await command($, 'stopover-note')
    await d.clock.settle()
    const placeholder = d.file
    if (initial === undefined) expect(placeholder).toContain(' · Stopover · abcd1234\n')
    else expect(placeholder).toBe(initial)
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    expect((await write($, heading + '\nYeni')).deny).toContain('Use Edit')
    expect(d.file).toBe(placeholder)
    await replaceNote($, d, heading + '\nYeni')
    await finish($, verified())
    await d.clock.settle()
    expect(d.records().at(-1)).toMatchObject({ result: 'saved:note', card: 'verified' })
    expect(d.disk.has(leasePath)).toBe(false)
  })
}

for (const problem of ['işaret yok', 'yinelenen başlık', 'yanlış işaret']) {
  test('Eksik devir /clear çalıştırmaz / ' + problem, async ($, on) => {
    const d = engine(on, $)
    await start($)
    await command($, 'stopover-handoff')
    await d.clock.settle()
    await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
    await replaceNote($, d, heading + '\nKısmi')
    if (problem === 'yinelenen başlık') d.file += '\n' + heading + '\nBaşka'
    await finish($, problem === 'işaret yok' ? 'STOPOVER-CARD: ' + heading : problem === 'yanlış işaret' ? verified() : handedOff)
    await d.clock.settle()
    expect(d.clears).toEqual([])
    expect(d.records().at(-1).card).not.toBe('verified')
  })
}

test('Yanıt sonrası önbellek bilgisi yoksa limit işi başlar', { options: { mode: 'auto', compactAt: 400000 } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.u.context.tokens = 410000
  await finish($)
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([autoPrompt])
})

test('Relay hazırlanırken soğuyan önbellekte otomatik istem gönderilmez', async () => {
  const d = desktopHost(true)
  d.host.stopoverRelay.armPrompt = async () => {
    const usage = await d.host.session.usage()
    d.host.session.usage = async () => ({ ...usage, promptCache: { ...usage.promptCache!, isWarm: false } })
  }
  await d.dispatch('session.start', {})
  await d.advance(3000)
  expect(d.prompts).toEqual([])
})

for (const source of ['official', 'Stopover']) {
  test('Günlük yazılırken ilk mesaj hatırlatmayı alır / ' + source, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    if (source === 'Stopover') await d.start()
    else await d.dispatch('session.start', {})
    let context: string[] | undefined
    const save = d.host.fs.write
    d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
      if (path === logPath && text.includes('"result":"compacted')) {
        d.host.fs.write = save
        const reply = await d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as { context?: string[] }
        context = reply.context
      }
      return save(path, text, options)
    }) as typeof save
    await d.deliver(d.marks[0])
    await clock.settle()
    expect(context?.[0]).toContain(note)
    expect(context?.[0]).toContain('/snapshots/')
    expect(context?.[0]).toContain('/work/main.jsonl')
  })
}

test('Özet sonrası ilk ölçüm beklenirken başlangıç Auto kurmaz', automatic, async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  expect(d.prompts).toEqual([])
})

test('Geciken günlük güncellemesi ikinci özetin ölçümüyle ezilmez', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  d.conflicts = d.logTries + 10
  d.measure(123000)
  await finish($)
  d.conflicts = 0
  await d.clock.advance(1)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  d.measure(67000)
  await finish($)
  expect(d.records().map(row => row.contextAfter)).toEqual([123000, 67000])
})

test('Motor yedeği yazılamasa da not ve transkript yolları taşınır', async ($, on) => {
  const d = engine(on, $)
  d.writeError = true
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  const reminder = (await send($, 'devam')).context?.[0]
  expect(reminder).toContain(note)
  expect(reminder).toContain(d.transcript)
  expect(reminder).not.toContain('Snapshot:')
})

test('Uzun kartın yoluyla birlikte özete giren bölümü 12K ile sınırlıdır', async ($, on) => {
  const d = engine(on, $)
  await start($)
  await command($, 'stopover-compact')
  await completeCard($, d, 'a'.repeat(13000))
  const card = d.compacts[0]!.instructions!.split('Session handoff card:\n')[1]!.split('\n\nVerbatim')[0]!
  expect(card.length).toBeLessThanOrEqual(12000)
  expect(card).toContain('[truncated, full card in ' + note + ']')
  expect(d.file!.length).toBeGreaterThan(13000)
})

for (const count of [40000, 160000]) {
  test('Ölçülmemiş resume tabanı dar pencerede Auto kapatmaz / ' + count,
    { options: { mode: 'auto', compactAt: 0 } }, async ($, on) => {
      const d = engine(on, $)
      d.breakdownError = true
      d.u.context.window = 200000
      d.measure(count)
      await start($)
      await $.classic.SessionStart({ source: 'resume', session_id: id })
      expect(d.toasts).toEqual([])
      expect((await command($, 'stopover')).text).toContain(count === 40000 ? '/ 102.9K' : '/ 120K')
      await d.clock.advance(3000)
      expect(d.prompts).toEqual(count < 120000 ? [] : [autoPrompt])
    })
}

test('Ortak depoda yalnız süresi devam eden devir eski yedeği korur', async ($, on) => {
  const active = root + 'snapshots/other/abc-123-fallback.md'
  const expired = root + 'snapshots/other/def-456-fallback.md'
  const now = 15 * 24 * 60 * MINUTE
  const d = engine(on, $, undefined, {
    'handoff:abc': { path: active, expiresAt: now + MINUTE },
    'handoff:def': { path: expired, expiresAt: now - 1 },
  })
  d.disk.set(active, 'active')
  d.disk.set(expired, 'expired')
  await d.clock.advance(now)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  expect(d.disk.has(active)).toBe(true)
  expect(d.disk.has(expired)).toBe(false)
})

for (const phase of ['before', 'submitting', 'injected']) {
  test('Motor yalnız gönderim öncesinde kartı iptal eder / ' + phase, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost(true)
    d.host.stopoverRelay.status = async () => ({ injected: phase === 'injected' })
    if (phase === 'before') d.host.stopoverRelay.armPrompt = async () => { await d.deliver() }
    else {
      const submit = d.host.prompt.submit
      d.host.prompt.submit = async input => {
        const accepted = submit(input)
        await d.deliver()
        return accepted
      }
    }
    await d.dispatch('session.start', {})
    await d.advance(3000)
    await clock.settle()
    if (phase === 'before') {
      expect(d.prompts).toEqual([])
      expect(d.records().map(row => row.result)).toContain('skipped:engine-compacted')
    } else {
      d.disk.set(note, peer)
      await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
      const edit = await d.dispatch('tool.call', { tool: 'Edit', file_path: note, old_string: 'B1', new_string: 'B2' })
      expect(edit).toMatchObject({ deny: expect.stringContaining('Only change') })
    }
  })
}

test('Motor sıkıştırırken gelen istem sonraki Grep işaretçisini kaybettirmez', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const prompt = (text: string) => d.dispatch('prompt.submit', { origin, text }, e => e) as Promise<{ context?: string[] }>
  await d.dispatch('session.compact', { trigger: 'auto', messages }, async () => {
    expect((await prompt('sürerken')).context).toBeUndefined()
    return { messages, tokensBefore: 300000, tokensAfter: 30000 }
  })
  expect((await prompt('sonra')).context?.[0]).toContain('Grep')
  expect((await prompt('tekrar')).context).toBeUndefined()
})

test('Örtüşen iki istemden yalnız biri Grep işaretçisini alır', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.deliver()
  const reply = await d.dispatch('prompt.submit', { origin, text: 'ilk' }, async first => {
    const second = await d.dispatch('prompt.submit', { origin, text: 'ikinci' }, e => e) as { context?: string[] }
    expect(second.context).toBeUndefined()
    return first
  }) as { context?: string[] }
  expect(reply.context?.[0]).toContain('Grep')
})

test('Aynı anda başlayan istemler çıkarılan Grep işaretçisini bir kez iletir', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.deliver()
  await d.dispatch('prompt.submit', { origin, text: 'bağlamı çıkar' }, () => ({}))
  const replies = await Promise.all(['ilk', 'ikinci'].map(text =>
    d.dispatch('prompt.submit', { origin, text }, e => e) as Promise<{ context?: string[] }>))
  expect(replies.filter(reply => reply.context?.[0]?.includes('Grep'))).toHaveLength(1)
})

test('Motor özeti sonrası hatırlatma kaydedilirken gelen ilk mesaj yolları alır', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const save = d.host.state.set
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let started!: () => void
  const saving = new Promise<void>(resolve => { started = resolve })
  d.host.state.set = (async (...args: Parameters<typeof save>) => {
    if (JSON.stringify(args[1]).includes('/snapshots/')) {
      started()
      await gate
    }
    return save(...args)
  }) as typeof save
  const compact = d.deliver()
  await saving
  const prompt = d.dispatch('prompt.submit', { origin, text: 'next' }, e => e)
  release()
  await compact
  const reply = await prompt as { context?: string[] }
  expect(reply.context?.[0]).toContain(note)
  expect(reply.context?.[0]).toContain('/snapshots/')
})

test('Kart turu başlamadan yazılan proje anahtarı öğrenilmez', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  const label = heading.replace('abcd1234', 'cd66ff27')
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  await replaceNote($, d, label + '\nBaşka tur')
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await finish($, verified(label))
  await d.clock.settle()
  expect(states.at(-1)?.cardKeys ?? []).toEqual([])
  expect(d.records().at(-1).card).not.toBe('verified')
})

for (const noFolder of [false, true]) {
  test('Eski hatırlatma tüm kaynak yedeklerini korur / hedefin klasörü yok ' + noFolder, async ($, on) => {
    const d = engine(on, $)
    const saved = root + 'snapshots/source/abc-123-fallback.md'
    const other = root + 'snapshots/other/note-before-12.md'
    d.disk.set(saved, 'snapshot')
    d.disk.set(other, 'note')
    on('state.get', { plugin: 'stopover', key: 'session' }, async (_, e, next) => {
      const result = await next(e)
      if (e.id === id && result.value && !result.value.value) {
        result.value.value = { shape: 'stopover-v1', value: { afterCompact: false, reminder: 'Snapshot: ' + saved + '\n' + other } }
      }
      return result
    })
    await d.clock.advance(15 * 24 * 60 * MINUTE)
    await start($)
    if (noFolder) {
      d.id = 'different'
      await start($)
    }
    await $.session.compact({ trigger: 'auto', messages })
    await d.clock.settle()
    expect(d.disk.has(saved)).toBe(true)
    expect(d.disk.has(other)).toBe(true)
  })
}

for (const source of ['session.start', 'session.load']) {
  test('Önbellek bilinmiyorsa Auto ilk yanıtı bekler / ' + source, async () => {
    const d = desktopHost(true)
    const usage = await d.host.session.usage()
    d.host.session.usage = async () => ({ ...usage, promptCache: undefined })
    await d.dispatch(source, { id }, () => ({ id }))
    await d.advance(46 * MINUTE)
    expect(d.prompts).toEqual([])
    await d.dispatch('turn.complete', { turnId: 'answer', reason: 'answer' })
    await d.advance(3000)
    expect(d.prompts).toHaveLength(1)
  })
}

test('Eşleşmeyen ölçüm günlüğü yazmaz ve 24 saatte düşer', async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  d.disk.set(logPath, '{"result":"started"}\n')
  const writes = d.logTries
  d.measure(70000)
  await finish($)
  await command($, 'stopover')
  expect(d.logTries).toBe(writes)
  expect(states.at(-1)?.contextUpdates).toHaveLength(1)
  await d.clock.advance(24 * 60 * MINUTE)
  await command($, 'stopover')
  expect(states.at(-1)?.contextUpdates).toEqual([])
  expect(d.logTries).toBe(writes)
})

for (const initial of [undefined, '  ']) {
  test('Yer tutucu yarışında diğer oturumun kartı korunur / ' + initial?.length, async ($, on) => {
    const d = engine(on, $)
    d.file = initial
    let writes = 0
    d.beforeWrite = path => { if (path === note && ++writes === 1) d.file = peer }
    await start($)
    await command($, 'stopover-note')
    await d.clock.settle()
    expect(writes).toBe(initial === undefined ? 1 : 0)
    if (initial !== undefined) {
      expect(d.file).toBe(initial)
      d.file = peer
    }
    expect(d.file).toBe(peer)
    expect((await write($, heading)).deny).toContain('Use Edit')
    await completeCardWithoutEdit($, d)
    expect(d.records().at(-1).result).toBe('failed:note')
    expect(d.file).toBe(peer)
  })
}

for (const phase of ['motor', 'yedek', 'talimat']) {
  test('Motor özeti sırasında ikinci istek gönderilmez / ' + phase, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    d.reject = () => { throw Error('network') }
    await d.start()
    expect(d.calls).toEqual([0])
    if (phase === 'motor') {
      await d.dispatch('session.compact', { trigger: 'auto', messages }, async () => {
        await d.advance(5000)
        return { messages }
      })
    } else if (phase === 'yedek') {
      const save = d.host.fs.write
      d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
        if (path.endsWith('.md')) await d.advance(5000)
        return save(path, text, options)
      }) as typeof save
      await d.deliver()
    } else {
      const read = d.host.fs.read
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      let started!: () => void
      const saving = new Promise<void>(resolve => { started = resolve })
      const save = d.host.fs.write
      d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
        if (path.endsWith('.md')) { started(); await gate }
        return save(path, text, options)
      }) as typeof save
      let compact
      d.host.fs.read = (async (path: string) => {
        if (path === note) {
          compact = d.deliver()
          await saving
        }
        return read(path)
      }) as typeof read
      await d.advance(5000)
      release()
      await compact
    }
    await d.advance(10 * MINUTE)
    await clock.settle()
    expect(d.calls).toEqual([0])
    expect(d.records().filter(r => r.kind === 'manual').map(r => r.result)).toEqual(['started', 'compacted:by-other'])
  })
}

for (const sameId of [false, true]) {
  test('Geciken motor özeti yeni oturuma taşınmaz / aynı kimlik ' + sameId, async () => {
    const d = desktopHost()
    await d.dispatch('session.start', {})
    await d.dispatch('session.compact', { trigger: 'auto', messages }, async () => {
      if (!sameId) d.id = 'next'
      await d.dispatch('session.start', {})
      return { messages }
    })
    expect(JSON.stringify([...d.state])).not.toContain('awaitingContext')
    expect(JSON.stringify([...d.state])).not.toContain('/snapshots/')
  })
}

test('Not yedeği yazılırken aynı yol dolarsa iki içerik de korunur', async ($, on) => {
  const d = engine(on, $)
  d.file = peer
  on('tool.call', { tool: 'Bash' }, () => {
    d.file = heading + '\nYeni'
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  d.beforeWrite = path => {
    if (path.endsWith('/note-before-0.md')) d.disk.set(path, 'önceki')
  }
  await start($)
  await command($, 'stopover-note')
  await d.clock.settle()
  await $.turn.start({ text: d.prompts[0]!, turnId: 't1' })
  await noteTool($)
  const backups = [...d.disk.keys()].filter(p => p.includes('note-before-'))
  expect(backups.map(path => d.disk.get(path))).toEqual(['önceki', peer])
})

test('Motor özeti sürerken kurulan yeniden deneme de bekler', async () => {
  const d = desktopHost()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let compact
  d.reject = () => {
    if (d.calls.length === 1) {
      compact = d.dispatch('session.compact', { trigger: 'auto', messages }, async () => {
        await gate
        return { messages }
      })
    }
    throw Error('network')
  }
  await d.start()
  await d.advance(5000)
  release()
  await compact
  expect(d.calls).toEqual([0])
})

function resumedPair() {
  const disk = new Map<string, string>()
  const versions = new Map<string, number>()
  return [desktopHost(true, disk, versions), desktopHost(true, disk, versions)] as const
}

test('İki süreç aynı anda eşiği geçince tek kart ve tek özet istenir', async () => {
  const pair = resumedPair()
  await Promise.all(pair.map(d => d.dispatch('session.start', {})))
  await Promise.all(pair.map(d => d.advance(3000)))
  const winner = pair.find(d => d.prompts.length)!
  const loser = pair.find(d => !d.prompts.length)!
  expect(winner.prompts).toHaveLength(1)
  expect(loser.records().filter(r => r.result === 'skipped:other-process')).toHaveLength(1)
  expect(loser.toasts).toEqual(['Stopover is already working on this session in another window.'])
  const lease = JSON.parse(winner.disk.get(leasePath)!)
  expect(lease.owner).toBeTruthy()
  expect(lease.expiresAt).toBeGreaterThan(10 * MINUTE)
  await winner.advance(5 * MINUTE)
  expect(JSON.parse(winner.disk.get(leasePath)!).expiresAt).toBeGreaterThan(lease.expiresAt)
  winner.host.session.compact = async () => {
    winner.calls.push(1)
    return { messages, tokensBefore: 300000, tokensAfter: 30000 }
  }
  await winner.dispatch('turn.start', { text: winner.prompts[0], turnId: 't1' })
  await winner.dispatch('turn.complete', { reason: 'answer', answer: 'Done', turnId: 't1' })
  await winner.advance(0)
  expect(winner.calls).toHaveLength(1)
  expect(loser.calls).toEqual([])
  expect(winner.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', attempt: lease.attempt })
  expect(winner.disk.has(leasePath)).toBe(false)
})

test('Çöken süreçten sonra kira devralınır, eski sahip yeni kirayı silemez', async () => {
  const [old, next] = resumedPair()
  await old.dispatch('session.start', {})
  await old.advance(3000)
  const first = JSON.parse(old.disk.get(leasePath)!)
  await next.advance(first.expiresAt)
  await next.dispatch('session.start', {})
  await next.advance(3000)
  expect(next.prompts).toHaveLength(1)
  const current = next.disk.get(leasePath)!
  expect(JSON.parse(current).owner).not.toBe(first.owner)
  await old.dispatch('turn.start', { text: old.prompts[0], turnId: 't1' })
  await old.dispatch('turn.complete', { reason: 'answer', answer: 'Done', turnId: 't1' })
  await old.advance(0)
  expect(old.calls).toEqual([])
  expect(old.disk.get(leasePath)).toBe(current)
  await next.dispatch('prompt.edit', { inputText: 'iptal' })
  expect(old.disk.has(leasePath)).toBe(false)
})

for (const action of ['note', 'compact', 'handoff']) {
  test('Elle başlatılan iş başka sürecin kirasını beklemez / ' + action, async ($, on) => {
    const d = engine(on, $)
    const lease = JSON.stringify({ owner: 'other', attempt: 'first', expiresAt: 12 * MINUTE })
    d.disk.set(leasePath, lease)
    await start($)
    await command($, 'stopover-' + action)
    expect(d.toasts).toEqual(['Stopover bu oturum için başka bir pencerede çalışıyor.'])
    expect(d.records().at(-1).result).toBe('skipped:other-process')
    expect(d.prompts).toEqual([])
    expect(d.disk.get(leasePath)).toBe(lease)
  })
}

test('Auto iki yedek hatasından sonra doğrulanmış işaretçiyi özete ve hatırlatmaya ekler', automatic, async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.unreadableFile = d.transcript
  on('session.messages', () => ({ value: [] }))
  await start($)
  await d.clock.advance(3000)
  await completeCardWithoutEdit($, d)
  const path = [...d.disk.keys()].find(p => p.endsWith('-pointer.md'))!
  expect(d.toasts[0]).toContain('Transkriptin yolu ve boyutu')
  expect(d.disk.get(path)).toContain('first ' + d.source.length + ' bytes')
  expect(d.disk.get(path)).toContain(d.transcript)
  expect(d.disk.get(path)).toContain(new Date(3000).toISOString())
  expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:pointer', 'compacted:summarizer'])
  expect(d.records().at(-1)).toMatchObject({ backup: 'pointer', card: 'snapshot' })
  expect(d.compacts[0]?.instructions).toContain(d.disk.get(path)!)
  const reminder = (await send($, 'devam')).context?.[0]
  expect(reminder).toContain('Transcript pointer: ' + path)
  expect(reminder).toContain(note)
  expect(reminder).toContain(d.transcript)
})

for (const previous of [false, true]) {
  test('Auto yedeksiz özeti atlar ve seyrelen aralıklarla yeniden dener / eski kart ' + previous, automatic, async ($, on) => {
    const d = engine(on, $)
    d.measure(300000)
    d.corrupt = true
    if (previous) d.file = heading + '\nEski'
    await start($)
    await d.clock.advance(3000)
    expect(d.prompts).toEqual([])
    expect(d.records().at(-1)).toMatchObject({ result: 'skipped:no-backup', backup: 'none', card: previous ? 'previous' : 'snapshot' })
    expect(d.disk.has(leasePath)).toBe(false)
    await finish($)
    await d.clock.advance(MINUTE - 1)
    expect(d.records().filter(r => r.result === 'started')).toHaveLength(1)
    await d.clock.advance(1)
    expect(d.records().filter(r => r.result === 'started')).toHaveLength(2)
    expect(d.prompts).toEqual([])
    expect(d.toasts).toHaveLength(1)
    expect(d.toasts[0]).toContain('Claude Code kendi sınırına')
    expect(d.compacts).toEqual([])
    d.corrupt = false
    d.measure(180000)
    await finish($)
    d.measure(300000)
    await finish($)
    await d.clock.advance(3000)
    await completeCardWithoutEdit($, d)
    expect(d.compacts).toHaveLength(1)
  })
}

test('Auto yedeksiz de doğrulanmış güncel kartla özetler', automatic, async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  d.corrupt = true
  await completeCard($, d)
  expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', backup: 'none', card: 'verified' })
  expect(d.compacts).toHaveLength(1)
  expect(d.disk.has(leasePath)).toBe(false)
})

// The SDK on macOS treats Windows drive letters as relative paths.
test('Windows iCloud yer tutucusu boş notla değiştirilmez', async () => {
  const path = 'C:\\notes\\shared.md'
  const d = desktopHost(false, new Map(), new Map(), path)
  d.disk.set('C:\\notes\\.shared.md.icloud', '')
  await d.dispatch('session.start', {})
  await d.dispatch('command.run', { command: 'stopover-note', args: '' })
  await d.advance(0)
  expect(d.prompts).toEqual([])
  expect(d.disk.has(path)).toBe(false)
  expect(d.disk.has(leasePath)).toBe(false)
  expect(d.records().at(-1).result).toBe('failed:note')
})

test('Masaüstü kuyruğunda kart ve yedek kaybolursa Auto özeti göndermez', async () => {
  const d = desktopHost(true)
  await d.start()
  expect(d.marks).toHaveLength(1)
  d.disk.delete(note)
  const snapshot = [...d.disk.keys()].find(p => p.endsWith('-manual.md'))!
  d.disk.delete(snapshot)
  const write = d.host.fs.write
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    if (path.includes('/snapshots/')) throw Error('disk')
    return write(path, text, options)
  }) as EngineInterface['fs']['write']
  expect((await d.deliver(d.marks[0])).skip).toBeDefined()
  expect(d.compacts).toEqual([])
  expect(d.records().at(-1).result).toBe('skipped:no-backup')
  expect(d.toasts[0]).toContain('Claude Code will compact at its own limit.')
  expect(d.disk.has(leasePath)).toBe(false)
})

test('Auto boş notu ve hiçbir yedeği yazamazsa kart istemeden durur', automatic, async ($, on) => {
  const d = engine(on, $)
  d.writeError = true
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  await d.clock.settle()
  expect(d.prompts).toEqual([])
  expect(d.compacts).toEqual([])
  expect(d.records().map(r => r.result)).toEqual(['started', 'snapshot:none', 'skipped:no-backup'])
  expect(d.toasts).toHaveLength(1)
  expect(d.disk.has(leasePath)).toBe(false)
})

test('Boşta kalan oturumda aynı kira çakışması tek bildirim verir', idleOptions, async ($, on) => {
  const d = engine(on, $)
  d.measure(275000)
  await start($)
  await d.clock.advance(44 * MINUTE)
  const lease = JSON.stringify({ owner: 'other', attempt: 'first', expiresAt: 55 * MINUTE })
  d.disk.set(leasePath, lease)
  await d.clock.advance(MINUTE)
  await finish($)
  await d.clock.advance(MINUTE)
  expect(d.records().filter(r => r.result === 'skipped:other-process')).toHaveLength(2)
  expect(d.prompts).toEqual([])
  expect(d.toasts).toHaveLength(1)
  expect(d.disk.get(leasePath)).toBe(lease)
})

test('Hazırlık sırasında motor özeti hatırlatmayı kaydeder ve kirayı bırakır', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const save = d.host.fs.write
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  let started!: () => void
  const saving = new Promise<void>(resolve => { started = resolve })
  let compact
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    if (path.endsWith('-manual.md')) {
      compact = d.deliver()
      await saving
    } else if (path.endsWith('.md')) {
      started()
      await gate
    }
    return save(path, text, options)
  }) as typeof save
  await d.dispatch('command.run', { command: 'stopover-compact', args: '' })
  resume()
  await compact
  await clock.settle()
  const state = JSON.stringify([...d.state])
  expect(state).toContain('"afterCompact":true')
  expect(state).toContain('Snapshot: ')
  expect(state).toContain('/work/main.jsonl')
  expect(d.disk.has(leasePath)).toBe(false)
  expect(d.records().filter(r => r.result === 'skipped:engine-compacted')).toHaveLength(1)
})

test('Devir referansı yazılırken iptal edilen kira yenilenmez', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.dispatch('command.run', { command: 'stopover-handoff', args: '', origin })
  await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
  let edited = false
  d.host.store = { set: async () => {
    edited = true
    await d.dispatch('prompt.edit', { inputText: 'devam' })
  } } as unknown as EngineInterface['store']
  await d.dispatch('turn.complete', { reason: 'answer', answer: 'Done', turnId: 't1' })
  await d.advance(0)
  expect(edited).toBe(true)
  expect(d.disk.has(leasePath)).toBe(false)
  await d.advance(15 * MINUTE)
  expect(d.disk.has(leasePath)).toBe(false)
})

for (const outcome of ['devralındı', 'sürüm değişti', 'yazma hatası', 'yenilendi']) {
  test('Son not okumasından sonra clear kirayı denetler / ' + outcome, async () => {
    const versions = new Map<string, number>()
    const d = desktopHost(false, new Map(), versions)
    await d.dispatch('session.start', {})
    await d.dispatch('command.run', { command: 'stopover-handoff', args: '', origin })
    await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
    await d.dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note + ' "' + heading + '"' }, () => {
      d.disk.set(note, heading + '\nYeni')
      versions.set(note, (versions.get(note) ?? 1) + 1)
      return {}
    })
    const read = d.host.fs.read
    const now = d.host.clock.now
    const run = d.host.command.run
    d.host.command.run = async request => {
      d.host.clock.now = now
      return run(request)
    }
    let reads = 0
    d.host.fs.read = (async (path: string) => {
      if (path === note && ++reads === 3) {
        d.host.clock.now = async () => 12 * MINUTE - 1
        if (outcome === 'devralındı' || outcome === 'sürüm değişti') versions.set(leasePath, 2)
        if (outcome === 'devralındı') d.disk.set(leasePath, JSON.stringify({ owner: 'other', expiresAt: 24 * MINUTE }))
        if (outcome === 'yazma hatası') {
          const save = d.host.fs.write
          d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
            if (path === leasePath) throw Error('disk')
            return save(path, text, options)
          }) as typeof save
        }
      }
      return read(path)
    }) as typeof read
    await d.dispatch('turn.complete', { reason: 'answer', answer: handedOff, turnId: 't1' })
    await d.advance(0)
    expect(d.marks).toHaveLength(outcome === 'yenilendi' ? 1 : 0)
    expect(reads).toBe(3)
    if (outcome === 'yenilendi') expect(JSON.parse(d.disk.get(leasePath)!).expiresAt).toBeGreaterThan(12 * MINUTE)
    else expect(d.records().at(-1).result).toBe(outcome === 'yazma hatası' ? 'skipped:lease-error' : 'skipped:other-process')
  })
}

for (const cause of ['kısaldı', 'silindi', 'bağlantı', 'yol değişti', 'mesaj yedeği']) {
  test('İşaretçi kaynağı özetten önce doğrulanır / ' + cause, automatic, async ($, on) => {
    const d = engine(on, $)
    d.measure(300000)
    d.unreadableFile = d.transcript
    let retry = false
    on('session.messages', () => ({ value: retry && cause === 'mesaj yedeği' ? messages : [] }))
    await start($)
    await d.clock.advance(3000)
    expect(d.records().at(-1).result).toBe('snapshot:pointer')
    retry = true
    if (cause === 'yol değişti') d.unreadableFile = d.transcript = '/work/other.jsonl'
    else if (cause === 'silindi') d.transcriptMissing = true
    else if (cause === 'bağlantı') d.transcriptLink = true
    else d.source = 'x'
    await completeCardWithoutEdit($, d)
    if (cause === 'mesaj yedeği') {
      expect(d.compacts[0]?.instructions).toContain('-fallback.md')
    } else {
      expect(d.compacts).toEqual([])
      expect(d.records().at(-1).result).toBe('skipped:no-backup')
    }
  })
}

test('Oturum hatasında yalnız yapılandırılmış mutlak nota Write engellenir', { options: { handoffFile: '/notes/shared.md' } }, async ($, on) => {
  const d = engine(on, $)
  d.idError = true
  expect((await write($, 'x', '/notes/shared.md')).deny).toContain('Use Edit')
  expect((await write($, 'x', '/other/shared.md')).deny).toBeUndefined()
})

test('Kart turundan sonra yedek kaybolursa Auto bir dakika sonra yeniden dener', automatic, async ($, on) => {
  const d = engine(on, $)
  const states = sessionChanges(on)
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  d.corrupt = true
  await completeCardWithoutEdit($, d)
  expect(states.at(-1)?.auto).toMatchObject({ attempts: 1, nextAt: d.clock.now() + MINUTE })
  d.corrupt = false
  await d.clock.advance(MINUTE)
  expect(d.prompts).toHaveLength(2)
})

test('Otomatik deneme kesilince yedek bildirimi aynı eşikte tekrarlanmaz', automatic, async ($, on) => {
  on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
  const d = engine(on, $)
  d.measure(300000)
  await start($)
  await d.clock.advance(3000)
  d.corrupt = true
  await completeCardWithoutEdit($, d)
  d.measure(311000)
  await finish($)
  await typeDraft($)
  await finish($)
  await d.clock.advance(MINUTE)
  expect(d.prompts).toHaveLength(1)
  expect(d.records().filter(r => r.result === 'skipped:no-backup')).toHaveLength(2)
  expect(d.toasts).toHaveLength(1)
  d.measure(100000)
  await finish($)
  d.measure(300000)
  await finish($)
  await d.clock.advance(3000)
  expect(d.toasts).toHaveLength(2)
})

test('Kira yazılamazsa elle özet kartla sürer', async ($, on) => {
  const d = engine(on, $)
  d.leaseError = true
  await start($)
  await command($, 'stopover-compact')
  expect(d.file).toContain(' · Stopover · ')
  await completeCard($, d)
  expect(d.compacts).toHaveLength(1)
  expect(d.records().at(-1).card).toBe('verified')
})

test('Kira yazılamazsa Auto tek uyarıyla durur', automatic, async ($, on) => {
  const d = engine(on, $)
  d.measure(300000)
  d.leaseError = true
  await start($)
  await d.clock.advance(3000)
  await finish($)
  await d.clock.advance(2 * MINUTE)
  expect(d.prompts).toEqual([])
  expect(d.records().filter(r => r.result === 'skipped:lease-error')).toHaveLength(2)
  expect(d.toasts).toHaveLength(1)
})

for (const phase of ['engel', 'ret', 'iptal', 'dış değişiklik']) {
  test('Yarım kalan kartta yalnız kendi yer tutucusu silinir / ' + phase, async ($, on) => {
    on('prompt.edit', (_, e) => ({ text: e.inputText, cursor: e.inputText.length }))
    const d = engine(on, $)
    let created = false
    d.beforeWrite = path => {
      if (path.endsWith('-manual.md') && phase === 'engel') d.draft = 'taslak'
      if (path === note) created = true
    }
    d.drop = phase === 'ret'
    await start($)
    await command($, 'stopover-compact')
    await d.clock.settle()
    if (phase === 'dış değişiklik') d.file = peer
    if (phase === 'iptal' || phase === 'dış değişiklik') await typeDraft($)
    expect(created).toBe(phase !== 'engel')
    expect(d.file).toBe(phase === 'dış değişiklik' ? peer : undefined)
    expect(d.disk.has(leasePath)).toBe(false)
  })
}

test('Uzun uykudan sonra aynı sürümdeki kira yenilenir', async () => {
  const d = desktopHost(true)
  await d.dispatch('session.start', {})
  await d.advance(3000)
  d.host.clock.now = async () => 20 * MINUTE
  await d.advance(5 * MINUTE)
  expect(d.records().at(-1).result).toBe('started')
  expect(JSON.parse(d.disk.get(leasePath)!).expiresAt).toBe(32 * MINUTE)
})

for (const changed of [false, true]) {
  test('Yarım kira okumasında sürüm belirleyicidir / değişti ' + changed, async () => {
    const versions = new Map<string, number>()
    const d = desktopHost(false, new Map(), versions)
    await d.dispatch('session.start', {})
    await d.dispatch('command.run', { command: 'stopover-compact', args: '', origin })
    if (changed) versions.set(leasePath, 2)
    const read = d.host.fs.read
    d.host.fs.read = (async (path: string) => path === leasePath ? '{"owner":' : read(path)) as typeof read
    await d.advance(5 * MINUTE)
    expect(d.records().at(-1).result).toBe(changed ? 'skipped:other-process' : 'started')
    if (!changed) expect(JSON.parse(d.disk.get(leasePath)!).expiresAt).toBe(17 * MINUTE)
  })
}

test('Kira kontrolü sırasında başlayan yenilemenin yarım yazısı beklenir', async () => {
  const versions = new Map<string, number>()
  const d = desktopHost(false, new Map(), versions)
  await d.dispatch('session.start', {})
  await d.dispatch('command.run', { command: 'stopover-compact', args: '', origin })
  const { stat, read, write } = d.host.fs
  let started!: () => void
  const writing = new Promise<void>(resolve => { started = resolve })
  let resume!: () => void
  const gate = new Promise<void>(resolve => { resume = resolve })
  let timer: Promise<void> | undefined
  d.host.fs.stat = async path => {
    if (path === leasePath) {
      d.host.fs.stat = stat
      timer = d.advance(5 * MINUTE)
      await writing
    }
    return stat(path)
  }
  d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
    const result = await write(path, text, options)
    if (path === leasePath) {
      started()
      await gate
    }
    return result
  }) as typeof write
  let partial = false
  d.host.fs.read = (async (path: string) => {
    if (path !== leasePath) return read(path)
    partial = true
    resume()
    return '{'
  }) as typeof read
  const reply = await d.dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note }) as { deny?: string }
  await timer
  expect(partial).toBe(true)
  expect(reply.deny).toBeUndefined()
  expect(JSON.parse(d.disk.get(leasePath)!).expiresAt).toBe(17 * MINUTE)
})

test('Eşzamanlı yazma hatasından sonra kira yenilemesi yeniden denenir', async () => {
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.dispatch('command.run', { command: 'stopover-compact', args: '', origin })
  d.host.clock.now = async () => 12 * MINUTE
  const edit = () => d.dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note }) as Promise<{ deny?: string }>
  const write = d.host.fs.write
  d.host.fs.write = () => { throw Error('disk') }
  expect((await edit()).deny).toBeTruthy()
  d.host.fs.write = write
  expect((await edit()).deny).toBeUndefined()
  expect(JSON.parse(d.disk.get(leasePath)!).expiresAt).toBe(24 * MINUTE)
})

for (const action of ['compact', 'clear']) {
  test('Yenileme hatası sürmekte olan çağrının hatırlatmasını silmez / ' + action, async () => {
    const d = desktopHost()
    const failRenewal = async () => {
      const write = d.host.fs.write
      d.host.fs.write = (async (path: string, text: string, options: { ifVersion: number }) => {
        if (path === leasePath) throw Error('disk')
        return write(path, text, options)
      }) as typeof write
      await d.advance(5 * MINUTE)
      d.host.fs.write = write
    }
    if (action === 'compact') {
      d.host.session.compact = async () => {
        await failRenewal()
        return { messages, tokensBefore: 300000, tokensAfter: 30000 }
      }
      await d.start()
    } else {
      d.host.command.run = async () => {
        await failRenewal()
        d.id = 'new'
        return {}
      }
      await d.dispatch('session.start', {})
      await d.dispatch('command.run', { command: 'stopover-handoff', args: '', origin })
      await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
      await d.dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note + ' "' + heading + '"' }, () => {
        d.disk.set(note, heading + '\nYeni')
        return {}
      })
      await d.dispatch('turn.complete', { reason: 'answer', answer: handedOff, turnId: 't1' })
      await d.advance(0)
      await d.dispatch('classic.SessionStart', { source: 'clear', session_id: d.id })
    }
    expect(d.records().map(r => r.result)).toEqual(['started', action === 'compact' ? 'compacted:summarizer' : 'cleared'])
    expect(JSON.stringify([...d.state])).toContain('Handoff note: ' + note)
    expect(d.disk.has(leasePath)).toBe(false)
  })
}

test('Kimlik alınamazsa ev dizinindeki not Write korumasını sürdürür', { options: { handoffFile: '~/x/Notes.md' } }, async ($, on) => {
  const d = engine(on, $)
  d.idError = true
  expect((await write($, 'x', '/home/test/x/Notes.md')).deny).toContain('Use Edit')
  expect((await write($, 'x', '/other/Notes.md')).deny).toBeUndefined()
})

test('Çalışma dizini alınamazsa başlangıçtaki varsayılan not korunur', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.cwdError = true
  expect((await write($, 'x', note)).deny).toContain('Use Edit')
  expect((await write($, 'x', '/other/work-0f884e03.md')).deny).toBeUndefined()
})

test('Silinemeyen kendi kirasını yeni elle iş devralır', async () => {
  const d = desktopHost()
  const remove = d.host.fs.remove
  d.host.fs.remove = async () => { throw Error('disk') }
  d.host.session.compact = async () => ({ messages, tokensBefore: 300000, tokensAfter: 30000 })
  await d.start()
  const first = JSON.parse(d.disk.get(leasePath)!)
  d.host.fs.remove = remove
  await d.dispatch('command.run', { command: 'stopover-note', args: '', origin })
  expect(d.prompts).toHaveLength(2)
  const second = JSON.parse(d.disk.get(leasePath)!)
  expect(second.owner).toBe(first.owner)
  expect(second.attempt).not.toBe(first.attempt)
})

for (const auto of [false, true]) {
  for (const problem of ['dizin', 'link', 'sürümsüz']) {
    test('Geçersiz kira yolu edinme hatasıdır / ' + problem + ' / Auto ' + auto, async () => {
      const d = desktopHost(auto)
      d.disk.set(leasePath, 'invalid')
      const stat = d.host.fs.stat
      d.host.fs.stat = async path => path === leasePath ? {
        ...await stat(path), kind: problem === 'dizin' ? 'dir' : 'file', isLink: problem === 'link',
        version: problem === 'sürümsüz' ? 0 : 1,
      } : stat(path)
      await d.dispatch('session.start', {})
      if (auto) await d.advance(3000)
      else await d.dispatch('command.run', { command: 'stopover-compact', args: '', origin })
      expect(d.records().at(-1).result).toBe(auto ? 'skipped:lease-error' : 'started')
      expect(d.prompts).toHaveLength(auto ? 0 : 1)
      expect(d.disk.get(leasePath)).toBe('invalid')
    })
  }
}

sdkTest('Varsayılan ayarlarda eşik ve boşta kalma özet ya da kart başlatmaz', async ($, on) => {
  const d = engine(on, $)
  d.measure(550000)
  await start($)
  await finish($)
  await d.clock.advance(46 * MINUTE)
  expect(d.compacts).toEqual([])
  expect(d.prompts).toEqual([])
  expect(d.disk.has(note)).toBe(false)
  const ui = await $.ui.mount(panel)
  await ui.press({ key: 'settings' })
  expect(await ui.find({ key: 'handoff' })).toBeUndefined()
  expect(await ui.find({ key: 'note' })).toBeUndefined()
  await ui.unmount()
})

sdkTest('Eski not yolu tek başına kartı açmaz, not ve devir komutları ayarı gösterir',
  { options: { handoffFile: note } }, async ($, on) => {
    const d = engine(on, $)
    d.file = peer
    await start($)
    for (const name of ['stopover-note', 'stopover-handoff']) {
      expect((await command($, name)).text).toContain('handoffCards')
    }
    await d.clock.settle()
    expect(d.file).toBe(peer)
    expect(d.noteReads).toBe(0)
    expect(d.prompts).toEqual([])
    expect(d.clears).toEqual([])
  })

sdkTest('Etkileşimsiz başlangıç kart uyarısını tüketmez', async ($, on) => {
  const d = engine(on, $)
  d.file = peer
  await start($, false)
  expect(d.toasts).toEqual([])
  await start($)
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toHaveLength(1)
})

sdkTest('Notlar listelenemezse kart uyarısı sonraki başlangıçta yeniden denenir', async ($, on) => {
  const d = engine(on, $)
  d.file = peer
  d.listError = true
  await start($)
  expect(d.toasts).toEqual([])
  d.listError = false
  await start($)
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toHaveLength(1)
})

sdkTest('Başka oturum kart uyarısını okuma ile yazma arasında aldıysa uyarı tekrarlanmaz', async ($, on) => {
  on('store.get', { key: 'notice:cards' }, () => ({ value: undefined }))
  const d = engine(on, $, undefined, { 'notice:cards': true })
  d.file = peer
  await start($)
  expect(d.toasts).toEqual([])
})

sdkTest('1.x notu olan kullanıcıya kartların kapandığı bir kez söylenir', async ($, on) => {
  const shared = {}
  const d = engine(on, $, undefined, shared)
  d.file = peer
  await start($)
  await d.clock.settle()
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toHaveLength(1)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await d.clock.settle()
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toHaveLength(1)
})

sdkTest('Notu olmayan yeni kullanıcı kart uyarısı görmez', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.file = peer
  await start($)
  await d.clock.settle()
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toEqual([])
})

sdkTest('Eski not yolu ayarlıysa kart uyarısı gösterilir', { options: { handoffFile: '/notes/x.md' } }, async ($, on) => {
  const d = engine(on, $)
  await start($)
  await d.clock.settle()
  expect(d.toasts.filter(text => text.includes('handoffCards'))).toHaveLength(1)
})

test('Kartlar açıkken yükseltme uyarısı gösterilmez', async ($, on) => {
  const d = engine(on, $)
  d.file = peer
  await start($)
  await d.clock.settle()
  expect(d.toasts.filter(text => text.includes('Stopover 2.0'))).toEqual([])
})

for (const trigger of ['manual', 'auto'] as const) {
  sdkTest('Motor çağrılmadan önce görüntü diskte, Grep işaretçisi tek kullanımlık / ' + trigger, async ($, on) => {
    const d = engine(on, $)
    await start($)
    d.source = JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'tool_use', name: 'Edit', input: { file_path: './src/main.ts' } },
    ] } })
    let before = ''
    d.beforeCompact = () => { before = [...d.disk.keys()].find(p => p.includes('/snapshots/')) ?? '' }
    await $.session.compact({ trigger, messages })
    expect(d.disk.get(before)).toContain('/work/src/main.ts')
    const reminder = (await send($, 'devam')).context
    expect(reminder).toEqual(['This session was compacted. Snapshot: ' + before + '. Full transcript: ' +
      d.transcript + '. Eksik ayrıntıyı tahmin etme, bu dosyada Grep ile ara.'])
    expect((await send($, 'ikinci')).context).toBeUndefined()
  })

  sdkTest('Kartsız Stopover özeti notu okumaz ve görüntüyü modele yüklemez / ' + trigger,
    { options: { mode: trigger, compactAt: 250000, language: 'en' } }, async ($, on) => {
      const d = engine(on, $)
      d.file = heading + '\nprivate note'
      d.measure(300000)
      await start($)
      if (trigger === 'manual') await command($, 'stopover-compact', 'keep focus')
      await d.clock.advance(3000)
      expect(d.compacts).toHaveLength(1)
      expect(d.compacts[0]?.instructions).toBe(trigger === 'manual' ? 'keep focus\n\n' + LESSONS : LESSONS)
      expect(d.prompts).toEqual([])
      expect(d.noteReads).toBe(0)
      expect(d.file).toBe(heading + '\nprivate note')
      expect(d.records().at(-1)).toMatchObject({ result: 'compacted:summarizer', card: 'snapshot' })
      const reminder = (await send($, 'next')).context?.[0]
      expect(reminder).toContain('Snapshot: ')
      expect(reminder).toContain(d.transcript)
      expect(reminder).toContain('Do not guess missing details. Use Grep to search this file.')
      expect(reminder).not.toContain(note)
    })
}

sdkTest('Mesaj yedeği araç sonucuyla gelen kullanıcı metnini korur', async ($, on) => {
  const d = engine(on, $)
  d.transcriptMissing = true
  await start($)
  await $.session.compact({ trigger: 'auto', messages: [
    { role: 'assistant', text: 'reply', toolUses: [{ tool: 'Edit', tool_use_id: '1', input: { file_path: 'failed.ts' } }] },
    { role: 'user', text: 'ek istek', toolUses: [], toolResults: [{ tool_use_id: '1', text: 'hidden output', isError: true }] },
  ] })
  const path = [...d.disk.keys()].find(p => p.endsWith('-fallback.md'))!
  expect(d.disk.get(path)).toContain('## Latest user message\nek istek')
  expect(d.disk.get(path)).not.toContain('hidden output')
  expect(d.disk.get(path)).not.toContain('failed.ts')
})

sdkTest('Motorun mesaj yedeği araç girdilerini maskeler ve araç sonucunu dışarıda bırakır', async ($, on) => {
  const d = engine(on, $)
  d.transcriptMissing = true
  await start($)
  await $.session.compact({ trigger: 'auto', messages: [
    { role: 'user', text: 'request', toolUses: [] },
    { role: 'assistant', text: 'reply', toolUses: [
      { tool: 'Bash', tool_use_id: '1', input: { command: 'run --token hidden' }, text: 'hidden output' },
      { tool: 'Write', tool_use_id: '2', input: { file_path: 'lib.ts', content: 'hidden content' } },
    ] },
  ] })
  const path = [...d.disk.keys()].find(p => p.endsWith('-fallback.md'))!
  expect(d.disk.get(path)).toContain('/work/lib.ts')
  expect(d.disk.get(path)).toContain('run --token [redacted]')
  expect(d.disk.get(path)).not.toContain('hidden')
  expect((await send($, 'next')).context?.[0]).toContain(path)
})

for (const blocked of ['info', 'stat', 'read', 'cwd', 'ikinci kimlik']) {
  test('Takılan çağrı olay mesajı yedeğini durdurmaz / ' + blocked, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    const stuck = () => new Promise<never>(() => {})
    const { session, fs } = d.host
    const { stat, read } = fs
    if (blocked === 'info') session.info = stuck
    if (blocked === 'stat') fs.stat = path => path === '/work/main.jsonl' ? stuck() : stat(path)
    if (blocked === 'read') fs.read = (async (path: string) => path === '/work/main.jsonl' ? stuck() : read(path)) as typeof read
    if (blocked === 'cwd') session.cwd = stuck
    if (blocked === 'ikinci kimlik') session.id = async () => { session.id = stuck; return id }
    let done = false
    void d.deliver().then(() => { done = true })
    await clock.settle()
    await d.advance(5000)
    await clock.settle()
    expect(d.compacts).toHaveLength(1)
    expect(done).toBe(true)
    const saved = [...d.disk.keys()].find(path => path.endsWith('-fallback.md'))
    expect(d.disk.get(saved!)).toContain('Devam')
    expect(d.records().map(r => [r.result, r.backup])).toEqual([['snapshot:fallback', 'messages'], ['compacted', 'messages']])
  })
}

for (const winner of ['transkript', 'mesaj']) {
  test('İlk doğrulanan yedek kullanılır ve geç yazım günlüğü değiştirmez / ' + winner, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    const read = d.host.fs.read
    let transcript!: () => void
    let fallback!: () => void
    const first = new Promise<void>(resolve => { transcript = resolve })
    const second = new Promise<void>(resolve => { fallback = resolve })
    let started = false
    d.host.fs.read = (async (path: string) => {
      if (path.endsWith('-fallback.md')) { started = true; await second }
      else if (path.includes('/snapshots/')) await first
      return read(path)
    }) as typeof read
    const compact = d.deliver()
    await clock.settle()
    await d.advance(5000)
    await clock.settle()
    expect(started).toBe(true)
    if (winner === 'transkript') transcript()
    else fallback()
    await clock.settle()
    const expected = winner === 'transkript' ? ['compacted'] : ['snapshot:fallback', 'compacted']
    expect(d.records().map(r => r.result)).toEqual(expected)
    transcript()
    fallback()
    await compact
    await clock.settle()
    expect(d.records().map(r => r.result)).toEqual(expected)
    expect(d.records().at(-1).backup).toBe(winner === 'transkript' ? 'transcript' : 'messages')
    const reply = await d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as { context?: string[] }
    const path = [...d.disk.keys()].find(p => p.includes('/snapshots/') && p.endsWith('-fallback.md') === (winner === 'mesaj'))
    expect(reply.context?.[0]).toContain(path!)
  })
}

test('İlk yazımı reddedilen hatırlatma düşen istemden sonra yine teslim edilir', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const save = d.host.state.set
  let refused = 0
  d.host.state.set = (async (...args: Parameters<typeof save>) => {
    if (!refused && JSON.stringify(args[1]).includes('/snapshots/')) { refused++; throw Error('refused') }
    return save(...args)
  }) as typeof save
  await d.deliver()
  await clock.settle()
  expect(refused).toBe(1)
  const prompt = (drop = false) => d.dispatch('prompt.submit', { origin, text: 'devam' }, e =>
    drop ? { drop: 'blocked' } : e) as Promise<{ context?: string[] }>
  await prompt(true)
  await clock.settle()
  expect((await prompt()).context?.[0]).toContain('/snapshots/')
  await clock.settle()
  expect((await prompt()).context).toBeUndefined()
})

for (const late of [false, true]) {
  test('Bellekteki hatırlatma yazımı beklemez, reddedilirse geri gelir / geç yazım ' + late, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    const save = d.host.state.set
    let release!: () => void
    const gate = late ? new Promise<void>(resolve => { release = resolve }) : new Promise<never>(() => {})
    let started = false
    d.host.state.set = (async (...args: Parameters<typeof save>) => {
      if (JSON.stringify(args[1]).includes('/snapshots/')) { started = true; await gate }
      return save(...args)
    }) as typeof save
    await d.deliver()
    await clock.settle()
    expect(started).toBe(true)
    const seen: string[] = []
    const prompt = (drop = false) => d.dispatch('prompt.submit', { origin, text: 'devam' }, e => {
      seen.push((e as { context?: string[] }).context?.[0] ?? '')
      return drop ? { drop: 'blocked' } : e
    })
    void prompt(true)
    await clock.settle()
    expect(seen[0]).toContain('/snapshots/')
    void prompt()
    await clock.settle()
    expect(seen[1]).toBe(seen[0])
    if (late) release()
    await clock.settle()
    expect(JSON.stringify([...d.state])).not.toContain('/snapshots/')
    void prompt()
    await clock.settle()
    await d.advance(1000)
    await clock.settle()
    expect(seen[2]).toBe('')
  })

  test('Disk okuması bir saniyeyi aşarsa hatırlatma sonraki isteme kalır / geç okuma ' + late, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    await d.deliver()
    await clock.settle()
    const get = d.host.state.get
    let release!: () => void
    const gate = late ? new Promise<void>(resolve => { release = resolve }) : new Promise<never>(() => {})
    d.host.state.get = (async (...args: Parameters<typeof get>) => {
      if (args[0].key === 'session') await gate
      return get(...args)
    }) as typeof get
    const prompt = () => d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as Promise<{ context?: string[] }>
    let done = false
    void prompt().then(() => { done = true })
    await clock.settle()
    await d.advance(1000)
    await clock.settle()
    expect(done).toBe(true)
    d.host.state.get = get
    if (late) release()
    await clock.settle()
    expect((await prompt()).context?.[0]).toContain('/snapshots/')
    expect((await prompt()).context).toBeUndefined()
  })
}

test('Takılı temizlik doğrulanmış yedeği bekletmez ve ikinci tarama başlamaz', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  let scans = 0
  d.host.fs.list = () => { scans++; return new Promise<never>(() => {}) }
  for (let i = 1; i <= 2; i++) {
    await d.advance(1)
    void d.deliver()
    await clock.settle()
    expect(d.compacts).toHaveLength(i)
    expect(scans).toBe(1)
    expect(d.records().at(-1).backup).toBe('transcript')
  }
})

test('Özet sırasında oturum değişince günlük kaynak kimliğini korur', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.dispatch('session.compact', { trigger: 'auto', messages }, () => {
    d.id = 'other'
    return { messages, tokensBefore: 300000, tokensAfter: 30000 }
  })
  await clock.settle()
  expect(d.records().map(r => [r.result, r.session])).toEqual([['compacted', id]])
  expect(d.toasts).toEqual([])
  expect(JSON.stringify([...d.state])).not.toContain('/snapshots/')
})

test('Günlük tarama yalnız bir günden eski, sürümü değişmemiş kira dosyalarını kaldırır', async ($, on) => {
  const d = engine(on, $)
  const day = 24 * 60 * MINUTE
  const dir = root + 'leases/'
  await d.clock.advance(2 * day)
  for (const name of ['old.json', 'changed.json', 'link.json', 'bad.name.json', 'other.txt', 'dir.json/child']) {
    d.disk.set(dir + name, JSON.stringify({ expiresAt: day - 1 }))
  }
  d.disk.set(dir + 'broken.json', '{')
  d.disk.set(dir + 'fresh.json', '{')
  d.times.set(dir + 'fresh.json', day)
  d.disk.set(dir + 'boundary.json', JSON.stringify({ expiresAt: day }))
  d.disk.set(dir + 'active.json', JSON.stringify({ expiresAt: 3 * day }))
  d.links.add(dir + 'link.json')
  d.beforeRemove = (path, version) => {
    if (path === dir + 'changed.json') {
      expect(version).toBeDefined()
      d.version++
    }
  }
  await start($)
  await $.session.compact({ trigger: 'auto', messages })
  await d.clock.settle()
  expect([...d.disk.keys()].filter(path => path.startsWith(dir)).map(path => path.slice(dir.length))).toEqual([
    'changed.json', 'link.json', 'bad.name.json', 'other.txt', 'dir.json/child', 'fresh.json', 'boundary.json', 'active.json',
  ])
})

for (const [custom, base] of [
  ['/srv/claude-is', '/srv/claude-is'], ['/srv/claude-is/', '/srv/claude-is'], ['C:\\Claude', 'C:\\Claude'],
  ['', '/home/test/.claude'], ['~/.claude-is', '/home/test/.claude'], ['claude-is', '/home/test/.claude'],
] as const) {
  test('Dosyalar Claude Code ayar klasörünü izler / ' + (custom || 'boş'), { options: { handoffCards: false } }, async ($, on) => {
    const d = engine(on, $, { HOME: '/home/test', CLAUDE_CONFIG_DIR: custom })
    const separator = base.includes('\\') ? '\\' : '/'
    d.language = '{}'
    d.disk.set(base + separator + 'settings.json', '{"language":"tr"}')
    if (base === '/home/test/.claude') d.language = '{"language":"tr"}'
    await start($)
    await $.session.compact({ trigger: 'auto', messages })
    await d.clock.settle()
    const written = [...d.disk.keys()].filter(path => !path.endsWith('settings.json'))
    expect(written.some(path => path.includes('snapshots'))).toBe(true)
    expect(written.some(path => path.endsWith('log.jsonl'))).toBe(true)
    expect(written.filter(path => !path.includes([base, 'stopover', ''].join(separator)))).toEqual([])
    // This host resolves C: paths against its own directory, so it cannot find the Windows settings file.
    if (separator === '/') expect((await command($, 'stopover')).text).toContain('Bağlam')
  })
}

test('Transcript takılınca yedek özel ayar klasörüne yazılır', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  d.host.env.get = async name => name === 'HOME' ? '/home/test' : name === 'CLAUDE_CONFIG_DIR' ? '/srv/claude-is' : undefined
  await d.dispatch('session.start', {})
  d.host.session.info = () => new Promise<never>(() => {})
  void d.deliver()
  await clock.settle()
  await d.advance(5000)
  await clock.settle()
  const saved = [...d.disk.keys()].filter(path => path.endsWith('.md'))
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatch(/^\/srv\/claude-is\/stopover\/snapshots\/.+-fallback\.md$/)
})

test('Ev dizini hiç gelmezse olay mesajı için konum uydurulmaz', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  d.host.env.get = () => new Promise<never>(() => {})
  d.host.session.info = () => new Promise<never>(() => {})
  let returned = false
  void d.deliver().then(() => { returned = true })
  await clock.settle()
  await d.advance(5000)
  await clock.settle()
  expect(d.compacts).toHaveLength(1)
  await d.advance(5000)
  await clock.settle()
  expect(returned).toBe(true)
  expect([...d.disk.keys()]).toEqual([])
})

test('İkinci yazımın onayı gecikirse önceki hatırlatma da tek kez teslim edilir', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.deliver()
  await clock.settle()
  await d.advance(1)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const set = d.host.state.set
  d.host.state.set = (async (...args: Parameters<typeof set>) => {
    const value = await set(...args)
    if (args[0].key === 'session') await gate
    return value
  }) as typeof set
  await d.deliver()
  await clock.settle()
  const prompt = () => d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as Promise<{ context?: string[] }>
  const reply = await prompt()
  expect(reply.context?.[0]?.split('Snapshot: ')).toHaveLength(3)
  release()
  await clock.settle()
  expect((await prompt()).context).toBeUndefined()
})

test('Notun eski hali doğrulanınca takılı tarama kart uyarısını geciktirmez', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  d.disk.set(note, peer)
  await d.dispatch('command.run', { command: 'stopover-note', args: '', origin })
  await d.dispatch('turn.start', { text: d.prompts[0], turnId: 't1' })
  let scanning = false
  d.host.fs.list = () => { scanning = true; return new Promise<never>(() => {}) }
  let done = false
  void d.dispatch('tool.call', { tool: 'Bash', command: 'note-edit ' + note + ' 44f2bcda' }, () => {
    d.disk.set(note, peer.replace('B1', 'değişiklik'))
    return {}
  }).then(() => { done = true })
  await clock.settle()
  expect(scanning).toBe(true)
  expect(done).toBe(true)
  const path = [...d.disk.keys()].find(p => p.includes('/note-before-'))
  expect(d.disk.get(path!)).toBe(peer)
  expect(JSON.stringify([...d.state])).toContain(path!)
})

test('Günlük tarama etkin yerel kirayı bozuk görünse bile korur', async ($, on) => {
  const d = engine(on, $)
  await d.clock.advance(2 * 24 * 60 * MINUTE)
  await start($)
  d.beforeWrite = path => {
    if (path.endsWith('-manual.md')) {
      d.disk.set(leasePath, '{')
      d.times.set(leasePath, 0)
    }
  }
  d.disk.set(root + 'leases/old.json', '{')
  await command($, 'stopover-compact')
  await d.clock.settle()
  expect(d.disk.has(root + 'leases/old.json')).toBe(false)
  expect(d.disk.has(leasePath)).toBe(true)
})

for (const blocked of ['dizin', 'silme reddi', 'silme bekliyor']) {
  test('Teslim edilen hatırlatma diskte kalsa da tekrarlanmaz / ' + blocked, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    const stuck = new Promise<never>(() => {})
    if (blocked === 'dizin') Object.assign(d.host, { store: { set: () => stuck } })
    await d.deliver()
    await clock.settle()
    const set = d.host.state.set
    d.host.state.set = (async (...args: Parameters<typeof set>) => {
      if (blocked !== 'dizin' && args[0].key === 'session' && JSON.stringify(args[1]).includes('"reminder":null')) {
        if (blocked === 'silme reddi') throw Error('disk')
        return stuck
      }
      return set(...args)
    }) as typeof set
    const seen: string[] = []
    for (const action of ['ilk', 'boş', 'ikinci', 'üçüncü', 'bağlamı sil', 'yeniden', 'son']) {
      if (['ikinci', 'üçüncü', 'bağlamı sil'].includes(action)) {
        await d.advance(1)
        await d.deliver()
        await clock.settle()
      }
      void d.dispatch('prompt.submit', { origin, text: action }, e => {
        seen.push((e as { context?: string[] }).context?.[0] ?? '')
        return action === 'bağlamı sil' ? {} : e
      })
      await clock.settle()
      await d.advance(1000)
      await clock.settle()
    }
    expect(seen.map(text => text.split('Snapshot: ').length - 1)).toEqual([1, 0, 1, 1, 1, 1, 0])
    expect(seen[5]).toBe(seen[4])
    expect(seen[2]).not.toBe(seen[0])
  })
}

for (const blocked of ['kira', 'günlük']) {
  test('İstemde iptal diski en çok bir saniye bekler / ' + blocked, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    await d.dispatch('command.run', { command: 'stopover-note', args: '', origin })
    expect(d.disk.has(leasePath)).toBe(true)
    const stuck = () => new Promise<never>(() => {})
    if (blocked === 'kira') d.host.fs.remove = stuck
    else d.host.fs.write = stuck
    let done = false
    void d.dispatch('prompt.submit', { origin, text: 'devam' }, e => e).then(() => { done = true })
    await clock.settle()
    await d.advance(1000)
    await clock.settle()
    expect(done).toBe(true)
  })
}

test('Tur sonu takılı hatırlatma yazımını en çok bir saniye bekler', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  Object.assign(d.host, { store: { set: () => new Promise(() => {}) } })
  await d.deliver()
  await clock.settle()
  let done = false
  void d.dispatch('turn.complete', { reason: 'answer', turnId: 't1' }).then(() => { done = true })
  await clock.settle()
  await d.advance(1000)
  await clock.settle()
  expect(done).toBe(true)
})

test('Mesajla başlayan tur aynı oturumun şeridini kapatır', async ($, on) => {
  const d = engine(on, $)
  await start($)
  d.measure(270000)
  const ui = await $.ui.mount(site)
  expect(await shown(ui)).toContain('270K')
  await send($, 'devam')
  await $.turn.start({ text: 'devam', turnId: 't1' })
  await d.clock.settle()
  await ui.redraw()
  expect(await shown(ui)).toBe('')
  await ui.unmount()
})

test('Oturum değişince düşen istemin hatırlatması yalnız belleğe döner', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  await d.deliver()
  await clock.settle()
  await d.dispatch('prompt.submit', { origin, text: 'ilk' }, async () => {
    d.id = 'other'
    await d.dispatch('session.start', {})
    return { drop: 'blocked' }
  })
  await clock.settle()
  expect(JSON.stringify([...d.state])).not.toContain('/snapshots/')
  const prompt = () => d.dispatch('prompt.submit', { origin, text: 'next' }, e => e) as Promise<{ context?: string[] }>
  expect((await prompt()).context).toBeUndefined()
  d.id = id
  await d.dispatch('session.start', {})
  expect((await prompt()).context?.[0]).toContain('/snapshots/')
  expect((await prompt()).context).toBeUndefined()
})

for (const blocked of ['uyku reddi', 'uyku reddi ve geç kimlik', 'geç HOME', 'geç saat', 'takılı saat']) {
  test('Olay mesajlarının yedeği ilk beklemeden bağımsızdır / ' + blocked, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    await d.dispatch('session.start', {})
    d.host.session.info = () => new Promise(() => {})
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const refused = blocked.startsWith('uyku reddi')
    if (blocked.endsWith('kimlik')) d.host.session.id = async () => { await gate; return id }
    if (refused) d.host.clock.sleep = async () => { throw Error('refused') }
    if (blocked === 'geç HOME') d.host.env.get = async name => { await gate; return name === 'HOME' ? '/home/test' : undefined }
    if (blocked.endsWith('saat')) d.host.clock.now = async () => { await gate; return 5001 }
    let done = false
    void d.deliver().then(() => { done = true })
    await clock.settle()
    if (!refused) await d.advance(5000)
    await clock.settle()
    expect(d.compacts).toHaveLength(1)
    if (blocked !== 'takılı saat') release()
    await clock.settle()
    const saved = [...d.disk.keys()].find(path => path.endsWith('-fallback.md'))
    expect(d.disk.get(saved!)).toContain('Devam')
    expect(done).toBe(true)
    if (!refused) {
      const reply = await d.dispatch('prompt.submit', { origin, text: 'devam' }, e => e) as { context?: string[] }
      expect(reply.context?.[0]).toContain(saved!)
    }
  })
}

test('Transkript okunamaz ve mesaj yazılamazsa bilinen yol hatırlatmada kalır', async (_, on) => {
  const clock = mock.clock(on)
  const d = desktopHost()
  await d.dispatch('session.start', {})
  const read = d.host.fs.read
  d.host.fs.read = (async (path: string) => path === '/work/main.jsonl' ? new Promise<never>(() => {}) : read(path)) as typeof read
  d.host.fs.write = async () => { throw Error('disk') }
  const result = d.deliver()
  await clock.settle()
  await d.advance(5000)
  await clock.settle()
  await d.advance(5000)
  await result
  await clock.settle()
  const reply = await d.dispatch('prompt.submit', { origin, text: 'devam' }, e => e) as { context?: string[] }
  expect(reply.context?.[0]).toContain('Full transcript: /work/main.jsonl')
  expect(reply.context?.[0]).not.toContain('Snapshot:')
})

for (const restored of [false, true]) {
  test('Temizlik teslimi bekleyen dosyayı korur / geri yazıldı ' + restored, async (_, on) => {
    const clock = mock.clock(on)
    const d = desktopHost()
    const dir = root + 'snapshots/' + id
    Object.assign(d.host, { store: { keys: async () => [], set: async () => {}, delete: async () => {} } })
    await d.dispatch('session.start', {})
    await d.deliver()
    await clock.settle()
    const path = [...d.disk.keys()].find(p => p.startsWith(dir))!
    await d.advance(15 * 24 * 60 * MINUTE)
    let drop!: () => void
    const gate = new Promise<void>(resolve => { drop = resolve })
    const prompt = d.dispatch('prompt.submit', { origin, text: 'devam' }, async () => {
      await gate
      return { drop: 'blocked' }
    })
    await clock.settle()
    let release!: () => void
    let checking = false
    const wait = new Promise<void>(resolve => { release = resolve })
    const stat = d.host.fs.stat
    d.host.fs.list = async folder => folder === dir ? [{ name: path.slice(dir.length + 1), kind: 'file', mtimeMs: 0, isLink: false, size: 1 }] : []
    d.host.fs.stat = async file => {
      if (file === path) { checking = true; await wait }
      return { ...await stat(file), mtimeMs: 0 }
    }
    await d.deliver()
    await clock.settle()
    expect(checking).toBe(true)
    if (restored) { drop(); await prompt; await clock.settle() }
    release()
    await clock.settle()
    expect(d.disk.has(path)).toBe(true)
    drop()
    await prompt
  })
}
