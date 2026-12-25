// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage, SessionCompacted, SessionCompactInput, SessionCompactResult, SessionState, SessionUsage, Timer } from 'claude-code'
import type { StopoverLive, StopoverSession } from '../types'
import { absolutePath, CARD_READY, HANDOFF_READY, cardHeading, cardPlaceholder, cardPrompt, verifyCard, checked, desktopFallback,
  contextBase, detectLanguage, IDLE_MIN, IDLE_NOTE_DELAY, initial, instructions, maxThreshold, meter, MINUTE, mismatch, settings,
  sections, changes, orderedKeys, cardWindow, previewEdit, foreignParts, toolEvidence, type ToolEvidence, type EngineLimits,
  recheckCard, sameNote, sessionCard, snapshotMarkdown, threshold, tokens, coldCache, BACKUP_WAIT,
  LESSONS, agentNote, autoAlert, compactPercent, errorSummary, hostHold, retriesSpent, retryDelay, retryKind, waitsForAnswer } from './logic'
import { messages } from './i18n'
import type { Language } from './i18n'
import { createStopover } from './runtime'
import type { Attempt, Capture, Card, CompactRequest, Job, LeaseProblem, Stopover } from './runtime'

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

// Index only snapshot references. A reminder can contain the entire note.
function reminderPaths(reminder: string | null) {
  return reminder?.match(/[\\/]snapshots[\\/][\w-]+[\\/][\w.-]+\.md/g) ?? []
}

async function change($: EngineInterface, id: string, fn: (old: StopoverSession) => StopoverSession) {
  let previous: string | null = null
  const state = await update($, memberOf(sessions, { requestId: id }), old => {
    previous = old.reminder
    return fn(checked(old))
  }, { lasts: 'transcript' })
  if (previous !== state.reminder) {
    const paths = reminderPaths(state.reminder)
    try {
      if (paths.length) await $.store.set('reminder:' + id, paths)
      else await $.store.delete('reminder:' + id)
    } catch (error) { debug($, 'reminder references', error) }
  }
  return state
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
  return homePath(path, relative)
}

// Claude Code uses the variable as written, so a relative value would follow the working directory.
async function claudeDirectory($: EngineInterface) {
  const custom = (await $.env.get('CLAUDE_CONFIG_DIR'))?.trim()
  return custom && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(custom) ? homePath(custom, '') : home($, '.claude')
}

function homePath(path: string, relative: string) {
  const separator = path.includes('\\') ? '\\' : '/'
  const root = path.replace(/[\\/]$/, '')
  return relative ? root + separator + relative.replace(/[\\/]/g, separator) : root || separator
}

async function shown($: EngineInterface, path: string) {
  const root = await home($, '').catch(() => '')
  return root.length > 1 && (path === root || path.startsWith(root) && /[\\/]/.test(path.charAt(root.length))) ? '~' + path.slice(root.length) : path
}

async function storage($: EngineInterface, file: string) {
  return homePath(await claudeDirectory($), 'stopover/' + file)
}

const leaseDuration = 12 * MINUTE

function activeAttempt(app: Stopover) {
  return app.card?.attempt ?? app.pendingCompact?.card.attempt ?? app.queued?.card.attempt ??
    app.preparing ?? (app.handoff?.waiting ? undefined : app.handoff?.attempt)
}

function leaseContent(app: Stopover, attempt: Attempt, expiresAt: number) {
  return JSON.stringify({ owner: app.owner, attempt: attempt.attempt, expiresAt })
}

function parseLease(raw: string) {
  try { return JSON.parse(raw) }
  catch { return undefined } // A writer can leave a partial file.
}

async function acquireLease($: EngineInterface, app: Stopover, job: Job, attempt: Attempt) {
  const path = await storage($, 'leases/' + job.id + '.json')
  let version = 0
  const now = await $.clock.now()
  if (await $.fs.exists(path)) {
    const stat = await $.fs.stat(path)
    if (!stat.version || stat.isLink || stat.kind !== 'file') throw Error('Invalid lease file')
    version = stat.version
    const previous = parseLease(await $.fs.read(path))
    const expiresAt = previous?.expiresAt
    // launch excludes concurrent work, but a handoff can outlive its card.
    const handoff = app.handoff?.attempt
    const ours = previous?.owner === app.owner && !(handoff?.lease && handoff.attempt === previous.attempt)
    if (!ours && (Number.isFinite(expiresAt) ? expiresAt : stat.mtimeMs + leaseDuration) > now) return false
  }
  if (app.preparing !== attempt) return false
  const expiresAt = now + leaseDuration
  const result = await $.fs.write(path, leaseContent(app, attempt, expiresAt), { ifVersion: version })
  if (!result.isSet) return false
  const lease: NonNullable<Attempt['lease']> = { path, version: result.version, expiresAt }
  attempt.lease = lease
  if (app.preparing !== attempt) {
    await releaseLease($, attempt)
    return false
  }
  function schedule() {
    lease.timer = $.clock.after(5 * MINUTE, async () => {
      if (attempt.lease !== lease) return
      if (activeAttempt(app) !== attempt) return releaseLease($, attempt)
      const problem = await leaseProblem($, app, attempt, true)
      if (attempt.lease !== lease) return
      if (activeAttempt(app) !== attempt) return releaseLease($, attempt)
      if (!problem) return schedule()
      // Preserve the result of a call already in flight. A retry must still stop.
      if (app.pendingCompact?.running || attempt.clearing) lease.problem = problem
      else await stopLease($, app, job, problem)
    })
  }
  schedule()
  return true
}

async function leaseProblem($: EngineInterface, app: Stopover, attempt: Attempt, renew = false): Promise<LeaseProblem | undefined> {
  const lease = attempt.lease
  if (!lease) return attempt.unleased && activeAttempt(app) === attempt ? undefined : 'otherProcess'
  if (lease.problem) return lease.problem
  try {
    if (lease.renewing) return await lease.renewing
    for (let retry = false; ; retry = true) {
      if ((await $.fs.stat(lease.path)).version === lease.version) break
      const value = parseLease(await $.fs.read(lease.path))
      if (value?.owner === app.owner && value.attempt === attempt.attempt) break
      if (value !== undefined || retry) return 'otherProcess'
      // A renewal may have started between the first check and the read.
      const problem = await lease.renewing
      if (problem) return problem
    }
    const now = await $.clock.now()
    if (attempt.lease !== lease) return 'otherProcess'
    if (!renew && now + MINUTE < lease.expiresAt) return
    // A delayed timer and the final ownership check can wake up together.
    return lease.renewing ??= (async (): Promise<LeaseProblem | undefined> => {
      await undefined // Publish the promise before even a synchronous throw can clear it.
      try {
        const expiresAt = now + leaseDuration
        const result = await $.fs.write(lease.path, leaseContent(app, attempt, expiresAt), { ifVersion: lease.version })
        if (!result.isSet) return 'otherProcess'
        lease.version = result.version
        lease.expiresAt = expiresAt
      } catch (error) {
        debug($, 'lease renewal', error)
        return 'leaseError'
      } finally { lease.renewing = undefined }
    })()
  } catch (error) { debug($, 'lease check', error); return 'leaseError' }
}

function stopLease($: EngineInterface, app: Stopover, job: Job, problem: LeaseProblem) {
  const result = problem === 'leaseError' ? 'skipped:lease-error' : 'skipped:other-process'
  return stop($, app, job, result, messages[app.language][problem])
}

async function releaseLease($: EngineInterface, attempt: Attempt) {
  attempt.watch?.cancel()
  const lease = attempt.lease
  if (!lease) return
  attempt.lease = undefined
  lease.timer?.cancel()
  try {
    await lease.renewing
    const result = await $.fs.remove(lease.path, { ifVersion: lease.version })
    if (!result.isDeleted) debug($, 'lease release', 'version changed')
  } catch (error) { debug($, 'lease release', error) }
}

async function handoffFile($: EngineInterface, app: Stopover) {
  if (!app.config.handoffCards) return ''
  const path = app.config.handoffFile
  if (path) return path.startsWith('~') ? home($, path.slice(2)) : path
  const cwd = await $.session.cwd()
  const name = cwd.split(/[\\/]/).filter(Boolean).at(-1)?.replace(/[^A-Za-z0-9._-]/g, '-') || 'root'
  return storage($, 'notes/' + name + '-' + hashText(cwd).toString(16).padStart(8, '0') + '.md')
}

function hashText(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

async function transcriptPath($: EngineInterface) {
  try { return (await $.session.info()).transcriptPath ?? '' }
  catch (error) { debug($, 'transcript path', error); return '' }
}

async function sessionDirectory($: EngineInterface) {
  try { return await $.session.cwd() }
  catch { return '' }
}

async function snapshot($: EngineInterface, attempt: Attempt, transcript: string, messages?: EventMessages): Promise<Capture> {
  const { id } = attempt
  const suffix = attempt.kind === 'official' ? '' : '-manual'
  if (!transcript || !/^[\w-]+$/.test(id) || await $.session.id() !== id) throw Error('Transcript')
  const { size, kind, isLink } = await $.fs.stat(transcript)
  if (kind !== 'file' || isLink) throw Error('Invalid transcript')
  const length = Math.min(size, 4 * 1024 * 1024 - 64)
  const tail = await $.fs.read(transcript, { offset: size - length, length })
  // The engine can replace the transcript as soon as we forward the event.
  if (attempt.forwarded) throw Error('Late transcript read')
  const { cwd, root, directory } = messages ? await messages.ready
    : { cwd: await sessionDirectory($), root: await home($, '').catch(() => ''), directory: '' }
  const text = snapshotMarkdown(tail, cwd, size > length, root)
  const stamp = new Date(await $.clock.now()).toISOString().slice(0, 23).replace(/[-:]/g, '').replace('T', '-')
  const file = 'snapshots/' + id + '/' + stamp + suffix + '.md'
  const path = directory ? homePath(directory, 'stopover/' + file) : await storage($, file)
  return { path, transcript, text }
}

const day = 24 * 60 * MINUTE
const snapshotName = /^(?:\d{8}-\d{6}\.\d{3}(?:-manual)?|[a-z0-9]+-[a-z0-9]+-(?:fallback|pointer)|note-before-\d+)\.md$/

async function pruneLeases($: EngineInterface, app: Stopover, now: number) {
  const root = await storage($, 'leases')
  if (!await $.fs.exists(root) || (await $.fs.stat(root)).isLink) return
  const separator = root.includes('\\') ? '\\' : '/'
  for (const entry of await $.fs.list(root)) {
    if (entry.kind !== 'file' || entry.isLink || !/^[\w-]+\.json$/.test(entry.name)) continue
    const path = root + separator + entry.name
    try {
      const stat = await $.fs.stat(path)
      if (stat.kind !== 'file' || stat.isLink || !stat.version) continue
      const expiresAt = parseLease(await $.fs.read(path))?.expiresAt
      const expired = Number.isFinite(expiresAt) ? expiresAt : stat.mtimeMs
      if (expired < now - day && activeAttempt(app)?.lease?.path !== path && app.handoff?.attempt.lease?.path !== path) {
        const result = await $.fs.remove(path, { ifVersion: stat.version })
        if (!result.isDeleted) debug($, 'lease cleanup', 'version changed')
      }
    } catch (error) { debug($, 'lease cleanup', error) }
  }
}

async function pruneSnapshots($: EngineInterface, app: Stopover, saved: string) {
  const now = await $.clock.now()
  const root = await storage($, 'snapshots')
  const separator = root.includes('\\') ? '\\' : '/'
  const current = saved.slice(0, saved.lastIndexOf(separator))
  if ((await $.fs.stat(root)).isLink || (await $.fs.stat(current)).isLink) return
  const folders = [current]
  if (now >= (app.nextSweep ?? 0)) {
    for (const entry of await $.fs.list(root)) {
      if (entry.kind !== 'dir' || entry.isLink || !/^[\w-]+$/.test(entry.name)) continue
      const folder = root + separator + entry.name
      if (folder !== current) folders.push(folder)
    }
    app.nextSweep = now + day
    try { await pruneLeases($, app, now) }
    catch (error) { debug($, 'lease cleanup', error) }
  }
  let protectedPaths: Set<string> | undefined
  async function references() {
    const paths = new Set<string>()
    // A handoff can leave a reference in a different session than the snapshot owner.
    // Older transcripts predate the shared index.
    for (const folder of folders) {
      const id = folder.slice(folder.lastIndexOf(separator) + 1)
      for (const ref of reminderPaths((await getState($, id)).reminder)) paths.add(ref)
    }
    for (const key of await $.store.keys()) {
      if (key.startsWith('reminder:')) {
        const refs = await $.store.get(key)
        if (Array.isArray(refs)) for (const ref of refs) paths.add(ref)
      } else if (key.startsWith('handoff:')) {
        const pending = await $.store.get(key) as { expiresAt: number; path: string } | undefined
        if (!pending) continue
        if (pending.expiresAt >= now) paths.add(pending.path)
        else await $.store.delete(key)
      }
    }
    return paths
  }
  for (const folder of folders) {
    try {
      const files = (await $.fs.list(folder))
        .filter(f => f.kind === 'file' && !f.isLink && snapshotName.test(f.name))
        .sort((a, b) => b.mtimeMs - a.mtimeMs || Number(saved === folder + separator + b.name) -
          Number(saved === folder + separator + a.name))
      let count = 0
      const session = folder.slice(folder.lastIndexOf(separator) + 1)
      for (const file of files) {
        if (file.mtimeMs >= now - day) continue
        if (file.mtimeMs >= now - 14 * day && (file.name.startsWith('note-before-') || ++count <= 5)) continue
        const path = folder + separator + file.name
        protectedPaths ??= await references()
        const stat = await $.fs.stat(path)
        const ref = separator + 'snapshots' + separator + session + separator + file.name
        if (app.sweeping?.has(path) || app.sweeping?.has(ref) || app.handoff?.reminder.includes(path) ||
            [...app.pendingReminders, ...app.deliveringReminders].some(r => r.text.includes(ref)) ||
            protectedPaths.has(path) || protectedPaths.has(ref)) continue
        if (stat.kind === 'file' && !stat.isLink && stat.version !== undefined && stat.mtimeMs === file.mtimeMs) {
          const result = await $.fs.remove(path, { ifVersion: stat.version })
          if (!result.isDeleted) debug($, 'snapshot cleanup', 'version changed')
        }
      }
    } catch (error) { debug($, 'snapshot cleanup', error) }
  }
}

async function saveSnapshot($: EngineInterface, app: Stopover, { path, text }: Capture) {
  const result = await $.fs.write(path, text, { ifVersion: 0 })
  if (!result.isSet) throw Error('Snapshot conflict')
  await verifySnapshot($, app, path, text)
}

async function verifySnapshot($: EngineInterface, app: Stopover, path: string, text: string) {
  if (await $.fs.read(path) !== text) throw Error('Snapshot verification')
  if (app.sweeping) {
    app.sweeping.add(path)
    return
  }
  app.sweeping = new Set([path])
  void pruneSnapshots($, app, path)
    .catch(error => compactDebug($, 'snapshot cleanup', error))
    .finally(() => { app.sweeping = undefined })
}

function compactDebug($: EngineInterface, operation: string, error: unknown) {
  try { debug($, operation, error) }
  catch { /* A refused debug log must not interrupt the engine. */ }
}

type Backup = Capture & { backup: NonNullable<Attempt['backup']> }
type EventMessages = {
  ready: Promise<{ cwd: string; root: string; directory: string }>
  transcript: string
  save: () => Promise<Backup>
}

async function saveMessages($: EngineInterface, app: Stopover, recent: readonly SessionMessage[],
    transcript: string, path: string, cwd: string, root: string): Promise<Backup> {
  const rows: readonly SessionMessage[] = recent.slice(-32)
  const failed = new Set(rows.flatMap(row => (row.toolResults ?? []).filter(t => t.isError).map(t => t.tool_use_id)))
  const lines: string[] = []
  for (const row of rows) {
    const tools = (row.toolUses ?? []).filter(tool => !tool.isError && !failed.has(tool.tool_use_id))
    const content = [{ type: 'text', text: row.text }, ...tools.map(t =>
      ({ type: 'tool_use', id: t.tool_use_id, name: t.tool, input: t.input }))]
    lines.push(JSON.stringify({ type: row.role, message: { content } }))
    for (const tool of tools) {
      if (tool.text === undefined && tool.result === undefined) continue
      lines.push(JSON.stringify({ type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: tool.tool_use_id, content: tool.tool === 'TaskCreate' ? tool.text : '' },
      ] } }))
    }
  }
  const text = snapshotMarkdown(lines.join('\n'), cwd, true, root)
  const capture = { transcript, path, text }
  await saveSnapshot($, app, capture)
  return { ...capture, backup: 'messages' }
}

