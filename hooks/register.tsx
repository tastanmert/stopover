// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCompacted, SessionCompactResult } from 'claude-code'
import type { StopoverLive, StopoverSession } from '../types'
import { CARD_READY, HANDOFF_READY, cardHeading, cardPrompt, verifyCard, checked, desktopFallback,
  detectLanguage, gateAt, initial, instructions, maxThreshold, meter, MINUTE, mismatch, ownedCardKey, planAt, settings,
  recheckCard, shellOverrideAt, snapshotMarkdown, threshold, tokens, warm } from './logic'
import { messages } from './i18n'
import type { Language } from './i18n'
import { createStopover } from './runtime'
import type { Attempt, Capture, Card, CompactRequest, Job, Stopover, Waiting } from './runtime'

function debug($: EngineInterface, operation: string, error: unknown) {
  $.ui.log('Stopover / ' + operation + ': ' + String(error), { to: 'debug' })
}

const sessionRef = { plugin: 'stopover', key: 'session' } as const
const sessions = atom(sessionRef, initial, { shape: 'stopover-v1' })
// Host session lifetime only. A transcript must never revive a dead shell.
const emptyLive: StopoverLive = { shells: [], counted: [], panel: false, notice: null }
const liveSessions = atom({ plugin: 'stopover', key: 'live' } as const, emptyLive)
const tick = atom({ plugin: 'stopover', key: 'tick' } as const, 0)

async function getState($: EngineInterface, id: string) {
  return checked(await read($, memberOf(sessions, { requestId: id })))
}

function change($: EngineInterface, id: string, fn: (old: StopoverSession) => StopoverSession) {
  return update($, memberOf(sessions, { requestId: id }), old => fn(checked(old)), { lasts: 'transcript' })
}

function getLive($: EngineInterface, id: string) {
  return read($, memberOf(liveSessions, { requestId: id }))
}

function changeLive($: EngineInterface, id: string, fn: (old: StopoverLive) => StopoverLive) {
  return update($, memberOf(liveSessions, { requestId: id }), fn)
}

async function shellCount($: EngineInterface, id: string) {
  return (await getLive($, id)).shells.length
}

async function home($: EngineInterface, relative: string) {
  const path = await $.env.get('HOME') || await $.env.get('USERPROFILE')
  if (!path?.trim()) throw Error('HOME')
  const separator = path.includes('\\') ? '\\' : '/'
  const root = path.replace(/[\\/]$/, '')
  return relative ? root + separator + relative.replace(/[\\/]/g, separator) : root || separator
}

async function shown($: EngineInterface, path: string) {
  const root = await home($, '').catch(() => '')
  return root.length > 1 && (path === root || path.startsWith(root) && /[\\/]/.test(path.charAt(root.length))) ? '~' + path.slice(root.length) : path
}

function storage($: EngineInterface, file: string) {
  return home($, '.claude/stopover/' + file)
}

async function handoffFile($: EngineInterface, app: Stopover) {
  const path = app.config.handoffFile
  if (path) return path.startsWith('~') ? home($, path.slice(2)) : path
  const cwd = await $.session.cwd()
  const name = cwd.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/[^A-Za-z0-9._-]/g, '-') || 'root'
  let hash = 2166136261
  for (let i = 0; i < cwd.length; i++) hash = Math.imul(hash ^ cwd.charCodeAt(i), 16777619)
  return storage($, 'notes/' + name + '-' + (hash >>> 0).toString(16).padStart(8, '0') + '.md')
}

async function snapshot($: EngineInterface, id: string): Promise<Capture> {
  const transcript = (await $.session.info()).transcriptPath
  if (!transcript || !/^[\w-]+$/.test(id) || await $.session.id() !== id) throw Error('Transcript')
  const { size } = await $.fs.stat(transcript)
  const length = Math.min(size, 4 * 1024 * 1024 - 64)
  const text = snapshotMarkdown(await $.fs.read(transcript, { offset: size - length, length }))
  const stamp = new Date(await $.clock.now()).toISOString().slice(0, 23).replace(/[-:]/g, '').replace('T', '-')
  const path = await storage($, 'snapshots/' + id + '/' + stamp + '.md')
  return { path, transcript, text }
}

async function saveSnapshot($: EngineInterface, { path, text }: Capture) {
  const result = await $.fs.write(path, text, { ifVersion: 0 })
  if (!result.isSet || await $.fs.read(path) !== text) throw Error('Snapshot verification')
}

async function audit($: EngineInterface, app: Stopover, a: Attempt, result: string, r?: SessionCompacted) {
  try {
    const path = await storage($, 'log.jsonl')
    const line = JSON.stringify({
      at: new Date(await $.clock.now()).toISOString(), session: a.id, kind: a.kind, result,
      tokensBefore: r?.tokensBefore ?? a.tokensBefore ?? null, tokensAfter: r?.tokensAfter ?? null,
    })
    for (let i = 0; i < 5; i++) {
      const exists = await $.fs.exists(path)
      const version = exists ? (await $.fs.stat(path)).version : 0
      if (version === undefined) throw Error('Missing log version')
      const previous = exists ? (await $.fs.read(path)).split('\n').filter(Boolean).slice(-1999) : []
      const written = await $.fs.write(path, [...previous, line].join('\n') + '\n', { ifVersion: version })
      if (written.isSet) {
        app.recent = undefined
        return
      }
    }
    throw Error('Log version conflict')
  } catch (error) { debug($, 'Günlük', error) }
}

