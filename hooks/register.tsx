// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCompacted, SessionCompactResult } from 'claude-code'
import type { StopoverLive, StopoverSession } from '../types'
import { CARD_READY, HANDOFF_READY, cardHeading, cardPrompt, verifyCard, checked, desktopFallback,
  detectLanguage, IDLE_MIN, IDLE_NOTE_DELAY, initial, instructions, maxThreshold, meter, MINUTE, mismatch, ownedCardKey, settings,
  recheckCard, sameNote, sessionCard, snapshotMarkdown, threshold, tokens, warm } from './logic'
import { messages } from './i18n'
import type { Language } from './i18n'
import { createStopover } from './runtime'
import type { Attempt, Capture, Card, CompactRequest, Job, Stopover } from './runtime'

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

async function snapshot($: EngineInterface, id: string, suffix = ''): Promise<Capture> {
  const transcript = (await $.session.info()).transcriptPath
  if (!transcript || !/^[\w-]+$/.test(id) || await $.session.id() !== id) throw Error('Transcript')
  const { size } = await $.fs.stat(transcript)
  const length = Math.min(size, 4 * 1024 * 1024 - 64)
  const text = snapshotMarkdown(await $.fs.read(transcript, { offset: size - length, length }))
  const stamp = new Date(await $.clock.now()).toISOString().slice(0, 23).replace(/[-:]/g, '').replace('T', '-')
  const path = await storage($, 'snapshots/' + id + '/' + stamp + suffix + '.md')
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
      at: new Date(await $.clock.now()).toISOString(), session: a.id, kind: a.kind, trigger: a.trigger, result,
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

// The band row is narrow: whole thousands are enough there.
const round = (n: number) => n >= 1000 ? Math.round(n / 1000) + 'K' : String(n)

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
      if (result === 'started') continue
      const label = (brief ? t.brief : t.event)(row.kind, result)
      if (brief && !label) continue
      const date = new Date(row.at)
      const time = date.toTimeString().slice(0, 5)
      const day = brief ? '' : [date.getDate(), date.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('.') + ' '
      const counts = typeof row.tokensBefore === 'number' && typeof row.tokensAfter === 'number'
        ? ' ' + (brief ? round : tokens)(row.tokensBefore) + ' → ' + (brief ? round : tokens)(row.tokensAfter) : ''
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
  return { u, now, engine }
}

function busy(app: Stopover) {
  return !!(app.preparing || app.card || app.pendingCompact || app.queued)
}

function cancelAutoTimers(app: Stopover) {
  app.autoTimer?.cancel()
  app.autoTimer = undefined
  app.idleTimer?.cancel()
  app.idleTimer = undefined
}

async function disarm($: EngineInterface) {
  try { await $.stopoverRelay.disarm() }
  catch (error) { debug($, 'relay.disarm', error) }
}

async function relayStatus($: EngineInterface) {
  try { return await $.stopoverRelay.status() }
  catch (error) { debug($, 'relay.status', error) }
}

async function cancel($: EngineInterface, app: Stopover, result: string, keepHandoff = false) {
  const attempt = app.card?.attempt ?? app.pendingCompact?.card.attempt ?? app.queued?.card.attempt ??
    app.preparing ?? app.handoff?.attempt
  if (!keepHandoff) {
    app.handoff?.timer.cancel()
    app.handoff = undefined
  }
  const awaitingClear = keepHandoff && app.handoff?.attempt === attempt
  if (resetWork(app)) await disarm($)
  if (attempt && !awaitingClear) {
    await (attempt.started ??= audit($, app, attempt, 'started'))
    await audit($, app, attempt, result)
    // The user's own activity stopped the automatic job: let the next answer try again. Failures stay marked.
    if (attempt.kind === 'auto-compact' && RETRYABLE.includes(result)) {
      await change($, attempt.id, s => ({ ...s, autoNoted: false }))
    }
  }
}

const RETRYABLE = ['skipped:edit', 'skipped:user-turn', 'skipped:blocked', 'skipped:replaced']

// A successful /clear can change the session before classic.SessionStart arrives.
function resetWork(app: Stopover) {
  const armed = app.card?.relay || app.pendingCompact?.card.relay
  app.generation++
  cancelAutoTimers(app)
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
  if (result.startsWith('failed:card') && app.freshCard?.turnId === app.card?.turnId) app.freshCard = undefined
  await cancel($, app, result)
  $.ui.toast(message)
  await refresh($)
  return message
}

async function blocked($: EngineInterface, app: Stopover, job: Job, command = false, desktop = false) {
  const t = messages[app.language]
  if (job.kind !== 'note' && await shellCount($, job.id)) return t.background
  if (app.tools) return t.busy
  if (!command) {
    const status = (await $.session.info()).state?.status
    if (status !== 'idle' && !(status === undefined && desktop)) return t.busy
  }
  if ((await $.prompt.read()).text !== '') return t.draft
  if (await $.session.id() !== job.id || app.generation !== job.generation) return t.cancelled
}

async function scheduleAuto($: EngineInterface, app: Stopover, id: string, generation: number, turnId: string | undefined, noted: boolean) {
  const { u, engine } = await measure($, app, id)
  const count = u.context.tokens
  if (generation !== app.generation || count === undefined) return
  const idle = count < threshold(u, app.config, engine)
  if (idle && noted) await change($, id, s => ({ ...s, autoNoted: false }))
  if (idle ? count < IDLE_MIN : turnId === undefined || noted) return
  if (generation !== app.generation || busy(app) || app.config.mode !== 'auto') return

  const job: Job = { id, generation, kind: 'manual', auto: { trigger: idle ? 'idle' : 'limit', turnId } }
  const key = idle ? 'idleTimer' : 'autoTimer'
  function arm(delay: number, retries: number) {
    const timer = $.clock.after(delay, async () => {
      try {
        if (app[key] !== timer || generation !== app.generation || app.config.mode !== 'auto' || busy(app)) return
        if (await $.session.id() !== id) return
        const { u, engine } = await measure($, app, id)
        if (u.context.tokens === undefined || u.context.tokens < (idle ? IDLE_MIN : threshold(u, app.config, engine))) return
        const reason = await blocked($, app, job)
        if (app[key] !== timer || generation !== app.generation || busy(app)) return
        if (reason) {
          if (retries > 0 && await $.session.id() === id && app[key] === timer) arm(5 * MINUTE, retries - 1)
          return
        }
        await change($, id, s => ({ ...s, autoNoted: true }))
        if (app[key] !== timer || generation !== app.generation) return
        app[key] = undefined
        await launch($, app, job)
      } catch (error) { debug($, 'auto-compact', error) }
      finally { if (app[key] === timer) app[key] = undefined }
    })
    app[key] = timer
  }
  arm(idle ? IDLE_NOTE_DELAY : 3000, idle ? 2 : 0)
}

async function manual($: EngineInterface, app: Stopover, kind: Job['kind'], focus?: string, button = false) {
  const t = messages[app.language]
  if (busy(app)) return t.busy
  await cancel($, app, 'skipped:replaced')
  const generation = app.generation
  const id = await $.session.id()
  const action = kind === 'manual' ? 'compact' : kind
  const consent = button ? t[action] : '/stopover-' + action
  return launch($, app, { generation, id, kind, focus }, consent)
}

async function launch($: EngineInterface, app: Stopover, job: Job, consent?: string) {
  const t = messages[app.language]
  if (job.generation !== app.generation || busy(app)) return t.cancelled
  const { id, kind, focus } = job
  // Only a button press or a typed command supplies consent.
  const automatic = consent === undefined ? job.auto : undefined
  const attempt: Attempt = { id, kind: automatic ? 'auto-compact' : kind, trigger: automatic?.trigger }
  app.preparing = attempt
  try {
    const { u, now: requestedAt, engine } = await measure($, app, id)
    if (app.preparing !== attempt) return t.cancelled
    attempt.tokensBefore = u.context.tokens
    attempt.started = audit($, app, attempt, 'started')
    await attempt.started
    const reason = await blocked($, app, job, consent?.startsWith('/'))
    if (reason) return stop($, app, job, 'skipped:blocked', reason)
    if (kind === 'manual') {
      try {
        attempt.capture = await snapshot($, id, '-manual')
        await saveSnapshot($, attempt.capture)
      } catch (error) {
        debug($, 'snapshot', error)
        return stop($, app, job, 'failed:snapshot', t.snapshotFailed)
      }
    }
    const path = await handoffFile($, app)
    const instruction = cardPrompt(path, id, u.context.tokens, threshold(u, app.config, engine), kind, focus)
    const text = automatic ? (automatic.trigger === 'idle' ? t.idleCompacting : t.autoCompacting)
      : kind === 'note' ? t.writing : kind === 'handoff' ? t.closing : t.card
    const card: Card = { ...job, requestedAt, attempt, path, before: '', windows: [], instruction, text,
      inline: false, relay: false, injected: false }
    if (app.preparing !== attempt) return t.cancelled
    app.preparing = undefined
    app.card = card
    const fresh = app.freshCard
    if (automatic && fresh?.id === id && fresh.turnId === automatic.turnId && fresh.path === path) {
      await audit($, app, attempt, 'card:reused')
      if (app.card !== card) return t.cancelled
      await compactCard($, app, card, fresh.block)
      return
    }
    if (kind === 'handoff' && !warm(u, requestedAt) && fresh?.id === id && fresh.path === path) {
      const key = (await getState($, id)).cardKey
      const current = key && sessionCard(await $.fs.read(path).catch(() => ''), key)
      if (app.card !== card) return t.cancelled
      if (current && sameNote(current.block, fresh.block)) {
        await audit($, app, attempt, 'card:reused')
        // Run outside the command hook, which can hold the current turn open.
        $.clock.after(0, () => clear($, app, card, current.block, requestedAt, 0))
        return t.reused
      }
    }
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
    if (kind === 'note' || (kind === 'manual' && card.engineCompacted)) {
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
      await refresh($)
      return
    }
    if (kind === 'handoff') {
      await clear($, app, card, block, await $.clock.now(), 0)
      return
    }
    await compactCard($, app, card, block)
  } catch (error) {
    debug($, 'verify', error)
    await stop($, app, card, 'failed:card', t.cardFailed)
  }
}

async function compactCard($: EngineInterface, app: Stopover, card: Card, block: string) {
  if (card.engineCompacted) return alreadyCompacted($, app)
  const capture = card.attempt.capture
  if (!capture) return void await stop($, app, card, 'failed:snapshot', messages[app.language].snapshotFailed)
  await compact($, app, { card, block, capture, instructions: instructions(card.focus, block, capture) })
}

async function clear($: EngineInterface, app: Stopover, card: Card, block: string, start: number, index: number) {
  const t = messages[app.language]
  try {
    if (app.card !== card) return
    const reason = await blocked($, app, card)
    if (reason) return void await stop($, app, card, 'skipped:clear', reason)
    const latest = await $.fs.read(card.path)
    if (recheckCard(latest, block)) return void await stop($, app, card, 'skipped:clear', t.cardFailed)
    if (await $.session.id() !== card.id) return void await stop($, app, card, 'skipped:session-changed', t.cancelled)
    if (app.card !== card) return
    if (!app.handoff) {
      const { attempt, requestedAt } = card
      const timer = $.clock.after(2 * MINUTE + 1, async () => {
        if (app.handoff?.attempt === attempt) await cancel($, app, 'skipped:handoff-not-cleared')
      })
      app.handoff = { attempt, requestedAt, timer, reminder: 'Handoff note: ' + card.path + '\n' + block }
    }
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
  pending.timer.cancel()
  app.handoff = undefined
  // The event can also arrive before session.id changes. Stop any /clear retries.
  if (app.card?.attempt === pending.attempt) resetWork(app)
  const age = await $.clock.now() - pending.requestedAt
  if (source !== 'clear' || id === pending.attempt.id || age < 0 || age > 2 * MINUTE) {
    await audit($, app, pending.attempt, 'skipped:handoff-not-cleared')
    return
  }
  try { await change($, id, s => ({ ...s, reminder: pending.reminder })) }
  catch (error) {
    await audit($, app, pending.attempt, 'failed:reminder')
    throw error
  }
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
  app.pendingCompact = undefined
  await audit($, app, card.attempt, 'compacted:summarizer', result)
  if (await $.session.id() !== card.id) return
  app.dismissed = undefined
  await change($, card.id, s => ({ ...s, afterCompact: true, autoNoted: false }))
  await refreshEngine($, app, card.id)
  const t = messages[app.language]
  $.ui.toast(card.attempt.kind === 'auto-compact' ? t.autoDone : t.done)
}

async function compact($: EngineInterface, app: Stopover, req: CompactRequest) {
  app.card = undefined
  app.pendingCompact = req
  const { card } = req
  try {
    const t = messages[app.language]
    if (!await intact($, req.capture)) return void await stop($, app, card, 'failed:snapshot', t.snapshotFailed)
    const failure = recheckCard(await $.fs.read(card.path), req.block)
    if (failure) return void await stop($, app, card, failure, t.cardFailed)
    if (app.pendingCompact !== req) return
    let result: SessionCompactResult
    try { result = await $.session.compact({ instructions: req.instructions }) }
    catch (error) {
      const status = (await $.session.info()).state?.status
      if (!desktopFallback(status, error) || card.generation !== app.generation) throw error
      const mark = 'stopover-' + card.generation + '-' + await $.clock.now()
      if (app.pendingCompact !== req) return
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
    if (app.pendingCompact !== req) return skip
    const result = await run(req.instructions)
    await finish($, app, req, result)
    return result
  } catch (error) {
    debug($, 'command', error)
    await stop($, app, req.card, 'failed:command', t.failed)
    return skip
  } finally { if (app.pendingCompact === req) app.pendingCompact = undefined }
}

async function alreadyCompacted($: EngineInterface, app: Stopover) {
  await cancel($, app, 'saved:engine-compacted')
  $.ui.toast(messages[app.language].alreadyCompacted)
  await refresh($)
}

async function official($: EngineInterface, app: Stopover, result: SessionCompacted, capture?: Capture, auto = false) {
  cancelAutoTimers(app)
  const id = await $.session.id()
  const waiting = app.pendingCompact ?? app.queued
  // Tell the user about a compaction they did not ask for, unless a Stopover job reports it instead.
  const quiet = !auto || app.card?.id === id || waiting?.card.id === id
  if (app.card?.id === id) app.card.engineCompacted = true
  else if (waiting?.card.id === id) await alreadyCompacted($, app)
  else await cancel($, app, 'skipped:engine-compacted')
  app.dismissed = undefined
  let reminder = null
  try {
    if (capture) {
      await saveSnapshot($, capture)
      reminder = 'This session was compacted. Snapshot: ' + capture.path + '. Handoff note: ' + await handoffFile($, app) +
        '. Full transcript: ' + capture.transcript + '. Read them before guessing a missing detail.'
    }
  } catch (error) { debug($, 'snapshot', error) }
  if (!quiet && typeof result.tokensBefore === 'number' && typeof result.tokensAfter === 'number') {
    $.ui.toast(messages[app.language].autoCompacted(tokens(result.tokensBefore), tokens(result.tokensAfter), reminder !== null))
  }
  await change($, id, s => ({ ...s, afterCompact: true, autoNoted: false, reminder }))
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
}

async function reset($: EngineInterface, app: Stopover, keepHandoff = false) {
  await cancel($, app, 'skipped:session-changed', keepHandoff)
  app.ready = undefined
  app.dismissed = undefined
  app.interrupted = undefined
  app.turn = undefined
  app.freshCard = undefined
}

async function dismiss($: EngineInterface, app: Stopover) {
  const { u, engine } = await measure($, app, await $.session.id())
  app.dismissed = !!meter(u, app.config, app.language, engine).row
  await refresh($)
}

async function saveSetting($: EngineInterface, app: Stopover, id: string, value: number | 'manual' | 'auto', limit: number) {
  const t = messages[app.language]
  const ours = (plugin: string) => plugin === 'stopover' || plugin.startsWith('stopover@')
  const key = typeof value === 'number' ? 'stopover.compactAt' : 'stopover.mode'
  const row = (await $.config.list()).find(r => ours(r.provider.plugin) && r.key === key)
  if (!row) return $.ui.toast(t.failed)
  const notice = typeof value === 'number' ? t.thresholdSaved(tokens(value))
    : value === 'auto' ? t.autoEnabled(tokens(limit)) : t.manualEnabled
  let result
  try {
    await changeLive($, id, s => ({ ...s, notice }))
    result = await $.config.set({ key: row.key, value })
  } catch (error) {
    await changeLive($, id, s => ({ ...s, notice: null }))
    throw error
  }
  if (result.deny !== undefined) {
    await changeLive($, id, s => ({ ...s, notice: null }))
    return $.ui.toast(result.deny)
  }
  // A successful write can unload this activation before any further host call.
  try {
    if (typeof result.value === 'number') app.config.compactAt = result.value
    if (result.value === 'manual' || result.value === 'auto') {
      app.config.mode = result.value
      if (result.value === 'manual') cancelAutoTimers(app)
    }
    await showNotice($, id)
    await refresh($)
  } catch { /* The new activation also claims the notice. */ }
}

async function trackCard($: EngineInterface, app: Stopover, turnId: string) {
  app.turn = undefined
  const id = await $.session.id()
  const key = (await getState($, id)).cardKey
  if (!key) return
  const path = await handoffFile($, app)
  const card = sessionCard(await $.fs.read(path).catch(() => ''), key)
  if (card) app.turn = { id, turnId, path, key, body: card.body }
}

async function checkFreshCard($: EngineInterface, app: Stopover, turnId: string) {
  app.freshCard = undefined
  const turn = app.turn
  if (!turn || turn.turnId !== turnId || turn.id !== await $.session.id()) return
  const { id, path, key, body } = turn
  const card = sessionCard(await $.fs.read(path).catch(() => ''), key)
  if (app.turn === turn && card && !sameNote(body, card.body)) {
    app.freshCard = { id, turnId, path, block: card.block }
  }
}

export const register: Register = (on, options) => {
  const app = createStopover(settings(options))

  on('session.start', async ($, e, next) => {
    await reset($, app, true)
    try {
      if ('source' in e) await bindHandoff($, app, e.source, await $.session.id())
      await ensureInit($, app)
    } catch (error) { debug($, 'start', error) }
    return next(e)
  })
  // The engine emits classic.SessionStart with source on /clear, without session.start.
  on('classic.SessionStart', async ($, e, next) => {
    try {
      await bindHandoff($, app, e.source, e.session_id)
      if (e.source === 'clear') {
        cancelAutoTimers(app)
        await change($, e.session_id, s => ({ ...s, autoNoted: false }))
      }
    } catch (error) { debug($, 'handoff', error) }
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await reset($, app, e.reason === 'clear')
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
    app.tools++
    try {
      const card = app.card
      if (!card || card.id !== await $.session.id() || app.card !== card) return await next(e)
      const pre = await $.fs.read(card.path).catch(() => undefined)
      try { return await next(e) }
      finally {
        const post = await $.fs.read(card.path).catch(() => undefined)
        if (pre === undefined || post === undefined) card.windows = undefined
        else if (pre !== post) card.windows?.push({ pre, post })
      }
    } finally { app.tools-- }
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
    if (e.inputText) cancelAutoTimers(app)
    if (e.inputText && (busy(app) || app.handoff)) {
      await cancel($, app, 'skipped:edit')
      await dismiss($, app)
    }
    return next(e)
  }).catch((_, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    if (e.origin?.kind === 'plugin' && e.origin.name === 'stopover') {
      const card = app.card
      const t = messages[app.language]
      if (!card && [t.card, t.closing, t.writing, t.autoWriting, t.autoCompacting, t.idleCompacting].some(text => e.text === text ||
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
    await cancel($, app, 'skipped:user-turn')
    let note: string | null = null
    let id: string | undefined
    try {
      id = await $.session.id()
      note = (await getState($, id)).reminder
      await dismiss($, app)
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
      if (app.card && !app.card.turnId && e.text.includes(app.card.text)) app.card.turnId = e.turnId
      else await cancel($, app, 'skipped:user-turn')
      try { await trackCard($, app, e.turnId) }
      catch (error) { debug($, 'turn.start', error) }
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    cancelAutoTimers(app)
    try {
      const generation = app.generation
      const card = app.card
      const answered = e.reason === 'answer' && !e.isAborted
      if (answered) {
        try { await checkFreshCard($, app, e.turnId) }
        catch (error) { debug($, 'freshCard', error) }
      }
      if (app.turn?.turnId === e.turnId) app.turn = undefined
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
        const state = await change($, id, s => ({ ...s, afterCompact: s.afterCompact && !answered && !e.usage }))
        if (!busy(app) && (app.config.mode === 'auto' || (answered && state.autoNoted))) {
          await scheduleAuto($, app, id, generation, answered ? e.turnId : undefined, state.autoNoted)
        }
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
      try { await official($, app, result, capture, e.trigger === 'auto') } catch (error) { debug($, 'official', error) }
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
    const { u, engine } = await measure($, app, await $.session.id())
    const m = meter(u, app.config, app.language, engine)
    const text = [m.text, t.modeLabel + ' ' + t.modes[app.config.mode],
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
      return next(e)
    }
    const { u, now, engine } = await measure($, app, id)
    const m = meter(u, app.config, app.language, engine)
    const t = messages[app.language]
    if (!m.row) {
      app.dismissed = undefined
      // Raising the limit can end a crossing without another answer. Draws cannot write state.
      if (state.autoNoted && u.context.tokens !== undefined) {
        const generation = app.generation
        $.clock.after(0, async () => {
          if (app.generation === generation) await change($, id, s => ({ ...s, autoNoted: false }))
        })
      }
    }
    if (busy(app)) return next(e)
    const plain = !!app.dismissed || !m.row
    const { panel } = await getLive($, id)
    if (plain && app.config.meter !== 'always' && (!panel || app.dismissed)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const generation = app.generation
    const rows = panel ? e.props.maxRows - 1 : 0
    // Narrow hosts put the limit presets and Save note only on separate rows.
    const narrow = e.surface === 'mobile' || e.surface === 'vscode' || (e.surface === 'terminal' && e.props.bodyColumns < 64)
    const settingRows = narrow && !e.props.isWorking ? 3 : 2
    const limit = maxThreshold(u, engine)
    const labelWidth = Math.max(...[t.contextLabel, t.limitLabel, t.modeLabel, t.recent].map(s => s.length)) + 1
    const label = (text: string) => <Box width={labelWidth} flexShrink={0}><Text dimColor>{text}</Text></Box>
    const recent = rows > settingRows ? await recentHistory($, app, now) : ''
    const choose = async (action: 'compact' | 'handoff' | 'note' | 'dismiss' | 'settings' | 'manual' | 'auto' | number) => {
      if (await $.session.id() !== id || generation !== app.generation || busy(app)) return
      try {
        if (action === 'settings') {
          await changeLive($, id, s => ({ ...s, panel: !s.panel }))
        } else if (typeof action === 'number' && action > limit) {
          $.ui.toast(t.maxThreshold(tokens(limit)))
        } else if (typeof action === 'number' || action === 'manual' || action === 'auto') {
          await saveSetting($, app, id, action, threshold(u, app.config, engine))
        } else if (action === 'dismiss') {
          await dismiss($, app)
        } else if (!e.props.isWorking) await manual($, app, action === 'compact' ? 'manual' : action, '', true)
      } catch (error) {
        debug($, 'band', error)
        $.ui.toast(t.failed)
      }
    }
    const thresholds = rows >= 1 ? [
      ...[150000, 250000, 400000, 600000].map(n =>
        <Button key={'threshold-' + n} label={tokens(n)} dimColor={n > limit}
          variant={app.config.compactAt === n ? 'primary' : 'secondary'} onPress={() => choose(n)} />),
    ] : null
    const note = e.props.isWorking ? null
      : <Box flexShrink={0}><Button key="note" label={t.note} variant="secondary" onPress={() => choose('note')} /></Box>
    return <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        {label(t.contextLabel)}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate-end" dimColor={plain}>{m.value}</Text>
        </Box>
        <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1}>
          {!plain && !e.props.isWorking ? <Button key="compact" label={t.compact} variant="secondary" onPress={() => choose('compact')} /> : null}
          {!plain && !e.props.isWorking ? <Button key="handoff" label={t.handoff} variant="secondary" onPress={() => choose('handoff')} /> : null}
          {!plain ? <Button key="dismiss" label={t.dismiss} variant="secondary" onPress={() => choose('dismiss')} /> : null}
          <Button key="settings" label={t.settings} variant="secondary" onPress={() => choose('settings')} />
        </Box>
      </Box>
      {thresholds ? <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        {label(t.limitLabel)}
        <Box flexDirection="row" flexWrap="nowrap" flexGrow={1} flexShrink={1} minWidth={0} gap={1}>{thresholds}</Box>
        {!narrow && note ? note : null}
      </Box> : null}
      {narrow && rows >= 2 && note ? <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        <Box width={labelWidth} flexShrink={0} />{note}
      </Box> : null}
      {rows >= settingRows ? <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        {label(t.modeLabel)}
        {(['manual', 'auto'] as const).map(mode =>
          <Button key={mode} label={t.modes[mode]} variant={app.config.mode === mode ? 'primary' : 'secondary'}
            onPress={() => choose(mode)} />)}
      </Box> : null}
      {recent ? <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        {label(t.recent)}
        <Box flexGrow={1} flexShrink={1} minWidth={0}><Text wrap="truncate-end" dimColor>{recent}</Text></Box>
      </Box> : null}
    </Box>
  }).catch(($, e, next) => { debug($, 'band', next.error.message); return next(e) })
}