// Cache optional path information before forwarding. Never fetch live session data on timeout.
function eventMessages($: EngineInterface, app: Stopover, attempt: Attempt, messages: readonly SessionMessage[]): EventMessages {
  let root = ''
  let directory = ''
  let cwd = ''
  let saving: Promise<Backup> | undefined
  const homeReady = home($, '').then(value => { root = value }).catch(error => compactDebug($, 'snapshot home', error))
  const directoryReady = claudeDirectory($).then(value => { directory = value }).catch(error => compactDebug($, 'snapshot directory', error))
  const ready = Promise.all([
    homeReady,
    directoryReady,
    sessionDirectory($).then(value => { cwd = value }),
  ]).then(() => ({ cwd, root, directory }))
  return {
    ready, transcript: '',
    save() {
      // The directory can still arrive after forwarding. A stalled cwd must not block this backup.
      return saving ??= directoryReady.then(() => {
        if (!directory || !attempt.attempt || !/^[\w-]+$/.test(attempt.id)) throw Error('Snapshot path unavailable')
        const path = homePath(directory, 'stopover/snapshots/' + attempt.id + '/' + attempt.attempt + '-fallback.md')
        return saveMessages($, app, messages, this.transcript, path, cwd, root)
      })
    },
  }
}

async function backup($: EngineInterface, app: Stopover, attempt: Attempt, fallback = false, messages?: EventMessages): Promise<Backup> {
  const { id } = attempt
  const record = async (capture: Backup) => {
    if (attempt.kind !== 'official') {
      attempt.backup = capture.backup
      if (capture.backup !== 'transcript') await audit($, app, attempt, 'snapshot:' + (capture.backup === 'messages' ? 'fallback' : capture.backup))
    }
    return capture
  }
  const transcript = await transcriptPath($)
  if (messages && !attempt.forwarded) messages.transcript = transcript
  if (!fallback && !attempt.forwarded) {
    try {
      const capture = await snapshot($, attempt, transcript, messages)
      await saveSnapshot($, app, capture)
      return record({ ...capture, backup: 'transcript' })
    } catch (error) { debug($, 'snapshot', error) }
  }
  try {
    if (attempt.forwarded || !/^[\w-]+$/.test(id) || await $.session.id() !== id) throw Error('Session changed')
    if (messages) {
      await messages.ready
      if (attempt.forwarded) throw Error('Late session read')
      return record(await messages.save())
    }
    const recent = !attempt.forwarded && await $.session.messages({ last: 32 })
    if (attempt.forwarded || !Array.isArray(recent)) throw Error('Messages unavailable')
    const path = await storage($, 'snapshots/' + id + '/' + attempt.attempt + '-fallback.md')
    return record(await saveMessages($, app, recent, transcript, path, await sessionDirectory($), await home($, '').catch(() => '')))
  } catch (error) { debug($, 'snapshot fallback', error) }
  try {
    if (attempt.forwarded || !transcript || !/^[\w-]+$/.test(id) || await $.session.id() !== id) throw Error('Transcript')
    const { size, kind, isLink } = await $.fs.stat(transcript)
    if (attempt.forwarded) throw Error('Late transcript pointer')
    if (kind !== 'file' || isLink || !Number.isSafeInteger(size) || size <= 0) throw Error('Invalid transcript')
    const at = new Date(await $.clock.now()).toISOString()
    const text = '# Transcript pointer\n\nThe conversation before compaction is the first ' + size +
      ' bytes of the JSONL file below.\n\n' + transcript + '\n\nCaptured at ' + at + '\n'
    const path = await storage($, 'snapshots/' + id + '/' + attempt.attempt + '-pointer.md')
    const capture = { transcript, path, text, pointerBytes: size }
    await saveSnapshot($, app, capture)
    return record({ ...capture, backup: 'pointer' })
  } catch (error) {
    debug($, 'snapshot pointer', error)
    return record({ transcript, path: '', text: '', backup: 'none' })
  }
}

// clock.after never calls back on refusal. A rejected sleep ends the wait immediately.
async function within<T>($: EngineInterface, work: Promise<T>, ms = BACKUP_WAIT, name = ms === BACKUP_WAIT ? 'backup timer' : 'reminder read'): Promise<T | undefined | null> {
  let timer: AbortController | undefined
  try {
    timer = new AbortController()
    const timeout = $.clock.sleep(ms, { signal: timer.signal }).then(() => undefined)
    return await Promise.race([work, timeout])
  } catch (error) {
    compactDebug($, name, error)
    return null
  } finally { timer?.abort() }
}

async function attemptId($: EngineInterface) {
  return (await $.clock.now()).toString(36) + '-' + Math.random().toString(36).slice(2, 8)
}

async function audit($: EngineInterface, app: Stopover, a: Attempt, result: string, r?: SessionCompacted) {
  try {
    const path = await storage($, 'log.jsonl')
    a.attempt ??= await attemptId($)
    const line = JSON.stringify({
      attempt: a.attempt, card: a.card, backup: a.backup,
      at: new Date(await $.clock.now()).toISOString(), session: a.id, kind: a.kind, trigger: a.trigger, result,
      tokensBefore: r?.tokensBefore ?? a.tokensBefore ?? null, tokensAfter: r?.tokensAfter ?? null, error: a.error,
    })
    await writeLog($, app, path, rows => [...rows.slice(-1999), line])
    return a.attempt
  } catch (error) { debug($, 'Günlük', error) }
}