async function history($: EngineInterface, language: Language, brief = false) {
  const t = messages[language]
  try {
    const path = await storage($, 'log.jsonl')
    if (!await $.fs.exists(path)) return []
    const lines = (await $.fs.read(path)).split('\n')
    const rows: string[] = []
    const limit = brief ? 3 : 5
    for (let i = lines.length - 1; i >= 0 && rows.length < limit; i--) {
      const line = lines[i]
      if (!line?.trim()) continue
      const row = JSON.parse(line)
      const result = String(row.result).replace(/[\r\n]/g, ' ').slice(0, 100)
      const label = t.event(row.kind, result)
      if (brief && !label) continue
      const date = new Date(row.at)
      const time = date.toTimeString().slice(0, 5)
      const day = brief ? '' : [date.getDate(), date.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('.') + ' '
      const counts = typeof row.tokensBefore === 'number' && typeof row.tokensAfter === 'number'
        ? ' ' + tokens(row.tokensBefore) + ' → ' + tokens(row.tokensAfter) : ''
      rows.push(day + time + ' ' + (label ?? result) + counts)
    }
    return brief ? rows : rows.reverse()
  } catch (error) { debug($, 'Günlük', error); return [] }
}

function recentHistory($: EngineInterface, app: Stopover, now: number) {
  if (!app.recent || now >= app.recent.expiresAt) {
    app.recent = { expiresAt: now + 30_000, rows: history($, app.language, true).then(rows => rows.join(' · ')) }
  }
  return app.recent.rows
}

async function readLimits($: EngineInterface) {
  try {
    const { breakdown } = (await $.session.usage({ breakdown: 'summary' })).context
    if (breakdown && breakdown.rawMaxTokens > 0) {
      return { window: breakdown.rawMaxTokens,
        engineAt: breakdown.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined }
    }
  } catch (error) { debug($, 'context.breakdown', error) }
}

async function refreshEngine($: EngineInterface, app: Stopover, id: string, now?: number) {
  const at = now ?? await $.clock.now()
  // Share the in-flight estimate, including a failed lookup, until the next refresh.
  const limits = readLimits($)
  // The engine may report the model default until the account settings load, so keep a reading for one minute.
  app.engine = { id, expiresAt: at + MINUTE, limits }
  void limits.then(value => { if (!value && app.engine?.limits === limits) app.engine.expiresAt = at + 30_000 })
  return limits
}

async function measure($: EngineInterface, app: Stopover, id: string) {
  const u = await $.session.usage()
  const now = await $.clock.now()
  const cached = app.engine
  const engine = cached?.id === id && now < cached.expiresAt
    ? await cached.limits : await refreshEngine($, app, id, now)
  const nearCompact = u.context.tokens !== undefined && u.context.tokens >= shellOverrideAt(engine)
  return { u, now, engine, nearCompact }
}

async function activeAgents($: EngineInterface) {
  try {
    return (await $.agent.list()).filter(agent =>
      agent.kind === 'local_agent' && (agent.taskStatus === 'running' || agent.taskStatus === 'pending')).length
  } catch (error) {
    debug($, 'agent.list', error)
    return 0
  }
}

function busy(app: Stopover) {
  return !!(app.preparing || app.card || app.pendingCompact || app.queued)
}

async function disarm($: EngineInterface) {
  try { await $.stopoverRelay.disarm() }
  catch (error) { debug($, 'relay.disarm', error) }
}

async function relayStatus($: EngineInterface) {
  try { return await $.stopoverRelay.status() }
  catch (error) { debug($, 'relay.status', error) }
}

async function cancel($: EngineInterface, app: Stopover) {
  app.handoff = undefined
  if (resetWork(app)) await disarm($)
}

// A successful /clear can change the session before classic.SessionStart arrives.
function resetWork(app: Stopover) {
  const armed = app.card?.relay || app.pendingCompact?.card.relay
  app.generation++
  app.job?.timer.cancel()
  app.job = undefined
  app.queued?.timer.cancel()
  app.queued = undefined
  app.pendingCompact = undefined
  app.preparing = undefined
  if (app.card?.turnId) app.interrupted = app.card.turnId
  app.card = undefined
  return armed
}

async function refresh($: EngineInterface) {
  await update($, tick, n => n + 1)
}

async function stop($: EngineInterface, app: Stopover, job: Job, result: string, message: string) {
  if (job.generation !== app.generation) return message
  const a = app.card?.attempt ?? app.queued?.card.attempt ?? job
  await cancel($, app)
  $.ui.toast(message)
  await audit($, app, a, result)
  if (job.kind === 'note' && await $.session.id() === job.id) await plan($, app, { preserveGate: true })
  await refresh($)
  return message
}

async function wake($: EngineInterface, app: Stopover) {
  const job = app.job
  if (job && job.at <= await $.clock.now()) await fire($, app, job)
}

function visibility($: EngineInterface, app: Stopover, surface: string, showWarm: boolean) {
  if (showWarm) app.visible.add(surface)
  else app.visible.delete(surface)
  if (!app.visible.size) {
    app.ticker?.cancel()
    app.ticker = undefined
  } else if (!app.ticker) {
    app.ticker = $.clock.after(30_000, () => refreshBand($, app))
  }
}

async function refreshBand($: EngineInterface, app: Stopover) {
  app.ticker = undefined
  if (!app.visible.size) return
  app.ticker = $.clock.after(30_000, () => refreshBand($, app))
  try {
    await update($, tick, n => n + 1)
  } catch (error) { debug($, 'Şerit saati', error) }
}

function arm($: EngineInterface, app: Stopover, job: Job, at: number, now: number, plannedAt = at, busySince?: number, waiting?: Waiting) {
  if (job.generation !== app.generation) return
  const scheduled = { ...job, at, plannedAt, busySince, waiting, timer: $.clock.after(Math.max(0, at - now), () => fire($, app, scheduled)) }
  app.job = scheduled
}

async function plan($: EngineInterface, app: Stopover, { immediate = false, preserveGate = false } = {}) {
  if (busy(app)) return
  resetWork(app)
  const generation = app.generation
  const id = await $.session.id()
  const s = await getState($, id)
  if (s.paused || (s.mode ?? app.config.mode) !== 'auto' || s.automatic >= 2 || s.afterCompact || s.idleSince === null) return
  const { u, now, engine } = await measure($, app, id)
  if (!preserveGate && s.gateDisabled && u.context.tokens !== undefined && u.context.tokens < threshold(u, app.config, engine)) {
    await change($, id, state => ({ ...state, gateDisabled: false }))
    return
  }
  const at = planAt(u, now, app.config, s.idleSince, immediate, engine)
  if (at !== null) arm($, app, { id, generation, kind: 'auto', immediate }, at, now)
}

async function fire($: EngineInterface, app: Stopover, job: NonNullable<Stopover['job']>) {
  if (app.job !== job) return
  app.job = undefined
  job.timer.cancel()
  try {
    if (await $.session.id() !== job.id || job.generation !== app.generation) return
    const { u, now, engine, nearCompact } = await measure($, app, job.id)
    const elapsed = now - job.plannedAt
    const agents = nearCompact ? 0 : await activeAgents($)
    const status = (await $.session.info()).state?.status
    const shells = nearCompact ? 0 : await shellCount($, job.id)
    const working = app.tools > 0 || (status !== undefined && status !== 'idle')
    const occupied = working || shells || agents
    if (job.generation !== app.generation) return
    const timedOut = job.busySince !== undefined && now - job.busySince >= 10 * MINUTE
    if (timedOut || (elapsed > 2 * MINUTE && (!occupied || job.busySince === undefined))) {
      app.late = !timedOut
      app.dismissed = undefined
      await change($, job.id, s => ({ ...s, idleSince: null }))
      await audit($, app, job, timedOut ? 'skipped:busy' : 'skipped:late')
      return
    }
    const s = await getState($, job.id)
    if (s.paused || (s.mode ?? app.config.mode) !== 'auto' || s.automatic >= 2 || s.idleSince === null || s.afterCompact) return
    if (u.context.tokens !== undefined && u.context.tokens < threshold(u, app.config, engine)) {
      if (s.gateDisabled) await change($, job.id, state => ({ ...state, gateDisabled: false }))
      return
    }
    if (occupied) {
      const since = job.busySince ?? now
      return arm($, app, job, Math.min(now + 10000, since + 10 * MINUTE), now, job.plannedAt, since, { agents, shells, working })
    }
    const at = planAt(u, now, app.config, s.idleSince, job.immediate, engine)
    if (at === null) return
    if (at > now) return arm($, app, job, at, now, job.plannedAt)
    if (job.generation === app.generation && !busy(app)) await launch($, app, job)
  } catch (error) { debug($, 'timer', error) }
  finally { await refresh($) }
}

async function blocked($: EngineInterface, app: Stopover, job: Job, command = false, desktop = false) {
  const t = messages[app.language]
  const auto = job.kind === 'auto' ? await measure($, app, job.id) : undefined
  if (job.kind !== 'note' && !auto?.nearCompact && await shellCount($, job.id)) return t.background
  if (app.tools) return t.busy
  if (!command) {
    const status = (await $.session.info()).state?.status
    if (status !== 'idle' && !(status === undefined && (desktop || job.kind === 'auto'))) return t.busy
  }
  if ((await $.prompt.read()).text !== '') return t.draft
  if (auto && !warm(auto.u, auto.now)) return t.coldStop
  if (await $.session.id() !== job.id || app.generation !== job.generation) return t.cancelled
}

async function manual($: EngineInterface, app: Stopover, kind: Exclude<Job['kind'], 'auto'>, focus?: string, button = false) {
  const t = messages[app.language]
  if (busy(app)) return t.busy
  await cancel($, app)
  const generation = app.generation
  const id = await $.session.id()
  const action = kind === 'manual' ? 'compact' : kind
  const consent = button ? t[action] : '/stopover-' + action
  return launch($, app, { generation, id, kind, focus }, consent)
}

async function launch($: EngineInterface, app: Stopover, job: Job, consent?: string) {
  const t = messages[app.language]
  if (job.generation !== app.generation || busy(app)) return t.cancelled
  app.preparing = job
  const { id, kind, focus } = job
  try {
    const requestedAt = await $.clock.now()
    const reason = await blocked($, app, job, consent?.startsWith('/'))
    if (reason) return stop($, app, job, 'skipped:blocked', reason)
    const { u, engine } = await measure($, app, id)
    const attempt: Attempt = { id, kind, tokensBefore: u.context.tokens }
    if (kind === 'manual' || kind === 'auto') {
      try {
        attempt.capture = await snapshot($, id)
        await saveSnapshot($, attempt.capture)
      } catch (error) {
        debug($, 'snapshot', error)
        return stop($, app, job, 'failed:snapshot', t.snapshotFailed)
      }
    }
    const path = await handoffFile($, app)
    const instruction = cardPrompt(path, id, u.context.tokens, threshold(u, app.config, engine), kind, focus)
    const text = kind === 'note' ? t.writing : kind === 'handoff' ? t.closing : t.card
    const card: Card = { ...job, requestedAt, attempt, path, before: '', windows: [], instruction, text,
      inline: false, relay: false, injected: false }
    if (app.preparing !== job) return t.cancelled
    app.preparing = undefined
    app.card = card
    app.late = false
    // A note suspends the timer but keeps the original idle time for replanning.
    if (kind !== 'note') await change($, id, s => ({ ...s, idleSince: null, automatic: s.automatic + (kind === 'auto' ? 1 : 0) }))
    return await submitCard($, app, card, consent)
  } catch (error) {
    debug($, 'launch', error)
    return stop($, app, job, 'failed:preparation', t.failed)
  }
}

async function submitCard($: EngineInterface, app: Stopover, card: Card, consent?: string) {
  const t = messages[app.language]
  try {
    if (!card.inline) {
      const { path } = card
      let exists = await $.fs.exists(path)
      if (!exists) {
        const placeholder = path.replace(/[^\\/]+$/, '.$&.icloud')
        if (await $.fs.exists(placeholder)) return stop($, app, card, 'failed:card-read', t.cardFailed)
        if (!app.config.handoffFile) {
          await $.fs.write(path, '', { ifVersion: 0 })
          exists = true
        }
      }
      card.before = exists ? await $.fs.read(path) : ''
    }
    const reason = await blocked($, app, card, consent?.startsWith('/'))
    if (reason || app.card !== card) return stop($, app, card, 'skipped:blocked', reason ?? t.cancelled)
    if (!card.inline) {
      // The host only allows $.noun.method() calls, so the call itself checks availability.
      card.relay = true
      try {
        await $.stopoverRelay.armPrompt({ text: card.text, context: card.instruction })
      } catch { card.relay = false }
      if (app.card !== card) return t.cancelled
    }
    const result = await $.prompt.submit({ text: card.text, consent })
    if (result.drop === undefined) {
      if (!card.inline) {
        const status = card.relay ? await relayStatus($) : undefined
        card.injected = status?.injected ?? (result.context?.includes(card.instruction) === true)
      }
      return t.queued
    }
  } catch (error) {
    if (consent && String(error).includes('it would wait on the turn this hook is holding')) {
      $.clock.after(0, async () => { await submitCard($, app, card) })
      return t.queued
    }
    debug($, 'submit', error)
  }
  return stop($, app, card, 'failed:card-submit', t.cardFailed)
}

async function afterCard($: EngineInterface, app: Stopover, card: Card, heading?: string) {
  if (app.card !== card) return
  const { id, path, attempt, kind } = card
  const t = messages[app.language]
  try {
    // A command can queue the prompt before its submit hook runs.
    if (!card.injected && !card.inline && card.relay) {
      card.injected = (await relayStatus($))?.injected === true
      if (app.card !== card) return
      if (!card.injected) await disarm($)
    }
    if (!card.injected && !card.inline) {
      card.inline = true
      card.turnId = undefined
      card.text += ' ' + card.instruction.replace(/[\r\n]+/g, ' ')
      await audit($, app, attempt, 'card:inline')
      await submitCard($, app, card)
      return
    }
    if (!await $.fs.exists(path)) return void await stop($, app, card, 'failed:card', t.noteMissing)
    const text = await $.fs.read(path)
    if (!heading) return void await stop($, app, card, 'failed:card', t.cardFailed)
    const state = await getState($, id)
    const key = ownedCardKey(card.before, heading, state.cardKey, id)
    if (!key) return void await stop($, app, card, 'failed:card-owner', t.cardFailed)
    const knownKey = state.cardKey ?? (key === id.slice(0, 8) ? key : undefined)
    const { block, error } = verifyCard(card.before, text, heading, knownKey, card.windows)
    if (error !== undefined) return void await stop($, app, card, error, t.cardFailed)
    if (mismatch(block, attempt.tokensBefore)) await audit($, app, attempt, 'card:numbers-mismatch')
    if (kind === 'note') {
      if (await $.session.id() !== id || app.card !== card || app.generation !== card.generation) {
        return void await stop($, app, card, 'skipped:blocked', t.cancelled)
      }
    } else {
      const reason = await blocked($, app, card)
      if (reason) return void await stop($, app, card, 'skipped:blocked', reason)
    }
    await change($, id, s => ({ ...s, cardKey: key }))
    if (app.card !== card) return
    if (kind === 'note') {
      app.card = undefined
      await audit($, app, attempt, 'saved:note')
      $.ui.toast(t.saved)
      await plan($, app, { preserveGate: true })
      await refresh($)
      return
    }
    if (kind === 'handoff') {
      await clear($, app, card, block, await $.clock.now(), 0)
      return
    }
    const capture = attempt.capture
    if (!capture || !await intact($, capture)) return void await stop($, app, card, 'failed:snapshot', t.snapshotFailed)
    if (app.card !== card) return
    const latest = await $.fs.read(path)
    const failure = recheckCard(latest, block)
    if (failure) return void await stop($, app, card, failure, t.cardFailed)
    if (app.card !== card) return
    app.card = undefined
    await compact($, app, { card, block, capture, instructions: instructions(card.focus, block, capture), direct: false })
  } catch (error) {
    debug($, 'verify', error)
    await stop($, app, card, 'failed:card', t.cardFailed)
  }
}

async function clear($: EngineInterface, app: Stopover, card: Card, block: string, start: number, index: number) {
  const t = messages[app.language]
  try {
    if (app.card !== card) return
    const reason = await blocked($, app, card)
    if (reason) return void await stop($, app, card, 'skipped:clear', reason)
    const latest = await $.fs.read(card.path)
    if (recheckCard(latest, block)) return void await stop($, app, card, 'skipped:clear', t.cardFailed)
    if (await $.session.id() !== card.id || app.card !== card) return
    app.handoff = { attempt: card.attempt, requestedAt: card.requestedAt, reminder: 'Handoff note: ' + card.path + '\n' + block }
    try { await $.command.run({ command: 'clear' }) }
    catch (error) { debug($, '/clear', error) }
    const id = await $.session.id()
    if (id !== card.id) {
      if (app.card === card) resetWork(app)
      return
    }
    const next = [0, 500, 1500, 3000][index + 1]
    if (next === undefined) {
      await stop($, app, card, 'failed:clear', t.clearFailed)
      return
    }
    const delay = Math.max(0, start + next - await $.clock.now())
    $.clock.after(delay, () => clear($, app, card, block, start, index + 1))
  } catch (error) {
    debug($, '/clear', error)
    await stop($, app, card, 'failed:clear', t.clearFailed)
  }
}

async function bindHandoff($: EngineInterface, app: Stopover, source: unknown, id: string) {
  const pending = app.handoff
  if (!pending) return
  app.handoff = undefined
  // The event can also arrive before session.id changes. Stop any /clear retries.
  if (app.card?.attempt === pending.attempt) resetWork(app)
  const age = await $.clock.now() - pending.requestedAt
  if (source !== 'clear' || id === pending.attempt.id || age < 0 || age > 2 * MINUTE) {
    await audit($, app, pending.attempt, 'skipped:handoff-not-cleared')
    return
  }
  await change($, id, s => ({ ...s, reminder: pending.reminder }))
  await audit($, app, pending.attempt, 'cleared')
}

async function intact($: EngineInterface, capture: Capture) {
  return (await $.session.info()).transcriptPath === capture.transcript && await $.fs.read(capture.path) === capture.text
}

async function finish($: EngineInterface, app: Stopover, req: CompactRequest, result: SessionCompactResult) {
  const { card } = req
  if (app.pendingCompact !== req || app.generation !== card.generation) return
  if (result.skip !== undefined) {
    await stop($, app, card, 'skipped:compact', messages[app.language].cancelled)
    return
  }
  await audit($, app, card.attempt, req.direct ? 'compacted:direct' : 'compacted:summarizer', result)
  if (await $.session.id() !== card.id) return
  app.dismissed = undefined
  await change($, card.id, s => ({ ...s, afterCompact: true, gateDisabled: false, idleSince: null }))
  await refreshEngine($, app, card.id)
  $.ui.toast(messages[app.language].done)
}

async function compact($: EngineInterface, app: Stopover, req: CompactRequest) {
  app.pendingCompact = req
  const { card } = req
  try {
    let armed = false
    if (card.relay) {
      try {
        const tokensBefore = (await $.session.usage()).context.tokens ?? card.attempt.tokensBefore
        if (app.pendingCompact !== req) return
        const messagesText = 'This session was compacted by Stopover without a model summary. Continue the same work.\n\n' +
          req.block + '\n\n' + req.capture.text + '\n\nFull transcript: ' + req.capture.transcript +
          '. If a detail is missing, read it from there instead of guessing.'
        await $.stopoverRelay.armCompact({ instructions: req.instructions, messagesText, tokensBefore })
        armed = true
      } catch (error) {
        debug($, 'direct', error)
        await audit($, app, card.attempt, 'fallback:summarizer')
      }
    }
    if (app.pendingCompact !== req) return
    let result: SessionCompactResult
    try { result = await $.session.compact({ instructions: req.instructions }) }
    catch (error) {
      if (armed && app.pendingCompact === req) await disarm($)
      const status = (await $.session.info()).state?.status
      if (!desktopFallback(status, error) || card.generation !== app.generation) throw error
      const mark = 'stopover-' + card.generation + '-' + await $.clock.now()
      const timer = $.clock.after(120000, async () => {
        if (app.queued?.mark === mark) await stop($, app, card, 'failed:timeout', messages[app.language].failed)
      })
      app.queued = { ...req, mark, timer }
      $.clock.after(0, async () => {
        if (app.queued?.mark !== mark) return
        try {
          const reason = await blocked($, app, card, false, status === undefined)
          if (reason) await stop($, app, card, 'skipped:blocked', reason)
          else if (app.queued?.mark === mark) await $.command.run({ command: 'compact', args: mark })
        } catch { await stop($, app, card, 'failed:command', messages[app.language].failed) }
      })
      return
    }
    if (armed && app.pendingCompact === req) {
      req.direct = (await relayStatus($))?.direct === true
      if (!req.direct && app.pendingCompact === req) await disarm($)
    }
    await finish($, app, req, result)
  } catch (error) {
    debug($, 'compact', error)
    await stop($, app, card, 'failed:compact', messages[app.language].failed)
  } finally { if (app.pendingCompact === req) app.pendingCompact = undefined }
}

async function queuedCompact($: EngineInterface, app: Stopover, mark: string, run: (prompt: string) => Promise<SessionCompactResult>) {
  const req = app.queued
  const t = messages[app.language]
  const skip = { skip: t.cancelled }
  if (!req || req.mark !== mark || app.pendingCompact) return skip
  req.timer.cancel()
  app.queued = undefined
  app.pendingCompact = req
  try {
    const { card } = req
    const failure = recheckCard(await $.fs.read(card.path), req.block)
    if (failure || !await intact($, req.capture) || await blocked($, app, card, true)) {
      await stop($, app, card, 'skipped:command', t.cancelled)
      return skip
    }
    const result = await run(req.instructions)
    await finish($, app, req, result)
    return result
  } catch (error) {
    debug($, 'command', error)
    await stop($, app, req.card, 'failed:command', t.failed)
    return skip
  } finally { if (app.pendingCompact === req) app.pendingCompact = undefined }
}

async function official($: EngineInterface, app: Stopover, result: SessionCompacted, capture?: Capture) {
  await cancel($, app)
  app.gated = undefined
  app.dismissed = undefined
  app.late = false
  const id = await $.session.id()
  let reminder = null
  try {
    if (capture) {
      await saveSnapshot($, capture)
      reminder = 'This session was compacted. Snapshot: ' + capture.path + '. Handoff note: ' + await handoffFile($, app) +
        '. Full transcript: ' + capture.transcript + '. Read them before guessing a missing detail.'
    }
  } catch (error) { debug($, 'snapshot', error) }
  await change($, id, s => ({ ...s, afterCompact: true, gateDisabled: false, idleSince: null, reminder }))
  await refreshEngine($, app, id)
  await audit($, app, { id, kind: 'official' }, 'compacted', result)
}

async function showNotice($: EngineInterface, id: string) {
  let message: string | null = null
  await changeLive($, id, s => {
    message = s.notice
    return { ...s, notice: null }
  })
  if (message) $.ui.toast(message)
}

function ensureInit($: EngineInterface, app: Stopover, drawing = false) {
  return app.ready ??= init($, app, drawing).catch(error => {
    app.ready = undefined
    debug($, 'init', error)
  })
}

async function init($: EngineInterface, app: Stopover, drawing: boolean) {
  const id = await $.session.id()
  await refreshEngine($, app, id)
  if (app.config.language === 'auto') {
    try { app.language = detectLanguage(JSON.parse(await $.fs.read(await home($, '.claude/settings.json'))).language) }
    catch { app.language = 'en' }
  }
  const t = messages[app.language]
  for (const [name, description] of Object.entries(t.commands)) {
    try {
      await $.command.register({ name, description, ...(name === 'stopover-compact' ? { argumentHint: t.focus } : {}) })
    } catch (error) { debug($, name, error) }
  }
  if ((await getLive($, id)).notice) {
    if (drawing) $.clock.after(0, () => showNotice($, id))
    else await showNotice($, id)
  }
  await plan($, app, { preserveGate: drawing })
}

async function reset($: EngineInterface, app: Stopover) {
  const armed = resetWork(app)
  app.ready = undefined
  app.late = false
  app.dismissed = undefined
  app.gated = undefined
  app.interrupted = undefined
  app.visible.clear()
  app.ticker?.cancel()
  app.ticker = undefined
  if (armed) await disarm($)
}

async function dismiss($: EngineInterface, app: Stopover, submitted = false) {
  const id = await $.session.id()
  const { u, now, engine } = await measure($, app, id)
  const { level, cold } = meter(u, now, app.config, app.language, engine)
  app.dismissed = { level, cold, expiry: u.promptCache?.expiresAt }
  app.late = false
  const below = u.context.tokens !== undefined && level === 0
  if (below) app.gated = undefined
  if (!submitted || below) {
    await change($, id, s => ({ ...s, idleSince: null, gateDisabled: below ? false : s.gateDisabled }))
  }
  await refresh($)
}

function nextStep(app: Stopover, state: StopoverSession, now: number) {
  const t = messages[app.language]
  if (state.paused) return t.paused
  const job = app.job
  if (job?.kind !== 'auto') return ''
  if (!job.waiting) return t.scheduled(Math.ceil((job.at - now) / MINUTE))
  const { agents, shells, working } = job.waiting
  return t.waiting + [agents && t.agents(agents), shells && t.shells(shells), working && t.working].filter(Boolean).join(', ')
}

async function saveSetting($: EngineInterface, app: Stopover, id: string, value: number | 'auto' | 'manual') {
  const t = messages[app.language]
  const field = typeof value === 'number' ? 'compactAt' : 'mode'
  // The engine names the provider with its marketplace (stopover@stopover) and keys the row by the bare name.
  const ours = (plugin: string) => plugin === 'stopover' || plugin.startsWith('stopover@')
  const row = (await $.config.list()).find(r => ours(r.provider.plugin) && r.key === 'stopover.' + field)
  if (!row) return $.ui.toast(t.failed)
  const notice = typeof value === 'number' ? t.thresholdSaved(tokens(value)) : t.modeSaved(value)
  let previous: StopoverSession['mode'] = null
  if (field === 'mode') {
    await change($, id, s => {
      previous = s.mode
      return { ...s, mode: null }
    })
  }
  const rollback = async () => {
    await changeLive($, id, s => ({ ...s, notice: null }))
    if (previous !== null) await change($, id, s => ({ ...s, mode: s.mode ?? previous }))
  }
  let result
  try {
    await changeLive($, id, s => ({ ...s, notice }))
    result = await $.config.set({ key: row.key, value })
  } catch (error) {
    await rollback()
    throw error
  }
  if (result.deny !== undefined) {
    await rollback()
    return $.ui.toast(result.deny)
  }
  // A successful write can unload this activation before any further host call.
  try {
    if (field === 'mode' && (result.value === 'auto' || result.value === 'manual')) {
      app.config.mode = result.value
      app.gated = undefined
    } else if (field === 'compactAt' && typeof result.value === 'number') {
      app.config.compactAt = result.value
    }
    await showNotice($, id)
    await plan($, app)
    await refresh($)
  } catch { /* The new activation also claims the notice and rebuilds the plan. */ }
}

export const register: Register = (on, options) => {
  const app = createStopover(settings(options))

  on('session.start', async ($, e, next) => {
    await reset($, app)
    try {
      if ('source' in e) await bindHandoff($, app, e.source, await $.session.id())
      await ensureInit($, app)
    } catch (error) { debug($, 'start', error) }
    return next(e)
  })
  // The engine emits classic.SessionStart with source on /clear, without session.start.
  on('classic.SessionStart', async ($, e, next) => {
    try { await bindHandoff($, app, e.source, e.session_id) } catch (error) { debug($, 'handoff', error) }
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await reset($, app)
    await changeLive($, e.sessionId, () => emptyLive)
    return next(e)
  })
  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    if (loaded.skip === undefined) {
      await reset($, app)
      await ensureInit($, app)
    }
    return loaded
  })
  on('session.state', async ($, e, next) => {
    if (e.status === 'idle') {
      try { await wake($, app) } catch (error) { debug($, 'Boşta kalan plan', error) }
    }
    return next(e)
  })
  on('session.attach', async ($, e, next) => {
    try { await wake($, app) } catch (error) { debug($, 'Yeniden bağlanma', error) }
    return next(e)
  })
  on('session.detach', ($, e, next) => {
    visibility($, app, e.surface, false)
    return next(e)
  })

  // Stop lists all in-flight work, including shells that still leave the session idle.
  on('classic.Stop', async ($, e, next) => {
    if (e.background_tasks) {
      const shells = e.background_tasks.filter(task => task.type === 'shell').map(task => task.id)
      await changeLive($, e.session_id, s => ({ ...s, shells: [...new Set(shells)] }))
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    await ensureInit($, app)
    const card = app.card
    if (card && card.id === await $.session.id() && app.card === card) {
      const pre = await $.fs.read(card.path).catch(() => undefined)
      try { return await next(e) }
      finally {
        const post = await $.fs.read(card.path).catch(() => undefined)
        if (pre === undefined || post === undefined) card.windows = undefined
        else if (pre !== post) card.windows?.push({ pre, post })
      }
    }
    if (busy(app)) return next(e)
    const id = await $.session.id()
    const s = await getState($, id)
    if (!s.paused && (s.gateDisabled || ((s.mode ?? app.config.mode) === 'auto' && s.automatic < 2))) {
      const { u, engine, nearCompact } = await measure($, app, id)
      const n = u.context.tokens
      if (s.gateDisabled && n !== undefined && n < threshold(u, app.config, engine)) {
        app.gated = undefined
        await change($, id, state => ({ ...state, gateDisabled: false }))
      } else if (!s.gateDisabled && n !== undefined && n >= gateAt(u, app.config, engine) &&
          (nearCompact || !await activeAgents($) && !await shellCount($, id)) && !app.gated && !busy(app)) {
        app.gated = true
        await change($, id, state => ({ ...state, gateDisabled: true }))
        return { deny: 'Stopover: context is at ' + n + ' tokens. Do not start new tool calls. Finish this answer in a few sentences. Tell the user in one short sentence that Stopover will save the session note and compact.' }
      }
    }
    app.tools++
    try { return await next(e) }
    finally { app.tools-- }
  })

  // Stop's list is optional. Count calls by tool use when Bash returns no task id.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!e.run_in_background) return next(e)
    const id = await $.session.id()
    const answer = await next(e)
    if (answer.deny === undefined && !answer.isError) {
      const task = answer.result as { backgroundTaskId?: string } | undefined
      const key = task?.backgroundTaskId || 'call:' + e.tool_use_id
      await changeLive($, id, s => ({ ...s, shells: [...new Set([...s.shells, key])] }))
    }
    return answer
  })
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const task = e.props.task
    if (task && (!task.type || task.type === 'shell') && ['completed', 'failed', 'killed'].includes(task.status ?? '')) {
      const id = await $.session.id()
      const { shells, counted } = await getLive($, id)
      const event = task.id || task.toolUseId || e.requestId
      const key = task.id && shells.includes(task.id) ? task.id
        : task.toolUseId ? 'call:' + task.toolUseId : shells.find(k => k.startsWith('call:'))
      if (key && shells.includes(key) && !counted.includes(event)) {
        // A draw cannot write state. Recheck repeated notifications across surfaces.
        $.clock.after(0, async () => {
          await changeLive($, id, s => s.counted.includes(event) || !s.shells.includes(key) ? s
            : { ...s, shells: s.shells.filter(k => k !== key), counted: [...s.counted, event] })
        })
      }
    }
    return next(e)
  })

  on('prompt.edit', async ($, e, next) => {
    if (e.inputText && (!app.dismissed || app.job || busy(app))) {
      await cancel($, app)
      await dismiss($, app)
    }
    return next(e)
  }).catch((_, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    if (e.origin?.kind === 'plugin' && e.origin.name === 'stopover') {
      const card = app.card
      const t = messages[app.language]
      if (!card && [t.card, t.closing, t.writing].some(text => e.text === text ||
          (e.text.startsWith(text + ' ') && e.text.includes('STOPOVER-CARD:')))) return { drop: t.cancelled }
      if (card && !card.relay && !card.inline && card.text === e.text) {
        const result = await next({ ...e, context: [...(e.context ?? []), card.instruction] })
        card.injected = result.context?.includes(card.instruction) === true
        return result
      }
      return next(e)
    }
    const human = !e.command && !e.isMeta && ['composer', 'bridge', 'sdk', 'unclassified', 'slack-ping'].includes(e.origin?.kind)
    if (!human) return next(e)
    await cancel($, app)
    let note: string | null = null
    let id: string | undefined
    try {
      id = await $.session.id()
      await change($, id, s => {
        note = s.reminder
        return { ...s, automatic: 0, idleSince: null }
      })
      await dismiss($, app, true)
    } catch (error) { debug($, 'prompt', error) }
    const result = await next(note ? { ...e, context: [...(e.context ?? []), note] } : e)
    if (note && id && result.drop === undefined) {
      try { await change($, id, s => s.reminder === note ? { ...s, reminder: null } : s) }
      catch (error) { debug($, 'reminder', error) }
    }
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      app.interrupted = undefined
      app.gated = undefined
      if (app.card && !app.card.turnId && e.text.includes(app.card.text)) app.card.turnId = e.turnId
      else await cancel($, app)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      const card = app.card
      const immediate = app.gated !== undefined
      app.gated = undefined
      const answered = e.reason === 'answer' && !e.isAborted
      if (app.interrupted === e.turnId) app.interrupted = undefined
      else if (card) {
        if (!answered || card.turnId !== e.turnId) {
          await stop($, app, card, 'failed:card', messages[app.language].cardFailed)
        } else {
          const heading = cardHeading(e.answer, card.kind === 'handoff' ? HANDOFF_READY : CARD_READY)
          $.clock.after(0, () => afterCard($, app, card, heading))
        }
      } else {
        const id = await $.session.id()
        const idleSince = answered ? await $.clock.now() : null
        await change($, id, s => ({ ...s, idleSince, afterCompact: s.afterCompact && !answered && !e.usage }))
        if (answered) await plan($, app, { immediate })
      }
    } catch (error) { debug($, 'turn', error) }
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)
    if (e.trigger === 'manual' && e.instructions && /^stopover-\d+-\d+$/.test(e.instructions)) {
      return queuedCompact($, app, e.instructions, instructions => next({ ...e, instructions }))
    }
    if (e.trigger !== 'auto' && e.trigger !== 'manual') {
      const result = await next(e)
      if (result.skip === undefined && !app.pendingCompact) await refreshEngine($, app, await $.session.id())
      return result
    }
    let capture: Capture | undefined
    try { capture = await snapshot($, await $.session.id()) } catch (error) { debug($, 'snapshot', error) }
    const result = await next(e)
    if (result.skip === undefined) {
      try { await official($, app, result, capture) } catch (error) { debug($, 'official', error) }
    }
    return result
  })

  on('command.run', { command: ['stopover', 'stopover-compact', 'stopover-handoff', 'stopover-note'] }, async ($, e) => {
    await ensureInit($, app)
    const t = messages[app.language]
    if (e.command === 'stopover-handoff') {
      if (!['composer', 'bridge', 'sdk'].includes(e.origin.kind)) return { text: t.cancelled }
      return { text: await manual($, app, 'handoff') }
    }
    if (e.command === 'stopover-compact') return { text: await manual($, app, 'manual', e.args.trim()) }
    if (e.command === 'stopover-note') return { text: await manual($, app, 'note') }
    const arg = e.args.trim().toLowerCase()
    const id = await $.session.id()
    if (arg === 'manual' || arg === 'auto') {
      if (app.card?.kind === 'auto' || app.preparing?.kind === 'auto' || app.queued?.card.kind === 'auto') await cancel($, app)
      app.gated = undefined
      await change($, id, s => ({ ...s, mode: arg }))
      await plan($, app)
      return { text: t.mode[arg] }
    }
    if (arg) return { text: t.usage, isTextDisplayOnly: true }
    const state = await getState($, id)
    const { u, now, engine } = await measure($, app, id)
    const m = meter(u, now, app.config, app.language, engine)
    const text = [m.text, m.cacheText, t.mode[state.mode ?? app.config.mode], nextStep(app, state, now),
      t.file + ' ' + await shown($, await handoffFile($, app)), t.history, ...await history($, app.language)].filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ')
    return { text, isTextDisplayOnly: true }
  }).catch(($, _e, next) => {
    debug($, '/stopover', next.error.message)
    return { text: messages[app.language].failed }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    await ensureInit($, app, true)
    await read($, tick)
    const id = await $.session.id()
    const state = await getState($, id)
    if (state.afterCompact || e.props.hasSurvey || e.props.isCollapsed || e.props.maxRows < 1 || e.props.view.agentId !== undefined) {
      visibility($, app, e.surface, false)
      return next(e)
    }
    const { u, now, engine } = await measure($, app, id)
    const m = meter(u, now, app.config, app.language, engine)
    const t = messages[app.language]
    visibility($, app, e.surface, warm(u, now) && ((u.context.tokens ?? 0) >= 150000 || !!m.row))
    const hidden = app.dismissed
    if (hidden) {
      if (m.level > hidden.level || (m.cold && (!hidden.cold || hidden.expiry !== u.promptCache?.expiresAt))) {
        app.dismissed = undefined
      } else {
        hidden.level = m.level
        hidden.cold = m.cold
      }
    }
    if (busy(app)) return next(e)
    const plain = !!app.dismissed || (!m.row && !app.late)
    const { panel } = await getLive($, id)
    if (plain && app.config.meter !== 'always' && (!panel || app.dismissed)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const generation = app.generation
    const rows = panel ? e.props.maxRows - 1 : 0
    const narrow = e.surface === 'mobile' || e.surface === 'vscode' || (e.surface === 'terminal' && e.props.bodyColumns < 64)
    const settingRows = narrow ? 2 : 1
    const effectiveMode = state.mode ?? app.config.mode
    const limit = maxThreshold(u, engine)
    const label = plain ? 'Stopover · ' + m.text : app.late ? t.late : m.row
    const cold = plain && m.cacheText === t.cold ? t.cold : ''
    const status = [label, cold, t.mode[effectiveMode], nextStep(app, state, now)].filter(Boolean).join(' · ')
    const recent = rows >= settingRows + 2 ? await recentHistory($, app, now) : ''
    const choose = async (action: 'compact' | 'handoff' | 'note' | 'dismiss' | 'settings' | 'pause' | 'auto' | 'manual' | number) => {
      if (await $.session.id() !== id || generation !== app.generation || busy(app)) return
      try {
        if (action === 'settings') {
          await changeLive($, id, s => ({ ...s, panel: !s.panel }))
        } else if (action === 'pause') {
          const { paused } = await change($, id, s => ({ ...s, paused: !s.paused }))
          await plan($, app)
          await refresh($)
          $.ui.toast(paused ? t.pauseOn : t.pauseOff)
        } else if (typeof action === 'number' && action > limit) {
          $.ui.toast(t.maxThreshold(tokens(limit)))
        } else if (typeof action === 'number' || action === 'auto' || action === 'manual') {
          await saveSetting($, app, id, action)
        } else if (action === 'dismiss') {
          await cancel($, app)
          await dismiss($, app)
        } else if (!e.props.isWorking) await manual($, app, action === 'compact' ? 'manual' : action, '', true)
      } catch (error) {
        debug($, 'band', error)
        $.ui.toast(t.failed)
      }
    }
    const thresholds = rows >= settingRows ? [
      <Text key="limit-label" dimColor>{t.limitLabel}</Text>,
      ...[150000, 250000, 400000, 600000].map(n =>
        <Button key={'threshold-' + n} label={tokens(n)} dimColor={n > limit}
          variant={app.config.compactAt === n ? 'primary' : 'secondary'} onPress={() => choose(n)} />),
    ] : null
    return <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="nowrap" gap={1}>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate-end" dimColor={plain}>{status}</Text>
        </Box>
        <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1}>
          {!plain && !e.props.isWorking && !m.cold && !app.late ? <Button key="compact" label={t.compact} variant="secondary" onPress={() => choose('compact')} /> : null}
          {!plain && !e.props.isWorking ? <Button key="handoff" label={t.handoff} variant="secondary" onPress={() => choose('handoff')} /> : null}
          {!plain ? <Button key="dismiss" label={t.dismiss} variant="secondary" onPress={() => choose('dismiss')} /> : null}
          <Button key="settings" label={t.settings} variant="secondary" onPress={() => choose('settings')} />
        </Box>
      </Box>
      {rows >= 1 ? <Box flexDirection="row" flexWrap="nowrap" gap={1}>
        <Text dimColor>{t.modeLabel}</Text>
        {(['auto', 'manual'] as const).map(mode => <Button key={mode} label={t.modes[mode]}
          variant={effectiveMode === mode ? 'primary' : 'secondary'} onPress={() => choose(mode)} />)}
        {narrow ? null : thresholds}
      </Box> : null}
      {narrow && thresholds ? <Box flexDirection="row" flexWrap="nowrap" gap={1}>{thresholds}</Box> : null}
      {rows > settingRows ? <Box flexDirection="row" flexWrap="nowrap" gap={1}>
        <Button key="pause" label={state.paused ? t.resume : t.pause} variant="secondary" onPress={() => choose('pause')} />
        {!e.props.isWorking ? <Button key="note" label={t.note} variant="secondary" onPress={() => choose('note')} /> : null}
      </Box> : null}
      {recent ? <Text wrap="truncate-end" dimColor>{t.recent + recent}</Text> : null}
    </Box>
  }).catch(($, e, next) => { debug($, 'band', next.error.message); visibility($, app, e.surface, false); return next(e) })
}