async function writeLog($: EngineInterface, app: Stopover, path: string, edit: (rows: string[]) => string[] | undefined) {
  for (let i = 0; i < 5; i++) {
    const exists = await $.fs.exists(path)
    const version = exists ? (await $.fs.stat(path)).version : 0
    if (version === undefined) throw Error('Missing log version')
    const previous = exists ? (await $.fs.read(path)).split('\n').filter(Boolean) : []
    const rows = edit(previous)
    if (!rows) return
    const written = await $.fs.write(path, rows.join('\n') + '\n', { ifVersion: version })
    if (written.isSet) {
      app.recent = undefined
      return
    }
  }
  throw Error('Log version conflict')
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
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (typeof row?.result !== 'string') continue
      const result = String(row.result).replace(/[\r\n]/g, ' ').slice(0, 100)
      if (result === 'started') continue
      const label = row.card === 'snapshot' && result === 'compacted:summarizer'
        ? t.compacted : (brief ? t.brief : t.event)(row.kind, result)
      if (brief && !label) continue
      const date = new Date(row.at)
      const time = date.toTimeString().slice(0, 5)
      const day = brief ? '' : [date.getDate(), date.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('.') + ' '
      const after = row.contextAfter ?? row.tokensAfter
      const counts = typeof row.tokensBefore === 'number' && typeof after === 'number'
        ? ' ' + (brief ? round : tokens)(row.tokensBefore) + ' → ' + (brief ? round : tokens)(after) : ''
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
    const { breakdown, window } = (await $.session.usage({ breakdown: 'summary' })).context
    if (breakdown) {
      // Older hosts may omit row IDs, making messages indistinguishable from the base.
      const used = breakdown.categories?.filter(row => row.kind === 'used') ?? []
      const base = used.length && (used.some(row => row.id === 'messages') || used.every(row => row.id))
        ? used.reduce((sum, row) => sum + (row.id === 'messages' ? 0 : row.tokens), 0) : undefined
      return { window: breakdown.rawMaxTokens || window, model: breakdown.model, base,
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

async function checkRoom($: EngineInterface, app: Stopover, id: string, u: SessionUsage, engine: EngineLimits | undefined,
    state: StopoverSession) {
  if (state.noRoomWarned || state.awaitingContext || !app.config.autoThreshold ||
      (state.firstContext === undefined && state.compactContext === undefined && engine?.base === undefined) ||
      Number.isFinite(threshold(u, app.config, engine, state.lastCompactAfter, state))) return
  let warn = false
  await change($, id, s => {
    warn = !s.noRoomWarned
    return { ...s, noRoomWarned: true }
  })
  if (warn) $.ui.toast(messages[app.language].noRoom(tokens(contextBase(state, engine))))
}

async function current($: EngineInterface, app: Stopover, id: string, generation: number) {
  return await $.session.id() === id && generation === app.generation
}

async function measure($: EngineInterface, app: Stopover, id: string, drawing = false) {
  const generation = app.generation
  let context = await getState($, id)
  const u = await $.session.usage()
  const now = await $.clock.now()
  const cached = app.engine
  const engine = cached?.id === id && now < cached.expiresAt
    ? await cached.limits : await refreshEngine($, app, id, now)
  if (!drawing && u.context.tokens !== undefined && !context.afterCompact &&
      ((context.firstContext === undefined && engine?.base !== undefined) || context.awaitingContext || context.contextUpdates?.length) &&
      await current($, app, id, generation)) {
    await within($, observeContext($, app, id, u, context.pendingContext, undefined, 0), BACKUP_WAIT, 'context')
    context = await getState($, id)
  }
  if (!drawing && await current($, app, id, generation)) await checkRoom($, app, id, u, engine, context)
  return { u, now, engine, last: context.lastCompactAfter, context }
}

function busy(app: Stopover) {
  return !!(app.preparing || app.card || app.pendingCompact || app.queued || app.reminderReady)
}

function cancelAutoTimers(app: Stopover) {
  app.autoTimer?.cancel()
  app.autoTimer = undefined
  app.idleTimer?.cancel()
  app.idleTimer = undefined
  app.lookTimer?.cancel()
  app.lookTimer = undefined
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
  if (app.pendingCompact?.retry && result === 'skipped:edit') return
  if (app.pendingCompact?.running && ['skipped:edit', 'skipped:user-turn'].includes(result)) {
    app.pendingCompact.cancelled = result
    return
  }
  if (app.handoff?.waiting && result !== 'skipped:session-changed') keepHandoff = true
  const waitingAtLimit = !!app.autoTimer
  const attempt = activeAttempt(app)
  const card = app.card
  if (!keepHandoff) {
    app.handoff?.timer.cancel()
    app.handoff = undefined
  }
  const awaitingClear = keepHandoff && app.handoff?.attempt === attempt
  const watched = app.config.mode === 'auto' && result !== 'skipped:session-changed' && !!(attempt || waitingAtLimit || app.lookTimer)
  const armed = resetWork(app)
  // This ended every timer. A prompt can still be dropped, and a host call below can fail or never settle.
  const watchedId = watched ? attempt?.id ?? await $.session.id().catch(() => undefined) : undefined
  const settled = watchedId ? look($, app, watchedId, app.generation, GUARD) : () => {}
  if (armed) await disarm($)
  if (card) await removePlaceholder($, card)
  if (attempt) await releaseLease($, attempt)
  let attempts: number | undefined
  const automatic = attempt ? attempt.kind === 'auto-compact' : waitingAtLimit && ['skipped:edit', 'skipped:user-turn'].includes(result)
  if (attempt && !awaitingClear) {
    await (attempt.started ??= audit($, app, attempt, 'started').then(() => undefined))
    await audit($, app, attempt, result)
  }
  if (automatic && !awaitingClear) {
    attempts = await retryAuto($, app, attempt ?? { id: await $.session.id(), trigger: 'limit', kind: 'auto-compact' }, result)
  }
  if (automatic || retryKind(result) !== 'input') settled()
  return attempts
}

// Records what Auto does next and returns the failed attempts of this crossing.
async function rememberRetry($: EngineInterface, app: Stopover, attempt: Attempt, result: string) {
  const { id, trigger } = attempt
  const base = retryKind(result)
  // A note turn was spent even though the summary was never asked for.
  const kind = base === 'wait' && attempt.turnStarted ? 'backoff' : base
  if (kind === 'done' || kind === 'engine' || !trigger || await $.session.id() !== id) return
  const now = await $.clock.now()
  let alerted = false
  const state = await change($, id, s => {
    alerted = !!autoAlert(app.config, s, app.language)
    const { attempts: failed = 0, nextAt: planned = null, last } = s.auto ?? {}
    const attempts = failed + (kind === 'backoff' ? 1 : 0)
    const repeated = !!last && retryKind(last.slice(last.indexOf(':') + 1)) === kind
    // A busy conversation must not keep moving the next attempt away.
    const nextAt = kind === 'answer' ? null : kind === 'input' && planned !== null && planned > now ? planned
      : Math.max(planned ?? 0, now + retryDelay(kind, attempts, repeated))
    return { ...s, cardInterruptedAt: kind === 'input' && attempt.turnStarted ? now : s.cardInterruptedAt,
      auto: { noBackupNotified: s.auto?.noBackupNotified, attempts, nextAt, last: trigger + ':' + result,
        // Typing or an unrelated turn does not make a failing summary any better.
        waits: kind === 'backoff' ? retriesSpent(attempts, attempt.turnStarted) : kind !== 'answer' && s.auto?.waits } }
  })
  if (!alerted && autoAlert(app.config, state, app.language)) app.dismissed = undefined
  const attempts = state.auto?.attempts ?? 0
  if (kind === 'backoff' && attempts === 3) $.ui.toast(messages[app.language].gaveUp)
  return attempts
}

async function retryAuto($: EngineInterface, app: Stopover, attempt: Attempt, result: string) {
  const { generation } = app
  const attempts = await rememberRetry($, app, attempt, result)
  if (attempts === undefined || retryKind(result) === 'answer') return attempts
  if (['skipped:user-turn', 'skipped:edit', 'skipped:replaced'].includes(result)) {
    // The end of the person's turn, or an emptied prompt box, comes first as a rule. A dropped prompt or a local command brings neither.
    const nextAt = (await getState($, attempt.id)).auto?.nextAt ?? 0
    recheck($, app, attempt.id, generation, Math.max(0, nextAt - await $.clock.now()))
  } else await scheduleAuto($, app, attempt.id, app.generation)
  return attempts
}

// One line for each new reason, so a crossing that is not compacted never goes unrecorded.
async function defer($: EngineInterface, app: Stopover, id: string, tokensBefore: number | undefined, reason: string, error?: unknown) {
  if (app.deferred === reason) return
  app.deferred = reason
  await audit($, app, { id, kind: 'auto-compact', trigger: 'limit', tokensBefore,
    ...(error === undefined ? {} : { error: errorSummary(error) }) }, 'deferred:' + reason)
}

const GUARD = 7 * MINUTE

// Look again later. The next look is set before the work starts, so a call that fails or never settles cannot end the watch.
function look($: EngineInterface, app: Stopover, id: string, generation: number, delay: number, turnId?: string, ended?: TurnEnd) {
  const timer = $.clock.after(delay, async () => {
    if (app.lookTimer !== timer || generation !== app.generation) return
    const settled = look($, app, id, generation, GUARD, turnId, ended)
    try { if (await $.session.id() === id) await scheduleAuto($, app, id, generation, turnId, ended) }
    catch (error) { return debug($, 'auto-compact', error) }
    settled()
  })
  app.lookTimer?.cancel()
  app.lookTimer = timer
  return () => {
    timer.cancel()
    if (app.lookTimer === timer) app.lookTimer = undefined
  }
}

function recheck($: EngineInterface, app: Stopover, id: string, generation: number, delay: number, turnId?: string, ended?: TurnEnd) {
  if (app.config.mode !== 'auto' || generation !== app.generation) return
  cancelAutoTimers(app)
  look($, app, id, generation, delay, turnId, ended)
}

// A successful /clear can change the session before classic.SessionStart arrives.
function resetWork(app: Stopover) {
  const armed = app.card?.relay || app.pendingCompact?.card.relay
  app.generation++
  cancelAutoTimers(app)
  app.queued?.timer.cancel()
  app.queued = undefined
  app.pendingCompact?.retry?.timer?.cancel()
  app.pendingCompact = undefined
  app.preparing = undefined
  if (app.card?.turnId) app.interrupted = app.card.turnId
  app.card = undefined
  return armed
}

async function refresh($: EngineInterface) {
  await update($, tick, n => n + 1)
}

async function stop($: EngineInterface, app: Stopover, job: Job, result: string, message: string, error?: unknown) {
  if (job.generation !== app.generation) return message
  const attempt = activeAttempt(app)
  if (error !== undefined && attempt) attempt.error = errorSummary(error)
  const hold = hostHold(error)
  if (hold) {
    result = hold === 'stopped' ? 'skipped:stopped' : 'skipped:host-wait'
    message = messages[app.language][hold === 'stopped' ? 'stopped' : 'hostWait']
  }
  if ((result.startsWith('failed:card') || result === 'failed:note') && app.freshCard?.turnId === app.card?.turnId) app.freshCard = undefined
  const attempts = await cancel($, app, result)
  if (result === 'skipped:other-process' || result === 'skipped:lease-error') {
    const key = result === 'skipped:other-process' ? 'conflictId' : 'leaseErrorId'
    if (!job.auto || app[key] !== job.id) $.ui.toast(message)
    app[key] = job.id
  } else if (!job.auto || (result === 'skipped:compact' && attempts === 1)) $.ui.toast(message)
  await refresh($)
  // A button or command that failed leaves the crossing to Auto again.
  if (!job.auto && !busy(app)) recheck($, app, job.id, app.generation, MINUTE)
  return message
}

async function sessionInfo($: EngineInterface) {
  try { return await $.session.info() }
  catch (error) { debug($, 'status', error) }
}

// A background agent keeps the session busy after the main turn has ended. It survives a compaction.
function mainStatus(app: Stopover, job: Job, status: SessionState['status'] | undefined) {
  return status === 'busy' && (job.auto || job.waitedBusy) && app.mainTurn === 'ended' ? 'idle' : status
}

async function runningAgents($: EngineInterface) {
  try { return (await $.agent.list()).filter(a => a.status === 'running' || a.status === 'waiting') }
  catch (error) { debug($, 'agents', error); return [] }
}

async function blocked($: EngineInterface, app: Stopover, job: Job, command = false, desktop = false) {
  const t = messages[app.language]
  if (job.kind === 'handoff' && await shellCount($, job.id)) return t.background
  if (app.tools.size) return t.busy
  if (!command) {
    const info = await sessionInfo($)
    const status = mainStatus(app, job, info?.state?.status)
    if (status !== 'idle' && !(status === undefined && (desktop || (!info && job.kind === 'manual')))) return t.busy
  }
  if ((await $.prompt.read()).text !== '') return t.draft
  if (await $.session.id() !== job.id || app.generation !== job.generation) return t.cancelled
}

function idleMinimum(s: StopoverSession, limit: number, engine?: EngineLimits) {
  const base = contextBase(s, engine)
  return Math.max(IDLE_MIN, base + (limit - base) / 2)
}

function belowCrossing(s: StopoverSession, count: number, limit: number, engine?: EngineLimits) {
  return count < (s.auto?.last?.startsWith('idle:') ? idleMinimum(s, limit, engine) : limit)
}

function autoCacheReady(app: Stopover, id: string, u: SessionUsage, now: number) {
  return (app.answeredId === id || u.promptCache?.isWarm === true) && !coldCache(u, now)
}

type TurnEnd = 'answer' | 'error' | 'aborted'

// The guard outlives an evaluation that fails or never settles.
async function scheduleAuto($: EngineInterface, app: Stopover, id: string, generation: number, turnId?: string, ended?: TurnEnd) {
  if (generation !== app.generation) return
  const settled = app.config.mode === 'auto' ? look($, app, id, generation, GUARD, turnId, ended) : () => {}
  await evaluateAuto($, app, id, generation, turnId, ended)
  settled()
}

// While the context is past the limit, every way out of here leaves a timer or waits for an event that calls it again.
async function evaluateAuto($: EngineInterface, app: Stopover, id: string, generation: number, turnId?: string, ended?: TurnEnd) {
  const { u, engine, last, now, context } = await measure($, app, id)
  const count = u.context.tokens
  const limit = threshold(u, app.config, engine, last, context)
  let state = await getState($, id)
  if (generation !== app.generation) return
  if (busy(app)) {
    // Other work reports its own result. A reminder write does not, so look again.
    if (!activeAttempt(app)) recheck($, app, id, generation, 5000, turnId, ended)
    return
  }
  // The next answer measures a compacted conversation.
  if (state.awaitingContext) return
  if (count === undefined) {
    if (ended) recheck($, app, id, generation, 5 * MINUTE, turnId, ended)
    return
  }
  if (count < limit) app.deferred = undefined
  if (state.auto && belowCrossing(state, count, limit, engine)) {
    state = await change($, id, s => ({ ...s, auto: null, cardInterruptedAt: undefined }))
  }
  // The running turn schedules when it ends.
  if (generation !== app.generation || busy(app) || app.config.mode !== 'auto' || app.mainTurn === 'running') return
  cancelAutoTimers(app)
  if (!Number.isFinite(limit)) return
  const idle = count < limit
  if (idle && count < idleMinimum(state, limit, engine)) return
  if (!autoCacheReady(app, id, u, now)) {
    if (!idle) await waitForAnswer($, app, id, count)
    return
  }
  if (waitsForAnswer(state.auto) && (!ended || ended === 'aborted') && (idle || !state.auto!.last!.startsWith('idle:'))) return
  if (ended === 'aborted' && !idle && state.auto?.nextAt == null) {
    // Claude Code refuses plugin requests after a Stop, so do not spend an attempt on it.
    await rememberRetry($, app, { id, kind: 'auto-compact', trigger: 'limit' }, 'skipped:stopped')
    await defer($, app, id, count, 'stopped')
    return refresh($)
  }
  const job: Job = { id, generation, kind: 'manual', auto: { trigger: idle ? 'idle' : 'limit', turnId } }
  const key = idle ? 'idleTimer' : 'autoTimer'
  function arm(delay: number) {
    const timer = $.clock.after(delay, async () => {
      const valid = () => app[key] === timer && generation === app.generation && app.config.mode === 'auto' && !busy(app)
      // The wait goes on for as long as the cache is warm. Checking costs no request.
      const later = async (tokensBefore: number | undefined, reason: string, wait = 5 * MINUTE, error?: unknown) => {
        if (!valid()) return
        if (!idle) await defer($, app, id, tokensBefore, reason, error)
        if (valid()) arm(wait)
      }
      const settled = look($, app, id, generation, GUARD, turnId)
      try {
        if (!valid() || await $.session.id() !== id) return
        const engine = await refreshEngine($, app, id)
        const u = await $.session.usage()
        const count = u.context.tokens
        const state = await getState($, id)
        const limit = threshold(u, app.config, engine, state.lastCompactAfter, state)
        if (!valid() || state.awaitingContext) return
        if (count === undefined) return await later(count, 'no-measurement')
        if (state.auto && belowCrossing(state, count, limit, engine)) {
          await change($, id, s => ({ ...s, auto: null, cardInterruptedAt: undefined }))
        }
        if (!Number.isFinite(limit)) return checkRoom($, app, id, u, engine, state)
        if (engine?.engineAt !== undefined && limit > engine.engineAt) {
          // Claude Code acts first here, at the next request.
          return idle ? undefined : await later(count, 'engine-first')
        }
        if (idle !== (count < limit)) {
          if (valid()) await scheduleAuto($, app, id, generation, turnId)
          return
        }
        if (idle && count < idleMinimum(state, limit, engine)) return
        const reason = await blocked($, app, job)
        if (!valid() || reason === messages[app.language].cancelled) return
        if (!autoCacheReady(app, id, u, await $.clock.now())) return idle ? undefined : await waitForAnswer($, app, id, count)
        if (!valid()) return
        if (reason) return await later(count, reason === messages[app.language].draft ? 'draft' : 'busy')
        if (app.engineCompactions.size) return await later(count, 'engine-compacting', MINUTE)
        app[key] = undefined
        settled()
        await launch($, app, job)
      } catch (error) {
        debug($, 'auto-compact', error)
        if (valid()) await later(undefined, 'error', 5 * MINUTE, error).catch(() => arm(5 * MINUTE))
      } finally {
        settled()
        if (app[key] === timer) app[key] = undefined
      }
    })
    app[key] = timer
  }
  const retry = state.auto?.nextAt
  const cooldown = state.cardInterruptedAt === undefined ? 0 : state.cardInterruptedAt + 10 * MINUTE - now
  // A reload can happen partway through the idle interval.
  const ttl = (u.promptCache?.ttl === '5m' ? 5 : 60) * MINUTE
  const lastResponse = (u.promptCache?.expiresAt ?? now + ttl) - ttl
  const idleWait = idle ? lastResponse + IDLE_NOTE_DELAY - now : 0
  // An API error often lasts longer than a moment.
  const first = idle ? 0 : ended === 'error' ? MINUTE : 3000
  arm(Math.max(0, cooldown, idleWait, retry != null ? retry - now : first))
}

// A cold cache makes the summary as expensive as the next turn. That turn warms it again.
async function waitForAnswer($: EngineInterface, app: Stopover, id: string, count: number) {
  await change($, id, s => s.auto?.nextAt == null ? s : { ...s, auto: { ...s.auto, nextAt: null } })
  await defer($, app, id, count, 'cold-cache')
}

// The turn waits for this, so a slow host call must not hold it. The next step tries again.
const IN_TURN_WAIT = 3000

function stepEnded({ step, config, inTurn, engineCompactions }: Stopover) {
  return !!step?.total && step.done >= step.total && config.mode === 'auto' && !inTurn && !engineCompactions.size
}

// Claude Code compacts between two steps of a running turn when the context is past its own limit. The turn, its tasks and its
// agents go on. Lower that limit for this process only, for the moment between the last tool result and the next request.
async function compactInTurn($: EngineInterface, app: Stopover, step: NonNullable<Stopover['step']>) {
  if (busy(app)) return
  step.total = undefined // Once for each step.
  const { generation } = app
  const id = await $.session.id()
  const { u, now, engine, last, context } = await measure($, app, id)
  const count = u.context.tokens
  const limit = threshold(u, app.config, engine, last, context)
  if (count === undefined || context.awaitingContext || !(count >= limit) ||
      (engine?.engineAt !== undefined && limit > engine.engineAt)) return
  const { auto } = context
  // Only failures hold this back. Someone typing earlier does not matter while Claude works.
  if (auto?.waits || (auto?.attempts && auto.nextAt !== null && now < auto.nextAt)) return
  const reason = app.config.handoffCards ? 'turn-cards' : engine?.engineAt === undefined ? 'turn-engine-off'
    : (await $.prompt.read()).text !== '' ? 'draft' : undefined
  if (reason) return defer($, app, id, count, reason)
  const attempt: Attempt = { id, kind: 'auto-compact', trigger: 'limit', tokensBefore: count, limit, attempt: await attemptId($) }
  // A limit that could not be put back yet is not the person's own.
  const previous = app.lowered ? app.lowered.previous : await $.env.get('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')
  if (generation !== app.generation || app.step !== step || busy(app)) return
  const lowered = app.lowered = { previous }
  const { deny } = await $.env.set('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', String(compactPercent(count, engine!.window)))
  if (app.lowered !== lowered) {
    // The turn went on without waiting and the limit is no longer ours.
    await $.env.set('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', previous)
    return
  }
  if (deny !== undefined) {
    app.lowered = undefined
    return defer($, app, id, count, 'turn-denied', deny)
  }
  app.inTurn = attempt
  app.deferred = undefined
  attempt.started = audit($, app, attempt, 'started').then(() => undefined)
}

async function restoreLimit($: EngineInterface, app: Stopover) {
  const { lowered } = app
  if (!lowered) return
  try {
    await $.env.set('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', lowered.previous)
    if (app.lowered === lowered) app.lowered = undefined
  } catch (error) { compactDebug($, 'restore limit', error) } // The next step tries again.
}

async function failInTurn($: EngineInterface, app: Stopover, attempt: Attempt, result: string, error?: unknown) {
  try {
    if (error !== undefined) attempt.error = errorSummary(error)
    await attempt.started
    await audit($, app, attempt, result)
    await rememberRetry($, app, attempt, result)
  } catch (error) { compactDebug($, 'in-turn result', error) }
}

async function manual($: EngineInterface, app: Stopover, kind: Job['kind'], focus?: string, button = false) {
  const t = messages[app.language]
  if (!app.config.handoffCards && kind !== 'manual') return t.cardsDisabled
  if (app.engineCompactions.size || busy(app)) return t.busy
  await cancel($, app, 'skipped:replaced')
  const generation = app.generation
  const id = await $.session.id()
  const action = kind === 'manual' ? 'compact' : kind
  const consent = button ? t[action] : '/stopover-' + action
  return launch($, app, { generation, id, kind, focus }, consent)
}

async function rememberVerified($: EngineInterface, card: Card, key: string) {
  const state = await change($, card.id, s => ({ ...s, lastVerifiedKey: key, cardKeys: [...new Set([...s.cardKeys, key])] }))
  card.keys = orderedKeys(card.id, state)
}

// A host call that never settles would otherwise hold Auto for the rest of the session.
function watch($: EngineInterface, app: Stopover, job: Job, attempt: Attempt, delay: number) {
  attempt.watch = $.clock.after(delay, async () => {
    if (activeAttempt(app) !== attempt) return
    // A note turn may run for long. It reports its own end.
    if (app.card?.turnId) return watch($, app, job, attempt, 15 * MINUTE)
    if (app.preparing !== attempt && delay < 15 * MINUTE) return watch($, app, job, attempt, 15 * MINUTE)
    await stop($, app, job, 'failed:timeout', messages[app.language].failed, 'No answer from Claude Code')
  })
}

async function launch($: EngineInterface, app: Stopover, job: Job, consent?: string) {
  const t = messages[app.language]
  if (job.generation !== app.generation || app.engineCompactions.size || busy(app)) return t.cancelled
  const { id, kind, focus } = job
  // Only a button press or a typed command supplies consent.
  const automatic = consent === undefined ? job.auto : undefined
  const attempt: Attempt = { id, kind: automatic ? 'auto-compact' : kind, trigger: automatic?.trigger }
  app.preparing = attempt
  if (app.config.mode === 'auto') watch($, app, job, attempt, 2 * MINUTE)
  try {
    const { u, now: requestedAt, engine, last, context } = await measure($, app, id)
    if (app.preparing !== attempt) return t.cancelled
    attempt.tokensBefore = u.context.tokens
    attempt.limit = threshold(u, app.config, engine, last, context)
    if (automatic && (context.awaitingContext || !autoCacheReady(app, id, u, requestedAt) || !Number.isFinite(attempt.limit))) {
      app.preparing = undefined
      attempt.watch?.cancel()
      await scheduleAuto($, app, id, app.generation, automatic.turnId)
      return t.cancelled
    }
    app.deferred = undefined
    attempt.started = audit($, app, attempt, 'started').then(() => undefined)
    await attempt.started
    if (!/^[\w-]+$/.test(id)) throw Error('Session ID')
    try {
      if (!await acquireLease($, app, job, attempt)) return stopLease($, app, job, 'otherProcess')
      app.leaseErrorId = undefined
    } catch (error) {
      debug($, 'lease acquisition', error)
      if (app.preparing !== attempt) return t.cancelled
      if (automatic) return stopLease($, app, job, 'leaseError')
      attempt.unleased = true
    }
    app.conflictId = undefined
    const reason = await blocked($, app, job, consent?.startsWith('/'))
    if (reason) return stop($, app, job, 'skipped:blocked', reason)
    if (kind === 'manual') attempt.capture = await backup($, app, attempt)
    if (app.preparing !== attempt) return t.cancelled
    if (app.engineCompactions.size) {
      // Release this job without interrupting the engine.
      app.preparing = undefined
      await releaseLease($, attempt)
      await audit($, app, attempt, 'skipped:engine-compacted')
      return t.cancelled
    }
    const path = await handoffFile($, app).catch(() => '')
    const state = await getState($, id)
    const instruction = app.config.handoffCards ? cardPrompt(path, id, u.context.tokens, attempt.limit, kind, requestedAt, focus) : ''
    const text = automatic ? (automatic.trigger === 'idle' ? t.idleCompacting : t.autoCompacting)
      : kind === 'note' ? t.writing : kind === 'handoff' ? t.closing : t.card
    const card: Card = { ...job, attempt, path, before: '', beforeKeys: new Set(), instruction, text,
      keys: orderedKeys(id, state), observed: [], others: new Set(),
      inline: false, relay: false, injected: false }
    if (app.preparing !== attempt) return t.cancelled
    if (app.reminderReady) return stop($, app, job, 'skipped:blocked', t.busy)
    app.preparing = undefined
    app.card = card
    if (!app.config.handoffCards) {
      attempt.card = 'snapshot'
      // The host can keep the current turn busy until the command returns.
      $.clock.after(0, () => readyCard($, app, card, ''))
      return t.compact
    }
    const fresh = app.freshCard
    const window = engine?.window ?? u.context.window
    if (kind === 'manual' && (!automatic || attempt.capture?.path) && window > 0 && (u.context.tokens ?? 0) >= window * 0.95) {
      await audit($, app, attempt, 'card:skipped-full')
      $.clock.after(0, () => afterCard($, app, card, undefined, 'full'))
      return t.compact
    }
    if (automatic?.turnId && fresh?.id === id && fresh.turnId === automatic.turnId && fresh.path === path) {
      await audit($, app, attempt, 'card:reused')
      if (app.card !== card) return t.cancelled
      attempt.card = 'verified'
      card.reusedKey = fresh.key
      await compactCard($, app, card, fresh.block)
      return
    }
    if (automatic && !attempt.capture?.path) {
      const text = path ? await $.fs.read(path).catch(() => '') : ''
      attempt.card = verifyCard(text, card.keys, []).tier
      await skipNoBackup($, app, card)
      return
    }
    if (kind === 'handoff' && coldCache(u, requestedAt) && fresh?.id === id && fresh.path === path) {
      const key = fresh.key
      const current = key && sessionCard(await $.fs.read(path).catch(() => ''), key)
      if (app.card !== card) return t.cancelled
      if (current && sameNote(current.block, fresh.block)) {
        attempt.card = 'verified'
        await rememberVerified($, card, key)
        await audit($, app, attempt, 'card:reused')
        // Run outside the command hook, which can hold the current turn open.
        $.clock.after(0, () => clear($, app, card, current.block, requestedAt, 0))
        return t.reused
      }
    }
    return await submitCard($, app, card, consent)
  } catch (error) {
    debug($, 'launch', error)
    return stop($, app, job, 'failed:preparation', t.failed, error)
  }
}

async function removePlaceholder($: EngineInterface, card: Card) {
  const ifVersion = card.placeholderVersion
  if (ifVersion === undefined) return
  card.placeholderVersion = undefined
  try { await $.fs.remove(card.path, { ifVersion }) }
  catch (error) { debug($, 'placeholder cleanup', error) }
}

async function prepareNote($: EngineInterface, app: Stopover, card: Card) {
  const { path } = card
  if (!path) throw Error('Note path unavailable')
  const placeholder = cardPlaceholder(card.id, await $.clock.now())
  for (let i = 0; i < 4; i++) {
    if (await $.fs.exists(path)) return $.fs.read(path)
    if (await $.fs.exists(path.replace(/[^\\/]+$/, '.$&.icloud'))) throw Error('iCloud')
    if (app.card !== card) throw Error('Note preparation cancelled')
    const result = await $.fs.write(path, placeholder, { ifVersion: 0 })
    if (!result.isSet) continue
    card.placeholderVersion = result.version
    if (app.card !== card) await removePlaceholder($, card)
    return placeholder
  }
  throw Error('Note version conflict')
}

async function submitCard($: EngineInterface, app: Stopover, card: Card, consent?: string) {
  const t = messages[app.language]
  let problem: unknown
  try {
    const reason = await blocked($, app, card, consent?.startsWith('/'))
    if (reason || app.card !== card) return stop($, app, card, 'skipped:blocked', reason ?? t.cancelled)
    if (!card.inline) {
      try {
        card.before = await prepareNote($, app, card)
        card.beforeKeys = new Set(sections(card.before).map(p => p.key))
      } catch (error) {
        debug($, 'read note', error)
        $.clock.after(0, () => afterCard($, app, card, undefined, 'unreadable'))
        return
      }
      if (app.card !== card) return t.cancelled
      // The host only allows $.noun.method() calls, so the call itself checks availability.
      card.relay = true
      try {
        await $.stopoverRelay.armPrompt({ text: card.text, context: card.instruction })
      } catch { card.relay = false }
      if (app.card !== card) return t.cancelled
    }
    if (card.auto) {
      const latest = await $.session.usage()
      if (!autoCacheReady(app, card.id, latest, await $.clock.now())) return stop($, app, card, 'skipped:cold-cache', t.cancelled)
    }
    const lost = await leaseProblem($, app, card.attempt)
    if (lost) return stopLease($, app, card, lost)
    // The host can compact after accepting the prompt but before submit resolves.
    if (card.cancelled || app.card !== card) return t.cancelled
    card.submitted = true
    const result = await $.prompt.submit({ text: card.text, consent })
    card.submitted = result.drop === undefined
    if (result.drop === undefined) {
      if (!card.inline) {
        const status = card.relay ? await relayStatus($) : undefined
        card.injected = status?.injected ?? (result.context?.includes(card.instruction) === true)
      }
      return t.queued
    }
    problem = result.drop
  } catch (error) {
    card.submitted = false
    if (consent && String(error).includes('it would wait on the turn this hook is holding')) {
      $.clock.after(0, async () => { await submitCard($, app, card) })
      return t.queued
    }
    debug($, 'submit', error)
    problem = error
  }
  return stop($, app, card, 'failed:card-submit', t.submitFailed, problem)
}

async function afterCard($: EngineInterface, app: Stopover, card: Card, heading?: string,
    problem?: 'unreadable' | 'incomplete' | 'full') {
  if (app.card !== card) return
  const { id, path, attempt, kind } = card
  const t = messages[app.language]
  try {
    if (await $.session.id() !== id) return void await stop($, app, card, 'skipped:session-changed', t.cancelled)
    if (!problem && !card.injected && !card.inline && card.relay) {
      card.injected = (await relayStatus($))?.injected === true
      if (!card.injected) await disarm($)
    }
    let text = ''
    if (problem !== 'unreadable') {
      try { if (path && await $.fs.exists(path)) text = await $.fs.read(path) }
      catch (error) { debug($, 'verify', error); problem = 'unreadable' }
    }
    if (app.card !== card) return
    const evidence = kind === 'handoff' && (!heading || problem) ? [] : card.observed
    const { section, tier } = verifyCard(text, card.keys, evidence, heading)
    if (!problem && !card.injected && !card.inline && tier !== 'verified') {
      card.submitted = false
      card.inline = true
      card.turnId = undefined
      card.text += ' ' + card.instruction.replace(/[\r\n]+/g, ' ')
      await audit($, app, attempt, 'card:inline')
      await submitCard($, app, card)
      return
    }
    if (tier !== 'verified') await removePlaceholder($, card)
    if (app.card !== card) return
    attempt.card = tier
    if (section) {
      const key = section.key
      if (tier === 'verified' && !(kind === 'note' && problem)) await rememberVerified($, card, key)
      if (tier === 'previous') await audit($, app, attempt, 'card:unchanged')
      if (mismatch(section.block, attempt.tokensBefore)) await audit($, app, attempt, 'card:numbers-mismatch')
    }
    if (app.card !== card) return
    if (kind === 'note') {
      if (!section || problem) {
        const reason = problem === 'unreadable' ? t.unreadable : problem === 'incomplete' ? t.incomplete : t.missing
        return void await stop($, app, card, 'failed:note', t.noteError(reason))
      }
      if (tier === 'verified' && card.turnId) {
        app.freshCard = { id, path, turnId: card.turnId, key: section.key, block: section.block }
      }
      app.card = undefined
      await releaseLease($, attempt)
      await audit($, app, attempt, tier === 'verified' ? 'saved:note' : 'saved:unchanged')
      $.ui.toast(tier === 'verified' ? t.saved : t.unchanged)
      await refresh($)
      recheck($, app, id, app.generation, MINUTE, card.turnId)
      return
    }
    if (kind === 'handoff' && (!section || tier !== 'verified' || problem)) {
      const previous = section ?? verifyCard(card.before, card.keys, []).section
      return waitHandoff($, app, card, previous?.block)
    }
    await readyCard($, app, card, section?.block ?? '')
  } catch (error) {
    debug($, 'verify', error)
    if (app.card !== card) return
    await removePlaceholder($, card)
    if (kind === 'handoff') return waitHandoff($, app, card)
    if (kind === 'manual') {
      attempt.card = 'snapshot'
      return readyCard($, app, card, '')
    }
    await stop($, app, card, 'failed:note', t.noteError(t.unreadable), error)
  }
}

async function readyCard($: EngineInterface, app: Stopover, card: Card, block: string, poll = 0) {
  if (app.card !== card) return
  if (card.kind === 'manual' && card.engineCompacted) return alreadyCompacted($, app)
  const reason = await blocked($, app, card)
  if (app.card !== card) return
  if (reason) {
    const delay = [250, 1000, 3000, 10000][poll]
    if (delay && reason === messages[app.language].busy) {
      $.clock.after(delay, () => readyCard($, app, card, block, poll + 1))
      return
    }
    // Still busy after the last wait although the main turn has ended: background work, which survives a compaction.
    if (!delay && reason === messages[app.language].busy && card.kind === 'manual' && !card.waitedBusy && app.mainTurn === 'ended') {
      card.waitedBusy = true
      return readyCard($, app, card, block, poll)
    }
    return void await stop($, app, card, 'skipped:blocked', reason)
  }
  if (card.kind === 'handoff') await clear($, app, card, block, await $.clock.now(), 0)
  else await compactCard($, app, card, block)
}

async function compactCard($: EngineInterface, app: Stopover, card: Card, block: string) {
  if (app.card !== card) return
  if (card.engineCompacted) return alreadyCompacted($, app)
  app.card = undefined
  const req = { card, block, capture: card.attempt.capture!, externalCompacts: 0 }
  app.pendingCompact = req
  await compact($, app, req)
}

async function rememberHandoff($: EngineInterface, app: Stopover, card: Card, block = '', waiting = false) {
  const { attempt } = card
  const requestedAt = await $.clock.now()
  if (app.card !== card) return
  app.handoff?.timer.cancel()
  const timer = $.clock.after(10 * MINUTE + 1, async () => {
    if (app.handoff?.attempt !== attempt) return
    if (waiting) app.handoff = undefined
    else await cancel($, app, 'skipped:handoff-not-cleared')
  })
  const backupPath = attempt.capture?.path
  const reminder = 'Handoff note: ' + card.path + (backupPath ? (attempt.capture?.pointerBytes ? '\nTranscript pointer: ' : '\nSnapshot: ') + backupPath : '') +
    (block ? '\n' + block : '') + (card.warning ? '\n' + card.warning : '')
  app.handoff = { attempt, requestedAt, timer, reminder, waiting }
  if (waiting) await releaseLease($, attempt)
  if (backupPath) {
    try { await $.store.set('handoff:' + attempt.attempt, { path: backupPath, expiresAt: requestedAt + 10 * MINUTE }) }
    catch (error) { debug($, 'handoff reference', error) }
  }
}

async function waitHandoff($: EngineInterface, app: Stopover, card: Card, block = '', failed = false) {
  if (app.card !== card) return
  const t = messages[app.language]
  card.attempt.capture ??= await backup($, app, card.attempt)
  await rememberHandoff($, app, card, block, true)
  if (app.card !== card) return
  app.card = undefined
  await audit($, app, card.attempt, failed ? 'failed:clear' : 'waiting:handoff')
  $.ui.toast(failed ? t.clearFailed : t.waiting)
  await refresh($)
}

function stillReady(text: string, block: string) {
  const heading = sections(block)[0]?.heading
  const matches = sections(text).filter(p => p.heading === heading)
  return matches.length === 1 && sameNote(matches[0]!.block, block)
}

async function clear($: EngineInterface, app: Stopover, card: Card, block: string, start: number, index: number) {
  const t = messages[app.language]
  try {
    if (app.card !== card) return
    const reason = await blocked($, app, card)
    if (reason) return void await stop($, app, card, 'skipped:clear', reason)
    const latest = await $.fs.read(card.path).catch(() => '')
    if (!stillReady(latest, block)) return waitHandoff($, app, card, verifyCard(latest, card.keys, []).section?.block)
    if (await $.session.id() !== card.id) return void await stop($, app, card, 'skipped:session-changed', t.cancelled)
    if (app.handoff?.attempt !== card.attempt) await rememberHandoff($, app, card, block)
    if (app.card !== card) return
    const final = await $.fs.read(card.path).catch(() => '')
    if (app.card !== card) return
    if (!stillReady(final, block)) return waitHandoff($, app, card, verifyCard(final, card.keys, []).section?.block)
    const problem = await leaseProblem($, app, card.attempt)
    if (problem) return void await stopLease($, app, card, problem)
    if (app.card !== card) return
    card.attempt.clearing = true
    try { await $.command.run({ command: 'clear' }) }
    catch (error) { debug($, '/clear', error) }
    const id = await $.session.id()
    if (id !== card.id) {
      if (app.handoff?.attempt === card.attempt) app.handoff.targetId = id
      if (app.card === card) resetWork(app)
      await releaseLease($, card.attempt)
      return
    }
    const next = [0, 500, 1500, 3000][index + 1]
    if (next === undefined) {
      await waitHandoff($, app, card, block, true)
      return
    }
    const delay = Math.max(0, start + next - await $.clock.now())
    $.clock.after(delay, () => clear($, app, card, block, start, index + 1))
  } catch (error) {
    debug($, '/clear', error)
    await waitHandoff($, app, card, block, true)
  } finally { card.attempt.clearing = false }
}

async function bindHandoff($: EngineInterface, app: Stopover, source: unknown, id: string) {
  const pending = app.handoff
  if (!pending) return
  if (source === 'fork' || source === 'resume' || (source === 'clear' && pending.targetId && pending.targetId !== id)) {
    return cancel($, app, 'skipped:session-changed')
  }
  if (source !== 'clear' || id === pending.attempt.id) return
  const age = await $.clock.now() - pending.requestedAt
  if (app.handoff !== pending || age < 0 || age > 10 * MINUTE) return
  // The event can precede session.id changing. Stop retries but keep the reminder until bound.
  if (app.card?.attempt === pending.attempt) resetWork(app)
  try { await change($, id, s => ({ ...s, reminder: pending.reminder })) }
  catch (error) {
    if (!pending.waiting) await audit($, app, pending.attempt, 'failed:reminder')
    throw error
  }
  if (app.handoff !== pending) return
  pending.timer.cancel()
  app.handoff = undefined
  await releaseLease($, pending.attempt)
  if (!pending.waiting) await audit($, app, pending.attempt, 'cleared')
}

async function skipNoBackup($: EngineInterface, app: Stopover, card: Card) {
  if (!card.auto) return
  await warnNoBackup($, app, card.id)
  if (activeAttempt(app) !== card.attempt) return
  await stop($, app, card, 'skipped:no-backup', messages[app.language].noBackup)
}

async function warnNoBackup($: EngineInterface, app: Stopover, id: string) {
  let notify = false
  await change($, id, s => {
    notify = !s.auto?.noBackupNotified
    return { ...s, auto: { attempts: 0, nextAt: null, last: null, ...s.auto, noBackupNotified: true } }
  })
  if (notify) $.ui.toast(messages[app.language].noBackup)
}

async function validPointer($: EngineInterface, id: string, capture: Capture) {
  try {
    if (await $.session.id() !== id || await transcriptPath($) !== capture.transcript) return false
    const stat = await $.fs.stat(capture.transcript)
    return stat.kind === 'file' && !stat.isLink && stat.size >= capture.pointerBytes!
  } catch (error) { debug($, 'pointer source', error); return false }
}

async function compactInstructions($: EngineInterface, app: Stopover, req: CompactRequest) {
  const { card, capture } = req
  if (capture.path && (await $.fs.read(capture.path).catch(() => '') !== capture.text ||
      (capture.pointerBytes && !await validPointer($, card.id, capture)))) {
    req.capture = await backup($, app, card.attempt, !capture.pointerBytes)
  }
  if (req.block) {
    const latest = await $.fs.read(card.path).catch(() => '')
    if (recheckCard(latest, req.block)) {
      const previous = verifyCard(latest, card.keys, [])
      req.block = previous.section?.block ?? ''
      card.attempt.card = previous.tier
    } else if (card.reusedKey && card.attempt.card === 'verified') {
      await rememberVerified($, card, card.reusedKey)
      card.reusedKey = undefined
    }
  }
  if (app.pendingCompact !== req) return
  if (card.auto && !req.capture.path && card.attempt.card !== 'verified') {
    await skipNoBackup($, app, card)
    return
  }
  const problem = await leaseProblem($, app, card.attempt)
  if (problem) return void await stopLease($, app, card, problem)
  const agents = card.auto ? agentNote(await runningAgents($)) : ''
  if (app.pendingCompact !== req) return
  const text = app.config.handoffCards
    ? instructions(card.focus, req.block, req.capture, card.attempt.card === 'previous', card.path) : card.focus ?? ''
  return [text, LESSONS, agents].filter(Boolean).join('\n\n')
}

async function measuredUsage($: EngineInterface) {
  try { return await $.session.usage() }
  catch (error) { debug($, 'usage', error) }
}

function compacted(s: StopoverSession, attempt: string | undefined, pendingLimit?: number): StopoverSession {
  return { ...s, afterCompact: true, auto: null, cardInterruptedAt: undefined, contextCalls: 0,
    pendingContext: attempt, awaitingContext: true,
    pendingLimit: Number.isFinite(pendingLimit) ? pendingLimit : undefined }
}

async function observeContext($: EngineInterface, app: Stopover, id: string, u: SessionUsage, attempt: string | undefined, model?: string, calls = 1) {
  const generation = app.generation
  const n = u.context.tokens
  if (n === undefined) return
  let warn = false
  const now = await $.clock.now()
  const engine = app.engine?.id === id ? await app.engine.limits : undefined
  if (!await current($, app, id, generation)) return
  const state = await change($, id, s => {
    if (app.generation !== generation || s.pendingContext !== attempt) return s
    const first = s.firstContext ?? engine?.base
    const fresh = first === undefined && !s.awaitingContext && s.compactContext === undefined &&
      calls > 0 && app.resumedId !== id
    const updated = { ...s, firstContext: fresh ? n : first,
      contextCalls: fresh || s.awaitingContext ? 0 : (s.contextCalls ?? 0) + calls,
      contextModel: model ?? s.contextModel }
    if (s.contextUpdates?.length) {
      updated.contextUpdates = s.contextUpdates.filter(item => (item.at ?? now) > now - day)
        .map(item => item.at === undefined ? { ...item, at: now } : item)
    }
    if (!s.awaitingContext) return updated
    const base = n
    updated.lastCompactAfter = updated.compactContext = base
    updated.awaitingContext = false
    updated.pendingLimit = undefined
    updated.pendingContext = undefined
    if (attempt) updated.contextUpdates = [...(updated.contextUpdates ?? []), { attempt, value: base, at: now }]
    warn = !s.baseWarned && base > 0.6 * threshold(u, app.config, engine, base, updated)
    updated.baseWarned = s.baseWarned || warn
    return updated
  })
  if (warn) $.ui.toast(messages[app.language].largeBase(tokens(state.lastCompactAfter)))
  if (state.contextUpdates?.length) await flushContext($, app, id, state, generation)
}

// Retry missing log rows for up to a day. The measurement can precede the audit write.
async function flushContext($: EngineInterface, app: Stopover, id: string, state: StopoverSession, generation: number) {
  const pending = new Map(state.contextUpdates?.map(item => [item.attempt, item.value]))
  const written = new Set<string>()
  try {
    await writeLog($, app, await storage($, 'log.jsonl'), rows => {
      written.clear()
      const edited = rows.map(line => {
        try {
          const row = JSON.parse(line)
          if (pending.has(row?.attempt) && (row.result === 'compacted' || row.result?.startsWith('compacted:'))) {
            written.add(row.attempt)
            return JSON.stringify({ ...row, contextAfter: pending.get(row.attempt) })
          }
        } catch { /* Preserve malformed lines. */ }
        return line
      })
      return written.size ? edited : undefined
    })
    if (!written.size || !await current($, app, id, generation)) return
    await change($, id, s => ({ ...s, contextUpdates: s.contextUpdates?.filter(item => !written.has(item.attempt)) }))
    await refresh($)
  } catch (error) { debug($, 'contextAfter', error) }
}

function compactReminder(capture: Capture, note: string, language: Language) {
  return 'This session was compacted.' + (capture.path ? (capture.pointerBytes ? ' Transcript pointer: ' : ' Snapshot: ') + capture.path + '.' : '') +
    (note ? ' Handoff note: ' + note + '.' : '') +
    (capture.transcript ? ' Full transcript: ' + capture.transcript + '.' : '') +
    (capture.transcript || capture.path ? ' ' + messages[language].grep : '')
}

// Serialize only the reminder writes. A prompt never has to wait for the audit log.
async function saveReminder($: EngineInterface, app: Stopover, save: () => Promise<void>) {
  const ready = app.reminderReady ? app.reminderReady.then(save, save) : save()
  app.reminderReady = ready
  const release = () => { if (app.reminderReady === ready) app.reminderReady = undefined }
  // A write that never settles must not keep every later job out.
  let timer: Timer | undefined
  try { timer = $.clock.after(30_000, release) }
  catch (error) { compactDebug($, 'reminder timer', error) }
  try { await ready }
  finally {
    timer?.cancel()
    release()
  }
}

function withoutReminder(stored: string | null, text: string) {
  if (!stored || stored === text) return null
  if (stored.startsWith(text + '\n')) return stored.slice(text.length + 1)
  if (stored.endsWith('\n' + text)) return stored.slice(0, -text.length - 1)
  return stored.replace('\n' + text + '\n', '\n')
}

// A prompt can claim the entry while the transcript write is still in flight.
async function persistReminder($: EngineInterface, app: Stopover, entry: { id: string; text: string },
    prepare: (s: StopoverSession) => StopoverSession | undefined, prepend = false) {
  let written = false
  const saving = change($, entry.id, s => {
    const state = prepare(s)
    written = !!state && app.pendingReminders.has(entry)
    if (!state || !written) return state ?? s
    // The transcript can expose this copy before the reference index acknowledges it.
    app.unclearedReminders.add(entry)
    const parts = prepend ? [entry.text, state.reminder] : [state.reminder, entry.text]
    return { ...state, reminder: parts.filter(Boolean).join('\n') }
  })
  try { await saving }
  catch (error) {
    // Nothing reached the disk, so a restored copy of this text must stay deliverable.
    app.unclearedReminders.delete(entry)
    throw error
  }
  if (written && !app.pendingReminders.delete(entry)) {
    await change($, entry.id, s => ({ ...s, reminder: withoutReminder(s.reminder, entry.text) }))
  }
  app.unclearedReminders.delete(entry)
}

async function takeReminder($: EngineInterface, app: Stopover, id: string, delivery: { text: string }): Promise<string | null> {
  if (app.readingReminders.has(id)) return null
  app.readingReminders.add(id)
  const pending = [...app.pendingReminders].filter(entry => entry.id === id)
  delivery.text = pending.map(entry => entry.text).join('\n')
  for (const entry of pending) app.pendingReminders.delete(entry)
  const ignored = new Set([...app.unclearedReminders, ...pending].filter(entry => entry.id === id))
  let expired = false
  try {
    await within($, (async () => {
      // A pending entry is already ours. Read any earlier reminders without waiting for its writer.
      if (!pending.length && app.reminderReady) await app.reminderReady
      const stored = (await getState($, id)).reminder
      if (expired || !stored) return
      // An unacknowledged write can already be visible. Its writer clears that copy.
      const earlier = [...ignored].reduce<string | null>((text, entry) => withoutReminder(text, entry.text), stored)
      if (!earlier) return
      delivery.text = [earlier, delivery.text].filter(Boolean).join('\n')
      const entry = { id, text: earlier }
      app.unclearedReminders.add(entry)
      const clearing = saveReminder($, app, async () => {
        await change($, id, s => ({ ...s, reminder: withoutReminder(s.reminder, earlier) }))
        app.unclearedReminders.delete(entry)
      }).catch(error => compactDebug($, 'clear reminder', error))
      if (!pending.length) await clearing
    })(), 1000)
    return delivery.text || null
  } finally {
    expired = true
    app.readingReminders.delete(id)
  }
}

async function finish($: EngineInterface, app: Stopover, req: CompactRequest, result: SessionCompactResult, outcome = 'compacted:summarizer', measured?: SessionUsage) {
  const { card } = req
  if (app.pendingCompact !== req || app.generation !== card.generation) return
  const t = messages[app.language]
  if (result.skip !== undefined) {
    req.running = false
    await stop($, app, card, 'skipped:compact', t.skipped(result.skip), result.skip)
    return
  }
  req.running = true
  const entry = { id: card.id, text: compactReminder(req.capture, card.path, app.language) }
  app.pendingReminders.add(entry)
  await saveReminder($, app, async () => {
    if (!await current($, app, card.id, card.generation) || app.pendingCompact !== req) return
    const attempt = card.attempt.attempt ??= await attemptId($)
    app.dismissed = undefined
    app.contextStep = app.measuredTurn = undefined
    await persistReminder($, app, entry, s => compacted(s, attempt, result.tokensAfter === undefined ? card.attempt.limit : undefined))
  })
  if (app.pendingCompact !== req) return
  app.pendingCompact = undefined
  await releaseLease($, card.attempt)
  await audit($, app, card.attempt, outcome, result)
  if (!await current($, app, card.id, card.generation)) return
  await refreshEngine($, app, card.id)
  if (measured && await current($, app, card.id, card.generation)) {
    await observeContext($, app, card.id, measured, card.attempt.attempt, undefined, 0)
  }
  const done = req.capture.pointerBytes ? t.pointerDone : app.config.handoffCards ? t.backupDone : t.snapshotDone
  $.ui.toast(outcome === 'compacted:detected' ? t.engineDone : req.block ? t.done : done(await shown($, req.capture.path)))
}

async function detectedCompact($: EngineInterface, app: Stopover, req: CompactRequest) {
  const retry = req.retry
  const before = req.card.attempt.tokensBefore
  if (!before) return false
  const usage = await measuredUsage($)
  const after = usage?.context.tokens
  if (app.pendingCompact !== req || req.retry !== retry) return true
  if (after === undefined || after >= before * 0.6) return false
  await finish($, app, req, { messages: [], tokensBefore: before, tokensAfter: after }, 'compacted:detected', usage)
  return true
}

function scheduleRetry($: EngineInterface, app: Stopover, req: CompactRequest, index: number, at: number, now: number) {
  const retry: NonNullable<CompactRequest['retry']> = { index, at }
  req.retry = retry
  if (!req.externalCompacts) retry.timer = $.clock.after(Math.max(0, at - now), () => compact($, app, req, retry))
}

async function compact($: EngineInterface, app: Stopover, req: CompactRequest, retry?: CompactRequest['retry']) {
  const { card } = req
  // A cancelled timer may already be reading the card. Only its own retry may submit.
  const valid = () => app.pendingCompact === req && req.retry === retry
  if (!valid()) return
  const t = messages[app.language]
  try {
    const reason = await blocked($, app, card)
    if (!valid()) return
    if (reason) {
      if (retry && (reason === t.draft || reason === t.busy)) {
        const now = await $.clock.now()
        if (!valid()) return
        const remaining = req.retryDeadline! - now
        if (remaining <= 0) {
          req.retry = undefined
          return void await stop($, app, card, reason === t.draft ? 'skipped:edit' : 'skipped:blocked', reason)
        }
        scheduleRetry($, app, req, retry.index, now + Math.min(5000, remaining), now)
        return
      }
      return void await stop($, app, card, 'skipped:blocked', reason)
    }
    if (retry && await detectedCompact($, app, req)) return
    if (!valid()) return
    const instructions = await compactInstructions($, app, req)
    if (!valid() || instructions === undefined) return
    req.retry = undefined
    req.running = true
    let result: SessionCompactResult
    try { result = await $.session.compact({ instructions }) }
    catch (error) {
      req.running = false
      if (app.pendingCompact !== req) return
      if (req.cancelled) return void await cancel($, app, req.cancelled)
      debug($, 'compact request', error)
      const status = mainStatus(app, card, (await sessionInfo($))?.state?.status)
      if (app.pendingCompact !== req) return
      if (desktopFallback(status, error)) {
        await enqueue($, app, req, status === undefined)
        return
      }
      const index = retry?.index ?? 0
      const delay = [5000, 30000, 120000][index]
      if (delay === undefined) throw error
      const now = await $.clock.now()
      req.retryDeadline ??= now + 10 * MINUTE
      if (app.pendingCompact !== req) return
      scheduleRetry($, app, req, index + 1, now + delay, now)
      return
    }
    await finish($, app, req, result)
  } catch (error) {
    debug($, 'compact', error)
    if (app.pendingCompact === req) await stop($, app, card, 'failed:compact', t.failed, error)
  }
}

async function enqueue($: EngineInterface, app: Stopover, req: CompactRequest, desktop: boolean, retry = false) {
  const { card } = req
  const mark = 'stopover-' + card.generation + '-' + await $.clock.now()
  if (app.pendingCompact !== req) return
  app.pendingCompact = undefined
  const timer = $.clock.after(120000, async () => {
    if (app.queued?.mark !== mark) return
    if (retry) return void await stop($, app, card, 'failed:timeout', messages[app.language].failed)
    app.queued = undefined
    app.pendingCompact = req
    if (!await detectedCompact($, app, req)) await enqueue($, app, req, desktop, true)
  })
  app.queued = { ...req, mark, timer }
  $.clock.after(0, async () => {
    if (app.queued?.mark !== mark) return
    try {
      const reason = await blocked($, app, card, false, desktop)
      if (reason) await stop($, app, card, 'skipped:blocked', reason)
      else if (app.queued?.mark === mark) await $.command.run({ command: 'compact', args: mark })
    } catch (error) {
      debug($, 'compact command', error)
      if (app.queued?.mark === mark) await stop($, app, card, 'failed:command', messages[app.language].failed, error)
    }
  })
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
    const prompt = await compactInstructions($, app, req)
    if (prompt === undefined) return skip
    if (await blocked($, app, req.card, true)) {
      await stop($, app, req.card, 'skipped:command', t.cancelled)
      return skip
    }
    if (app.pendingCompact !== req) return skip
    req.running = true
    const result = await run(prompt)
    await finish($, app, req, result)
    return result
  } catch (error) {
    debug($, 'command', error)
    if (app.pendingCompact === req) await stop($, app, req.card, 'failed:command', t.failed, error)
    return skip
  }
}

async function alreadyCompacted($: EngineInterface, app: Stopover, result = 'saved:engine-compacted') {
  const tier = (app.card ?? app.pendingCompact?.card ?? app.queued?.card)?.attempt.card
  await cancel($, app, result)
  const t = messages[app.language]
  $.ui.toast(tier === 'snapshot' ? t.engineDone : t.alreadyCompacted)
  await refresh($)
}

async function official($: EngineInterface, app: Stopover, sessionGeneration: number, result: SessionCompacted,
    event: Attempt, capture: Capture, auto: boolean, note: string, own?: Attempt) {
  const { id } = event
  void (async () => {
    if (event.backup === 'messages') await audit($, app, event, 'snapshot:fallback')
    else if (event.backup === 'pointer') await audit($, app, event, 'snapshot:pointer')
    else if (event.backup === 'none' && capture.transcript) await audit($, app, event, 'snapshot:none')
    await own?.started
    await audit($, app, own ? { ...own, backup: event.backup } : event, own ? 'compacted:in-turn' : 'compacted', result)
  })().catch(error => compactDebug($, 'compact log', error))
  const sameSession = async () => await $.session.id() === id && sessionGeneration === app.sessionGeneration
  // Keep the source session's reminder in memory until its transcript accepts it.
  const entry = { id, text: compactReminder(capture, note, app.language) }
  app.pendingReminders.add(entry)
  const limits = result.tokensAfter === undefined && app.engine?.id === id ? app.engine.limits : undefined
  void saveReminder($, app, async () => {
    const previousLimits = limits ? await limits : undefined
    if (!await sameSession()) return
    app.contextStep = app.measuredTurn = undefined
    await persistReminder($, app, entry, s => sessionGeneration !== app.sessionGeneration ? undefined :
      compacted(s, event.attempt, result.tokensAfter === undefined
        ? threshold(undefined, app.config, previousLimits, s.lastCompactAfter, s) : undefined))
  }).catch(error => compactDebug($, 'compact reminder', error))
  if (!await sameSession()) return
  cancelAutoTimers(app)
  const waiting = app.pendingCompact ?? app.queued
  // Tell the user about a compaction they did not ask for, unless a Stopover job reports it instead.
  const card = app.card
  const injected = card?.relay && !card.submitted && !card.turnId && (await relayStatus($))?.injected
  if (sessionGeneration !== app.sessionGeneration) return
  const sent = card?.id === id && (card.turnId || card.submitted || card.injected || injected)
  const quiet = !auto || sent || waiting?.card.id === id
  if (card && app.card === card) {
    if (sent) card.engineCompacted = true
    else card.cancelled = true
  }
  app.dismissed = undefined
  if (!sent && app.card === card && (app.pendingCompact ?? app.queued) === waiting) {
    if (waiting?.card.id === id) await alreadyCompacted($, app, 'compacted:by-other')
    else await cancel($, app, 'skipped:engine-compacted')
  }
  if (sessionGeneration !== app.sessionGeneration) return
  if (own) $.ui.toast(messages[app.language].snapshotDone(await shown($, capture.path)))
  else if (!quiet) $.ui.toast(messages[app.language].autoCompacted(!!capture.path && !capture.pointerBytes))
  const now = await $.clock.now()
  if (await sameSession()) await refreshEngine($, app, id, now)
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
  app.notePath = await handoffFile($, app).catch(() => undefined)
  const engine = await refreshEngine($, app, id)
  if (app.config.language === 'auto') {
    try { app.language = detectLanguage(JSON.parse(await $.fs.read(homePath(await claudeDirectory($), 'settings.json'))).language) }
    catch { app.language = 'en' }
  }
  const state = await getState($, id)
  // A legacy handoff target may never have created a snapshot folder of its own.
  const refs = reminderPaths(state.reminder)
  if (refs.length) {
    try { await $.store.set('reminder:' + id, refs) }
    catch (error) { debug($, 'reminder references', error) }
  }
  if (state.firstContext === undefined && !state.awaitingContext && state.compactContext === undefined) {
    if (engine?.base !== undefined) {
      if (!drawing) await change($, id, s => ({ ...s, firstContext: s.firstContext ?? engine.base }))
    } else if ((await measuredUsage($))?.context.tokens !== undefined) app.resumedId = id
  }
  const t = messages[app.language]
  for (const [name, description] of Object.entries(t.commands)) {
    try {
      await $.command.register({ name, description, ...(name === 'stopover-compact' ? { argumentHint: t.focus } : {}) })
    } catch (error) { debug($, name, error) }
  }
  if (app.config.handoffCards && app.config.invalidHandoffFile) {
    const warn = async () => {
      let show = false
      await changeLive($, id, s => {
        show = !s.pathWarned
        return { ...s, pathWarned: true }
      })
      if (show) $.ui.toast(t.invalidHandoffFile)
    }
    if (drawing) $.clock.after(0, warn)
    else await warn()
  }
  if (app.config.autoThreshold && app.config.mode === 'manual' && !state.noRoomWarned) {
    const check = async () => {
      if (await $.session.id() === id) await measure($, app, id)
    }
    if (drawing) $.clock.after(0, check)
    else await check()
  }
  if (app.config.mode === 'auto') {
    const generation = app.generation
    // Loaded during a turn or beside a background agent: look again if no turn end comes first.
    if ((await sessionInfo($))?.state?.status !== 'idle') recheck($, app, id, generation, 5 * MINUTE)
    else if (drawing) recheck($, app, id, generation, 0)
    else await scheduleAuto($, app, id, generation)
  }
  if ((await getLive($, id)).notice) {
    if (drawing) $.clock.after(0, () => showNotice($, id))
    else await showNotice($, id)
  }
}

// 1.x kept cards on by default. Tell a user who relied on them, once, how to keep them.
async function cardsNotice($: EngineInterface, app: Stopover) {
  try {
    if (await $.store.get('notice:cards')) return
    let used = !!app.config.handoffFile
    if (!used) {
      const notes = await storage($, 'notes')
      used = await $.fs.exists(notes) && (await $.fs.list(notes)).some(f => f.kind === 'file' && f.name.endsWith('.md'))
    }
    const { isSet } = await $.store.set('notice:cards', true, { ifVersion: 0 })
    if (isSet && used) $.ui.toast(messages[app.language].cardsUpgrade)
  } catch (error) { debug($, 'cards notice', error) }
}

async function reset($: EngineInterface, app: Stopover, keepHandoff = false) {
  app.sessionGeneration++
  if (app.lowered) await restoreLimit($, app)
  await cancel($, app, 'skipped:session-changed', keepHandoff)
  app.inTurn = app.step = app.mainTurn = app.deferred = undefined
  app.ready = undefined
  app.answeredId = undefined
  app.dismissed = undefined
  app.interrupted = undefined
  app.turn = undefined
  app.measuredTurn = undefined
  app.contextStep = undefined
  app.note = undefined
  app.notePath = undefined
  app.freshCard = undefined
}

async function dismiss($: EngineInterface, app: Stopover, pressed = false) {
  const generation = app.sessionGeneration
  const { u, engine, last, context } = await measure($, app, await $.session.id())
  if (generation !== app.sessionGeneration) return
  // A message hides the ordinary row. Only Hide can remove a warning that Auto has stopped.
  const alert = autoAlert(app.config, context, app.language)
  if (alert && !pressed) return
  app.dismissed = !!(alert ?? meter(u, app.config, app.language, engine, last, context).row)
  await refresh($)
}

async function saveSetting($: EngineInterface, app: Stopover, id: string, value: number | 'manual' | 'auto', limit: number) {
  const t = messages[app.language]
  const ours = (plugin: string) => plugin === 'stopover' || plugin.startsWith('stopover@')
  const key = typeof value === 'number' ? 'stopover.compactAt' : 'stopover.mode'
  const row = (await $.config.list()).find(r => ours(r.provider.plugin) && r.key === key)
  if (!row) return $.ui.toast(t.failed)
  const notice = typeof value === 'number' ? (value === 0 ? t.automaticSaved : t.thresholdSaved(tokens(value)))
    : !app.config.handoffCards ? t.modeSaved[value]
    : value === 'auto' ? Number.isFinite(limit) ? t.autoEnabled(tokens(limit)) : t.modes.auto : t.manualEnabled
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
    if (typeof result.value === 'number') {
      app.config.compactAt = result.value
      app.config.autoThreshold = result.value === 0
    }
    if (result.value === 'manual' || result.value === 'auto') {
      app.config.mode = result.value
      if (result.value === 'manual') cancelAutoTimers(app)
    }
    if (app.config.mode === 'auto') {
      if ((await sessionInfo($))?.state?.status === 'idle') await scheduleAuto($, app, id, app.generation, app.freshCard?.turnId)
      else recheck($, app, id, app.generation, MINUTE)
    }
    await showNotice($, id)
    await refresh($)
  } catch { /* The new activation also claims the notice. */ }
}

async function noteText($: EngineInterface, app: Stopover, path: string) {
  if (!await $.fs.exists(path)) {
    app.note = undefined
    if (await $.fs.exists(path.replace(/[^\\/]+$/, '.$&.icloud'))) return
    return ''
  }
  const { size, version, mtimeMs, isLink } = await $.fs.stat(path)
  if (size > 4 * 1024 * 1024) return
  const cached = app.note
  if (!isLink && cached?.path === path && cached.version === version &&
      cached.size === size && cached.mtimeMs === mtimeMs) return cached.text
  const text = await $.fs.read(path)
  app.note = version === undefined || isLink ? undefined : { path, version, size, mtimeMs, text }
  return text
}

async function normalizedPath($: EngineInterface, file: string) {
  if (/^~[\\/]/.test(file)) file = await home($, file.slice(2))
  if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(file)) file = await $.session.cwd() + '/' + file
  const real = (await $.fs.stat(file, { resolve: true }).catch(() => undefined))?.realPath
  return absolutePath(real ?? file, '')
}

async function bashEvidenceText($: EngineInterface, command: string, notePath: string) {
  const tokens = command.matchAll(/(?:\\[^\r\n]|[^\s;|&<>()"'`\\]+|"[^"\n]*"|'[^'\n]*'|`[^`\n]*`)+/g)
  const limit = 64 * 1024
  const seen = new Set<string>()
  const evidence = [command]
  let note: string | undefined
  for (const [word] of tokens) {
    const argument = word.replace(/^("|')(.*)\1$/, '$2').replace(/^--[\w-]+=/, '')
    const value = argument.replace(/^("|')(.*)\1$/, '$2')
    if (!value.endsWith('.json')) continue
    try {
      const file = await normalizedPath($, value.replace(/\\([ \t])/g, '$1'))
      note ??= await normalizedPath($, notePath)
      if (file === note || seen.has(file)) continue
      seen.add(file)
      const { kind, size } = await $.fs.stat(file)
      if (kind === 'file' && size <= limit) {
        const raw = await $.fs.read(file, { length: limit })
        const pending: unknown[] = []
        try { pending.push(JSON.parse(raw)) }
        catch { evidence.push(raw) }
        while (pending.length) {
          const item = pending.pop()
          if (typeof item === 'string') evidence.push(item)
          else if (item && typeof item === 'object') {
            for (const child of Object.values(item).reverse()) pending.push(child)
          }
        }
      }
    } catch { /* A referenced file is optional evidence. */ }
    if (seen.size === 3) break
  }
  return evidence.join('\n')
}

async function targetsNote($: EngineInterface, path: string, tool: string, input: Record<string, unknown>, command?: string) {
  if (!path) return false
  if (tool === 'Bash') {
    const name = path.split(/[\\/]/).at(-1)
    return !!name && command?.includes(name) === true
  }
  const file = input.file_path
  return typeof file === 'string' && (file === path || await normalizedPath($, file) === await normalizedPath($, path))
}

function windowKeys(card: Card) {
  return [...card.keys, ...card.observed.filter(p => !p.needsHint).map(p => p.key)]
}

async function saveNoteBefore($: EngineInterface, app: Stopover, id: string, text: string) {
  if (/^[\w-]+$/.test(id)) {
    try {
      const prefix = await storage($, 'snapshots/' + id + '/note-before-')
      let stamp = await $.clock.now()
      for (;;) {
        const path = prefix + stamp++ + '.md'
        if (!(await $.fs.write(path, text, { ifVersion: 0 })).isSet) continue
        await verifySnapshot($, app, path, text)
        return path
      }
    } catch (error) { debug($, 'note-before', error) }
  }
  return ''
}

async function recordWindow($: EngineInterface, app: Stopover, id: string, path: string, pre: string,
    source: ToolEvidence | undefined, card?: Card) {
  const post = await noteText($, app, path)
  if (post === undefined || pre === post || await $.session.id() !== id) return
  const accepts = toolEvidence(pre, post, source)
  if (!card) {
    const owned = orderedKeys(id, await getState($, id))
    const edited = changes(pre, post).addedOrEdited.filter(p => owned.includes(p.key) && accepts(p))
    if (!edited.length) return
    const keys = edited.map(p => p.key)
    await change($, id, s => ({ ...s, cardKeys: [...new Set([...s.cardKeys, ...keys])] }))
    const part = edited.at(-1)!
    if (app.turn && part.body) {
      app.turn.fresh = { id, path, turnId: app.turn.turnId, key: part.key, block: part.block }
    }
    return
  }
  if (app.card !== card) return
  const { observed, others } = cardWindow(card.beforeKeys, windowKeys(card), pre, post, accepts)
  if (card.turnId) card.observed.push(...observed)
  if (!others.some(title => !card.others.has(title))) return
  const first = !card.others.size
  for (const title of others) card.others.add(title)
  let backupPath = card.beforePath ?? ''
  if (first) {
    backupPath = card.beforePath = await saveNoteBefore($, app, id, card.before)
    await audit($, app, card.attempt, 'card:others-changed-kept')
  }
  const warning = messages[app.language].others([...card.others].join(', '), backupPath)
  await change($, id, s => ({ ...s, reminder: [card.warning ? s.reminder?.replace(card.warning, '') : s.reminder,
    warning].filter(Boolean).join('\n') }))
  card.warning = warning
}

export const register: Register = (on, options) => {
  const app = createStopover(settings(options))

  on('session.start', async ($, e, next) => {
    const target = app.handoff?.targetId
    await reset($, app, 'source' in e ? e.source === 'clear' : !!target && target === await $.session.id())
    try {
      if ('source' in e) await bindHandoff($, app, e.source, await $.session.id())
      await ensureInit($, app)
      if (e.isInteractive && !app.config.handoffCards) await cardsNotice($, app)
    } catch (error) { debug($, 'start', error) }
    return next(e)
  })
  // The engine emits classic.SessionStart with source on /clear, without session.start.
  on('classic.SessionStart', async ($, e, next) => {
    try {
      if (e.source === 'resume' || e.source === 'fork') app.resumedId = e.session_id
      await bindHandoff($, app, e.source, e.session_id)
      if (e.source === 'clear') {
        app.sessionGeneration++
        cancelAutoTimers(app)
        await change($, e.session_id, s => ({ ...initial, reminder: s.reminder }))
      }
    } catch (error) { debug($, 'handoff', error) }
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await reset($, app, e.reason === 'clear' && e.sessionId === app.handoff?.attempt.id)
    await changeLive($, e.sessionId, () => emptyLive)
    return next(e)
  })
  on('session.load', async ($, e, next) => {
    const pending = app.handoff
    const clearing = !e.id && !e.messages?.length
    const fromSource = clearing && pending && pending.attempt.id === await $.session.id()
    const loaded = await next(e)
    if (loaded.skip === undefined) {
      const keep = !!fromSource && app.handoff === pending
      if (keep && pending) pending.targetId = loaded.id
      await reset($, app, keep)
      if (!clearing) app.resumedId = loaded.id
      await ensureInit($, app)
    }
    return loaded
  })
  // Stop lists all in-flight work, including shells that still leave the session idle.
  on('classic.Stop', async ($, e, next) => {
    if (app.config.handoffCards && e.background_tasks) {
      const shells = e.background_tasks.filter(task => task.type === 'shell').map(task => task.id)
      await changeLive($, e.session_id, s => ({ ...s, shells: [...new Set(shells)] }))
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined && e.tool !== 'Write') return next(e)
    // Only the main turn's own tools hold a compaction back.
    const call = {}
    const { step } = app
    if (e.agentId === undefined) app.tools.add(call)
    try {
      if (!app.config.handoffCards) return await next(e)
      let pre: string | undefined
      let source: ToolEvidence | undefined
      let id = ''
      const card = app.card
      let path = ''
      const shared = "Use Edit on this session's section only; the note is shared."
      try {
        await ensureInit($, app)
        id = await $.session.id()
        if (e.tool === 'Write') path = card?.id === id ? card.path : await handoffFile($, app)
        else if ((!card || (card.id === id && card === app.card)) && ['Bash', 'Edit', 'MultiEdit'].includes(e.tool)) {
          path = card?.path ?? await handoffFile($, app)
        }
        const input = e as unknown as Record<string, unknown>
        const command = path && e.tool === 'Bash' ? await bashEvidenceText($, e.command, path) : undefined
        if (await targetsNote($, path, e.tool, input, command)) {
          if (e.tool === 'Write') return { deny: shared }
          const problem = card && await leaseProblem($, app, card.attempt)
          if (problem) return { deny: messages[app.language][problem] }
          pre = await noteText($, app, path)
          if (command !== undefined) source = { command }
          else if (pre !== undefined) {
            const expected = previewEdit(pre, e.tool, input)
            if (expected !== undefined) source = { expected }
          }
          if (card && pre !== undefined && source && 'expected' in source) {
            const keys = windowKeys(card)
            const others = foreignParts(pre, source.expected, keys)
            if (others.length) {
              const own = verifyCard(pre, keys, []).section?.key ?? card.keys[0]
              return { deny: "Only change this session's section (`" + own +
                "`). This edit also changes: " + others.join(', ') }
            }
          }
        }
      } catch (error) {
        source = undefined
        debug($, 'note before tool', error)
        // Deny only a Write that names the note: a Stopover error must not block every other file.
        const file = (e as unknown as { file_path?: unknown }).file_path
        if (e.tool === 'Write') {
          path ||= card?.path || app.notePath || app.config.handoffFile
          if (path && file === path) return { deny: shared }
          if (path.startsWith('~')) {
            const expanded = await home($, path.slice(2)).catch(() => '')
            if (expanded && file === expanded) return { deny: shared }
          }
        }
      }
      let evidence: ToolEvidence | undefined
      try {
        const answer = await next(e)
        if (answer.deny === undefined && !answer.isError && !answer.isReadOnly) evidence = source
        return answer
      } finally {
        // A failed tool can still damage a shared note. Keep its backup, never its card.
        if (pre !== undefined && (card || evidence)) {
          try { await recordWindow($, app, id, path, pre, evidence, card) }
          catch (error) { debug($, 'note after tool', error) }
        }
      }
    } finally {
      if (app.tools.delete(call) && step && step === app.step) {
        step.done++
        if (stepEnded(app)) await within($, compactInTurn($, app, step), IN_TURN_WAIT, 'in-turn compaction')
      }
    }
  })

  // Stop's list is optional. Count calls by tool use when Bash returns no task id.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!app.config.handoffCards || !e.run_in_background) return next(e)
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
    if (app.config.handoffCards && task && (!task.type || task.type === 'shell') && ['completed', 'failed', 'killed'].includes(task.status ?? '')) {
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
    if (e.inputText && (busy(app) || app.handoff || app.autoTimer || app.idleTimer)) {
      const working = busy(app)
      await cancel($, app, 'skipped:edit')
      if (working) await dismiss($, app)
    } else if (!e.inputText && app.config.mode === 'auto' && !busy(app) && !app.autoTimer && !app.idleTimer) {
      const id = await $.session.id()
      if ((await getState($, id)).auto?.nextAt != null) await scheduleAuto($, app, id, app.generation)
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
    const sessionGeneration = app.sessionGeneration
    const cancelling = within($, cancel($, app, 'skipped:user-turn'), 1000)
    const delivery = { text: '' }
    app.deliveringReminders.add(delivery)
    let note: string | null = null
    let id: string | undefined
    try {
      id = await $.session.id()
      note = await takeReminder($, app, id, delivery)
      void dismiss($, app).catch(error => compactDebug($, 'dismiss', error))
    } catch (error) { debug($, 'prompt', error) }
    await cancelling
    if (!note || !id) {
      app.deliveringReminders.delete(delivery)
      return next(e)
    }
    let delivered = false
    try {
      const result = await next({ ...e, context: [...(e.context ?? []), note] })
      delivered = result.drop === undefined && !!result.context?.includes(note)
      return result
    } finally {
      app.deliveringReminders.delete(delivery)
      if (!delivered) {
        const entry = { id, text: note }
        app.pendingReminders.add(entry)
        // An active sweep may already have read the index while this prompt held the note.
        for (const ref of reminderPaths(note)) app.sweeping?.add(ref)
        void saveReminder($, app, async () => {
          if (await $.session.id() !== entry.id || sessionGeneration !== app.sessionGeneration) return
          await persistReminder($, app, entry, s => sessionGeneration === app.sessionGeneration ? s : undefined, true)
        })
          .catch(error => compactDebug($, 'restore reminder', error))
      }
    }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      app.mainTurn = 'running'
      app.interrupted = undefined
      app.freshCard = undefined
      // Nothing from an earlier turn can still run on the main conversation.
      app.tools.clear()
      app.engineCompactions.clear()
      if (app.lowered) await restoreLimit($, app)
      if (app.card && !app.card.turnId && e.text.includes(app.card.text)) {
        app.card.turnId = e.turnId
        app.card.attempt.turnStarted = true
      } else if (!activeAttempt(app) && e.text.startsWith('<task-notification')) {
        // An agent's report is not the person at work, so it must not put the next attempt off.
        cancelAutoTimers(app)
      } else await cancel($, app, 'skipped:user-turn')
      app.turn = { turnId: e.turnId }
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e)
    app.engineCompactions.clear()
    if (app.lowered) await restoreLimit($, app)
    if (app.inTurn && !next.signal.aborted) {
      // Claude Code went on without compacting.
      const attempt = app.inTurn
      app.inTurn = undefined
      await failInTurn($, app, attempt, 'skipped:engine-declined')
    }
    const step: NonNullable<Stopover['step']> = { turnId: e.turnId, done: 0 }
    app.step = step
    const generation = app.generation
    const id = await $.session.id().catch(() => undefined)
    if (!id) return yield* next(e)
    const sample = async () => {
      const pending = app.contextStep
      if (pending?.turnId !== e.turnId) return
      const attempt = (await getState($, id)).pendingContext
      const u = await measuredUsage($)
      if (u?.context.tokens !== pending.input || generation !== app.generation) return
      await observeContext($, app, id, u, attempt, pending.model, pending.calls)
      if (!await current($, app, id, generation)) return
      app.measuredTurn = e.turnId
      app.contextStep = undefined
    }
    // The previous response may only become visible once its stream hook returns.
    try { await sample() } catch (error) { debug($, 'turn.step context', error) }
    const result = yield* next(e)
    if (!result.usage || generation !== app.generation) return result
    const usage = result.usage
    const input = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
    const pending = app.contextStep
    app.contextStep = { turnId: e.turnId, input, model: usage.model,
      calls: (pending?.turnId === e.turnId ? pending.calls : 0) + 1 }
    try {
      await sample()
      // Tools can finish before the response does.
      step.total = result.toolUses.length
      if (stepEnded(app)) await within($, compactInTurn($, app, step), IN_TURN_WAIT, 'in-turn compaction')
    } catch (error) { debug($, 'turn.step context', error) }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    cancelAutoTimers(app)
    app.mainTurn = 'ended'
    app.step = undefined
    app.tools.clear()
    const ended: TurnEnd = e.isAborted || e.reason === 'aborted' ? 'aborted' : e.reason === 'answer' ? 'answer' : 'error'
    const interrupted = app.inTurn
    app.inTurn = undefined
    let settled = () => {}
    try {
      const id = await $.session.id()
      if (app.config.mode === 'auto') settled = look($, app, id, app.generation, GUARD, e.turnId, ended)
      if (app.lowered) await restoreLimit($, app)
      if (interrupted) await failInTurn($, app, interrupted, ended === 'aborted' ? 'skipped:stopped' : 'skipped:interrupted')
      if (app.pendingReminders.size && app.reminderReady) await within($, app.reminderReady, 1000)
      const generation = app.generation
      const card = app.card
      const answered = ended === 'answer'
      const pending = app.contextStep?.turnId === e.turnId ? app.contextStep : undefined
      if (answered || e.usage || pending) {
        const attempt = (await getState($, id)).pendingContext
        const u = await measuredUsage($)
        if (!await current($, app, id, generation)) return next(e)
        if (u) await within($, observeContext($, app, id, u, attempt, e.usage?.model ?? pending?.model,
          pending?.calls ?? (app.measuredTurn === e.turnId ? 0 : 1)), BACKUP_WAIT, 'context')
      }
      if (!await current($, app, id, generation)) return next(e)
      app.contextStep = undefined
      app.measuredTurn = undefined
      app.freshCard = answered && app.turn?.turnId === e.turnId && !card ? app.turn.fresh : undefined
      if (answered) app.answeredId = id
      if (app.turn?.turnId === e.turnId) app.turn = undefined
      if (app.interrupted === e.turnId) {
        app.interrupted = undefined
        await scheduleAuto($, app, id, generation, undefined, ended)
      } else if (card) {
        if (e.isAborted || e.reason === 'aborted' || card.turnId !== e.turnId) {
          await stop($, app, card, 'skipped:interrupted', messages[app.language].cancelled)
        } else {
          const heading = cardHeading(e.answer, card.kind === 'handoff' ? HANDOFF_READY : CARD_READY)
          $.clock.after(0, () => afterCard($, app, card, heading, answered ? undefined : 'incomplete'))
        }
      } else if (busy(app)) {
        // Only a reminder write is under way. It reports no result, so nothing else would look again.
        if (!activeAttempt(app)) recheck($, app, id, generation, 5000, e.turnId, ended)
      } else {
        const state = await change($, id, s => ({ ...s, afterCompact: s.afterCompact && !answered && !e.usage }))
        if (app.config.mode === 'auto' || state.auto) await scheduleAuto($, app, id, generation, e.turnId, ended)
        else if (app.config.autoThreshold && !state.noRoomWarned) await measure($, app, id)
      }
    } catch (error) {
      debug($, 'turn', error)
      const id = await $.session.id().catch(() => undefined)
      if (id && !busy(app)) recheck($, app, id, app.generation, MINUTE, e.turnId, ended)
    }
    settled()
    return next(e)
  })
  on('session.state', async ($, e, next) => {
    // Something other than the main turn kept the session busy. Do not wait for the next look.
    if (e.status === 'idle' && app.deferred === 'busy' && app.autoTimer && app.mainTurn !== 'running') {
      const id = await $.session.id().catch(() => undefined)
      if (id && app.autoTimer) recheck($, app, id, app.generation, 0)
    }
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    // The lowered limit is meant for the main conversation. An agent keeps its context until it reaches its own.
    if (e.agentId !== undefined && e.trigger === 'auto' && app.lowered) return { skip: 'Stopover: main conversation first' }
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)
    if (e.trigger === 'manual' && e.instructions && /^stopover-\d+-\d+$/.test(e.instructions)) {
      return queuedCompact($, app, e.instructions, instructions => next({ ...e, instructions }))
    }
    if (e.trigger === 'plugin' && app.pendingCompact?.running &&
        (next.origin.plugin === 'stopover' || next.origin.plugin.startsWith('stopover@'))) return next(e)
    const own = app.inTurn
    app.inTurn = undefined
    // Claude Code has decided. Its limit must not reach an agent or a program that starts meanwhile.
    if (app.lowered) await restoreLimit($, app)
    const sessionGeneration = app.sessionGeneration
    const pending = app.pendingCompact
    if (pending) {
      pending.externalCompacts++
      const retry = pending.retry
      if (retry) {
        try { retry.timer?.cancel() }
        catch (error) { compactDebug($, 'cancel retry', error) }
        pending.retry = { index: retry.index, at: retry.at }
      }
    }
    let completed = false
    const running = {}
    app.engineCompactions.add(running)
    let expiry: Timer | undefined
    try { expiry = $.clock.after(15 * MINUTE, () => { app.engineCompactions.delete(running) }) }
    catch (error) { compactDebug($, 'compact timer', error) }
    try {
      const note = app.notePath ?? ''
      const empty: Backup = { transcript: '', path: '', text: '', backup: 'none' }
      const event: Attempt = { id: '', kind: 'official' }
      const supplied = e.messages?.length ? eventMessages($, app, event, e.messages) : undefined
      let saving = (async () => {
        const id = await $.session.id()
        if (sessionGeneration !== app.sessionGeneration) return empty
        event.id = id
        // Event backups must also work when the host clock is unavailable.
        event.attempt = own?.attempt ?? 'event-' + Math.random().toString(36).slice(2)
        if (event.forwarded) return supplied?.save() ?? empty
        return backup($, app, event, false, supplied)
      })().catch(error => {
        compactDebug($, 'snapshot', error)
        return empty
      })
      let capture = await within($, saving)
      event.forwarded = true
      if (capture == null && supplied && event.id) {
        const primary = saving.then(value => {
          if (!value.path) throw Error('No verified snapshot')
          return value
        })
        const fallback = supplied.save().catch(error => {
          // The transcript read may never settle, even though its path is known.
          empty.transcript = supplied.transcript
          throw error
        })
        saving = Promise.any([primary, fallback]).catch(error => {
          compactDebug($, 'snapshot race', error)
          return empty
        })
      }
      let request: SessionCompactInput = e
      if (own) {
        capture ??= await within($, saving)
        // Auto never compacts without a backup. Claude Code still does at its own limit.
        if (!capture?.path) {
          await warnNoBackup($, app, own.id).catch(error => compactDebug($, 'no backup', error))
          await failInTurn($, app, own, 'skipped:no-backup')
          return { skip: messages[app.language].noBackup }
        }
        const agents = agentNote(await runningAgents($))
        request = { ...e, instructions: [e.instructions, LESSONS, agents].filter(Boolean).join('\n\n') }
      }
      let result: SessionCompactResult
      try { result = await next(request) }
      catch (error) {
        // A Stop also cancels what this hook writes. The end of the turn records the attempt instead.
        if (own && next.signal.aborted) app.inTurn = own
        else if (own) await failInTurn($, app, own, 'failed:compact', error)
        throw error
      }
      if (own && result.skip !== undefined) await failInTurn($, app, own, 'skipped:compact', result.skip)
      if (result.skip === undefined) {
        completed = true
        if (capture === undefined) capture = await within($, saving)
        if (event.id) {
          const outcome: Attempt = { ...event, backup: capture?.backup ?? 'none' }
          void official($, app, sessionGeneration, result, outcome, capture ?? empty, e.trigger === 'auto', note, own)
            .catch(error => compactDebug($, 'official', error))
        }
      }
      return result
    } finally {
      expiry?.cancel()
      app.engineCompactions.delete(running)
      // Auto stood aside for this compaction. Nothing else brings it back if it did not happen.
      if (!completed && !own && app.mainTurn !== 'running' && !busy(app)) {
        const id = await $.session.id().catch(() => undefined)
        if (id) recheck($, app, id, app.generation, MINUTE)
      }
      // A veto or a failed external request leaves the original retry due.
      if (pending) pending.externalCompacts--
      const retry = pending?.retry
      if (!completed && pending && retry && !pending.externalCompacts) {
        void (async () => {
          const now = await $.clock.now()
          if (app.pendingCompact === pending && pending.retry === retry && !pending.externalCompacts) {
            scheduleRetry($, app, pending, retry.index, retry.at, now)
          }
        })().catch(error => compactDebug($, 'compact retry', error))
      }
    }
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
    const { u, engine, last, context } = await measure($, app, await $.session.id())
    const m = meter(u, app.config, app.language, engine, last, context)
    const text = [m.text, autoAlert(app.config, context, app.language), t.modeLabel + ' ' + t.modes[app.config.mode],
      app.config.handoffCards && t.file + ' ' + await shown($, await handoffFile($, app)),
      app.config.handoffCards && app.config.invalidHandoffFile && t.invalidHandoffFile,
      t.history, ...await history($, app.language)].filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ')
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
    const { u, now, engine, last, context } = await measure($, app, id, true)
    const m = meter(u, app.config, app.language, engine, last, context)
    const t = messages[app.language]
    const alert = autoAlert(app.config, context, app.language)
    if (!m.row) {
      if (!alert) app.dismissed = undefined
      // Raising the limit can end a crossing without another answer. Draws cannot write state.
      if (state.auto && u.context.tokens !== undefined && belowCrossing(state, u.context.tokens, threshold(u, app.config, engine, last, context), engine)) {
        const generation = app.generation
        $.clock.after(0, async () => {
          if (app.generation === generation) await change($, id, s => ({ ...s, auto: null, cardInterruptedAt: undefined }))
        })
      }
    }
    if (busy(app)) return next(e)
    const plain = !!app.dismissed || !(m.row || alert)
    const { panel } = await getLive($, id)
    if (plain && app.config.meter !== 'always' && (!panel || app.dismissed)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const generation = app.generation
    const rows = panel ? e.props.maxRows - 1 : 0
    // Narrow hosts put the limit presets and Save note only on separate rows.
    const narrow = e.surface === 'mobile' || e.surface === 'vscode' || (e.surface === 'terminal' && e.props.bodyColumns < 64)
    const settingRows = app.config.handoffCards && narrow && !e.props.isWorking ? 3 : 2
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
          await saveSetting($, app, id, action, threshold(u, app.config, engine, last, context))
        } else if (action === 'dismiss') {
          await dismiss($, app, true)
        } else if (!e.props.isWorking) await manual($, app, action === 'compact' ? 'manual' : action, '', true)
      } catch (error) {
        debug($, 'band', error)
        $.ui.toast(t.failed)
      }
    }
    const thresholds = rows >= 1 ? [
      ...[0, 150000, 250000, 400000, 600000].map(n =>
        <Button key={'threshold-' + n} label={n === 0 ? t.automaticThreshold : tokens(n)} dimColor={n > limit}
          variant={app.config.compactAt === n ? 'primary' : 'secondary'} onPress={() => choose(n)} />),
    ] : null
    const note = !app.config.handoffCards || e.props.isWorking ? null
      : <Box flexShrink={0}><Button key="note" label={t.note} variant="secondary" onPress={() => choose('note')} /></Box>
    return <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="nowrap" alignItems="center" gap={1}>
        {label(t.contextLabel)}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate-end" dimColor={plain} color={alert && !plain ? 'warning' : undefined}>{alert ? alert + ' · ' + m.value : m.value}</Text>
        </Box>
        <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1}>
          {!plain && !e.props.isWorking ? <Button key="compact" label={t.compact} variant="secondary" onPress={() => choose('compact')} /> : null}
          {app.config.handoffCards && !plain && !e.props.isWorking ? <Button key="handoff" label={t.handoff} variant="secondary" onPress={() => choose('handoff')} /> : null}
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
