// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { PluginOptions, SessionState, SessionUsage } from 'claude-code'
import type { StopoverSession } from '../types'
import type { Capture, Job } from './runtime'
import { messages } from './i18n'
import type { Language } from './i18n'

export const MINUTE = 60_000
export const IDLE_MIN = 200_000
export const IDLE_NOTE_DELAY = 45 * MINUTE
export type Settings = {
  language: Language | 'auto'
  meter: 'threshold' | 'always'
  mode: 'manual' | 'auto'
  compactAt: number
  autoThreshold: boolean
  handoffCards: boolean
  handoffFile: string
  invalidHandoffFile?: boolean
}

export function settings(options: PluginOptions): Settings {
  const { meter, mode, language, compactAt, handoffFile } = options
  const raw = typeof handoffFile === 'string' ? handoffFile : ''
  const path = raw.trim()
  const valid = /^(?:\/|[A-Za-z]:[\\/]|\\\\|~(?:[\\/]|$))/.test(path) && !/[\r\n]/.test(raw)
  const limit = typeof compactAt === 'string' && /^\d+$/.test(compactAt.trim()) ? Number(compactAt) : compactAt
  const requested = typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0 ? limit : compactAt === undefined ? 0 : 250000
  return {
    meter: meter === 'always' ? meter : 'threshold',
    mode: mode === 'auto' ? 'auto' : 'manual',
    language: language === 'en' || language === 'tr' ? language : 'auto',
    compactAt: requested,
    autoThreshold: requested === 0,
    handoffCards: options.handoffCards === true,
    handoffFile: valid ? path : '',
    ...(raw && !valid ? { invalidHandoffFile: true } : {}),
  }
}

export function detectLanguage(value: unknown): Language {
  return typeof value === 'string' && ['tr', 'tr-tr', 'turkish', 'türkçe'].includes(value.trim().toLowerCase().replace('i\u0307', 'i')) ? 'tr' : 'en'
}

export const initial: StopoverSession = {
  cardKeys: [], afterCompact: false, auto: null, lastCompactAfter: 0, reminder: null,
}

export function checked(s: Partial<StopoverSession> & { cardKey?: string | null; autoNoted?: boolean }): StopoverSession {
  if (!s || typeof s.afterCompact !== 'boolean' ||
      (s.reminder !== null && typeof s.reminder !== 'string')) throw Error('Invalid session')
  const cardKeys = new Set((s.cardKeys ?? []).filter(key => typeof key === 'string' && key))
  if (typeof s.cardKey === 'string' && s.cardKey) cardKeys.add(s.cardKey)
  const auto = s.auto ?? (s.autoNoted ? { attempts: 1, nextAt: null, last: null } : null)
  return { cardKeys: [...cardKeys], afterCompact: s.afterCompact, auto, reminder: s.reminder,
    lastVerifiedKey: s.lastVerifiedKey && cardKeys.has(s.lastVerifiedKey) ? s.lastVerifiedKey : undefined,
    cardInterruptedAt: s.cardInterruptedAt, lastCompactAfter: s.lastCompactAfter ?? 0,
    firstContext: s.firstContext, compactContext: s.compactContext, contextCalls: s.contextCalls,
    contextModel: s.contextModel, awaitingContext: s.awaitingContext, pendingContext: s.pendingContext,
    contextUpdates: s.contextUpdates ?? (s.pendingContext && s.pendingContextValue !== undefined
      ? [{ attempt: s.pendingContext, value: s.pendingContextValue }] : undefined),
    pendingLimit: s.pendingLimit, baseWarned: s.baseWarned, noRoomWarned: s.noRoomWarned }
}

export function orderedKeys(id: string, state: StopoverSession) {
  const keys = new Set([id.slice(0, 8)])
  if (state.lastVerifiedKey) keys.add(state.lastVerifiedKey)
  for (const key of state.cardKeys.slice().reverse()) keys.add(key)
  return [...keys]
}

export function tokens(n: number) {
  if (n >= 1000000) return String(Math.round(n / 10000) / 100) + 'M'
  if (n >= 1000) return String(Math.round(n / 100) / 10) + 'K'
  return String(n)
}

export function desktopFallback(status: SessionState['status'] | undefined, error: unknown) {
  return (status === 'idle' || status === undefined) &&
    /compaction here runs inside a turn|Desktop compaction unavailable/i.test(String(error))
}

// Claude Code can refuse every plugin prompt and command for a while. A Stop holds until someone sends input.
export function hostHold(error: unknown) {
  const text = String(error)
  if (/session was stopped and nobody has sent input since/i.test(text)) return 'stopped' as const
  if (/session is waiting for auto mode/i.test(text)) return 'waiting' as const
}

// Mask before cutting so that a secret split by the limit cannot survive.
export function errorSummary(error: unknown) {
  return limit(redact(String(error)).replace(/\s+/g, ' ').trim(), 300, '…')
}

// What brings Auto back after a result while the context is still past the limit:
// done: compacted, or this session is gone. engine: Claude Code's own compaction, which reports its end.
// answer: the next answer. input: the person is active, so a short pause. wait: no request was made, so it does not count.
// backoff: a failed attempt. Anything not listed counts as one, so a new result can never leave Auto without a next step.
export type Retry = 'done' | 'engine' | 'answer' | 'input' | 'wait' | 'backoff'
const retries: Record<string, Retry> = {
  'skipped:session-changed': 'done', 'skipped:engine-compacted': 'engine',
  'skipped:stopped': 'answer', 'skipped:cold-cache': 'answer',
  'skipped:edit': 'input', 'skipped:user-turn': 'input', 'skipped:interrupted': 'input', 'skipped:replaced': 'input',
  'skipped:blocked': 'wait', 'skipped:command': 'wait', 'skipped:host-wait': 'wait', 'skipped:other-process': 'wait',
}

export function retryKind(result: string): Retry {
  return retries[result] ?? (/^(?:compacted|saved)(?::|$)/.test(result) ? 'done' : 'backoff')
}

export function retryDelay(kind: Retry, attempts: number, repeated: boolean) {
  if (kind === 'backoff') return [1, 5, 10, 20][Math.min(Math.max(attempts, 1), 4) - 1]! * MINUTE
  return (repeated ? 5 : 1) * MINUTE
}

// Timed retries end here. A summary that keeps failing, or a note turn that leads to none, must not repeat for hours.
export function retriesSpent(attempts: number, turnStarted = false) {
  return attempts >= (turnStarted ? 3 : 6)
}

export function waitsForAnswer(auto: StopoverSession['auto']) {
  return !!auto?.last && (auto.nextAt === null || !!auto.waits)
}

// Says why a crossing is still not compacted and what Auto waits for.
export function autoAlert(s: Settings, context: StopoverSession, language: Language) {
  const { auto } = context
  if (s.mode !== 'auto' || !auto) return null
  const t = messages[language]
  if (auto.nextAt === null && auto.last?.endsWith(':skipped:stopped')) return t.stoppedRow
  if (auto.attempts < 3) return null
  return auto.nextAt === null || waitsForAnswer(auto) ? t.failedRow : t.retryRow(new Date(auto.nextAt).toTimeString().slice(0, 5))
}

export type RunningAgent = { id: string; description: string; type: string; name?: string }

// Agents outlive a compaction, but the summary has to know that their results are still on the way.
export function agentNote(agents: readonly RunningAgent[]) {
  if (!agents.length) return ''
  const line = (text: string) => limit(redact(text).replace(/\s+/g, ' ').trim(), 120, '…')
  return 'These background agents are still running and their results arrive after this summary. ' +
    'List each one as open work with its id, and do not start it again:\n' +
    agents.slice(0, 20).map(a => '- ' + line(a.description) + ' (' + line(a.type) + ', id ' + a.id +
      (a.name ? ', name ' + line(a.name) : '') + ')').join('\n')
}

// The share of the window that puts Claude Code's own limit just below the current context.
export function compactPercent(count: number, window: number) {
  return Math.min(99, Math.max(1, Math.floor(count / window * 100) - 2))
}

export function coldCache(u: SessionUsage, now: number) {
  const cache = u.promptCache
  return cache?.isWarm === false || (cache?.expiresAt !== undefined && cache.expiresAt < now)
}

// Engine compaction waits for the backup only this long. A slow disk must not hold up the summary.
export const BACKUP_WAIT = 5000

export type EngineLimits = { window: number; engineAt?: number; model?: string; base?: number }

export function maxThreshold(u: SessionUsage | undefined, engine?: EngineLimits) {
  const window = engine?.window ?? u?.context.window ?? 0
  const limit = window > 0 ? Math.floor(window * 0.6) : Infinity
  return engine?.engineAt === undefined ? limit : engine.engineAt - 40000
}

export function cacheReadRate(model: string) {
  if (/(?:^|[^a-z0-9])(?:fable|mythos)[ _-]*5[.-][12](?![a-z0-9])/i.test(model)) return 0.025
  if (/(?:^|[^a-z0-9])(?:opus|sonnet)[ _-]*5[.-][56](?![a-z0-9])/i.test(model)) return 0.05
  return 0.1
}

export function contextBase(context?: StopoverSession, engine?: EngineLimits, tokens = 150000) {
  return context?.compactContext ?? context?.firstContext ?? engine?.base ?? Math.min(tokens, 150000)
}

export function threshold(u: SessionUsage | undefined, s: Settings, engine?: EngineLimits,
    lastCompactAfter = 0, context?: StopoverSession) {
  const maximum = maxThreshold(u, engine)
  const floor = Math.max(60000, lastCompactAfter + 40000, context?.pendingLimit ?? 0)
  if (!s.autoThreshold) return Math.max(floor, Math.min(s.compactAt, maximum))

  const base = contextBase(context, engine, u?.context.tokens)
  const reset = context?.compactContext ?? base + 15000
  const model = context?.contextModel ?? u?.context.breakdown?.model ?? engine?.model ?? ''
  const cap = Math.min(maximum, 500000)
  // Haiku 5.5 charges 5x for the entire request above 100K. In the high band
  // the common multiplier cancels out of the cost ratio.
  if (/(?:^|[^a-z0-9])haiku[ _-]*5[.-]5(?![a-z0-9])/i.test(model)) {
    const target = Math.min(cap, reset + 10000 <= 85000 ? 85000 : 95000)
    if (Math.max(base + 5000, reset + 10000) <= target) return target
  }
  const minimum = Math.max(floor, base + 40000, reset + 40000)
  if (minimum > cap) {
    const measured = context?.compactContext ?? context?.firstContext ?? engine?.base
    return measured === undefined && floor <= cap ? cap : Infinity
  }
  const growth = (16 * 2200 + Math.max(0, (u?.context.tokens ?? base) - base)) / (16 + (context?.contextCalls ?? 0))
  const short = u?.promptCache?.ttl === '5m'
  const write = short ? 1.25 : 2
  const cold = short ? 0.15 : 0.05
  const read = cacheReadRate(model)
  const effective = read + cold * (write - read)
  const overhead = 65000 + 2 * read * reset + (1 - cold) * (write - read) * reset
  return Math.min(cap, Math.max(minimum, base + Math.sqrt(2 * overhead * growth / effective)))
}

export function meter(u: SessionUsage, s: Settings, language: Language, engine?: EngineLimits, lastCompactAfter = 0, context?: StopoverSession) {
  const n = u.context.tokens
  const limit = threshold(u, s, engine, lastCompactAfter, context)
  const over = n !== undefined && n >= limit
  const label = Number.isFinite(limit) ? tokens(limit) : 'Claude Code'
  const suffix = (s.autoThreshold ? messages[language].automaticSuffix : '') + (over ? ' · ' + messages[language].over : '')
  const value = (n === undefined ? '?' : tokens(n)) + ' / ' + label + suffix
  const text = messages[language].context(n === undefined ? '?' : tokens(n), label) + suffix
  return { text, value, row: over ? text : null }
}

export const SUMMARY = `Preserve, in this order:
1. The user's current goal and their last request, quoted verbatim.
2. Decisions, rules and constraints the user stated in this session, verbatim where short.
3. Files created or changed (full paths), branch, commits, PRs.
4. Open problems: failing tests by name, exact error messages, what is red or green.
5. Approaches tried and ruled out, each with the reason.
6. The exact next step.
7. Put the current session handoff card at the end of the summary verbatim. If the card is marked as earlier, use it only as background.
Drop raw tool output, resolved debugging, and file contents that can be re-read from disk.`
// Small technical lessons fade after a few compactions unless the summary carries them as their own list.
export const LESSONS = `Add a final section titled "Kept lessons" to the summary. It holds lessons that will help later in this session. List one only if all of these are true:
- It describes lasting behaviour of a command, tool, API, framework or this project, and says what to do.
- It was confirmed here: something failed and the listed way then worked, or the user said so.
- The same situation can come up again. Leave out fixed one-off bugs, temporary states (outage, busy device, closed tab) and guesses.
- It is a fact or a working command. Leave out anything that reads as permission or a standing order to delete, deploy, publish, send, pay or change accounts. Those need the user's word each time.
One line each, readable on its own. Never include secrets. Copy every lesson from an earlier "Kept lessons" section word for word, also if it was not used lately; do not shorten the list to save space. Merge duplicates. Drop or correct a lesson only when later evidence contradicts it. At most 40 lines. If there are none, write "None".`
export const CARD_READY = 'STOPOVER-CARD-READY'
export const HANDOFF_READY = 'STOPOVER-HANDOFF-READY'

function cardStamp(now: number) {
  const date = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

export function cardPlaceholder(id: string, now: number) {
  return '## ' + cardStamp(now) + ' · Stopover · ' + id.slice(0, 8) + '\n'
}

export function cardPrompt(path: string, id: string, n: number | undefined, limit: number, kind: Job['kind'], now: number, focus?: string) {
  const stamp = cardStamp(now)
  return (kind === 'note'
    ? "Update only this session's section in the note at " + path + ". Follow the project's session card format if it has one. "
    : kind === 'manual'
    ? "Update this session's section in the handoff note at " + path + ". Do not write a receipt or update any other file. Follow only the project's session card format if it has one. "
    : "Update this session's section in the handoff note at " + path + ". If the project's own instructions define a session card or closing protocol, follow it. ") +
    'Otherwise use a section headed `## ' + stamp + ' · <short label> · ' + id.slice(0, 8) +
    '` with: what was done, what is open, the next step, ruled-out approaches, the last working command. Replace only this session\'s section and leave every other part of the file unchanged. ' +
    "Update an existing section in place. Unless the project protocol says otherwise, put a new section immediately before the first `## ` heading in the file. If there is no `## ` heading, append it to the end of the file. " +
    'Read the note and use Edit to update it. Replace an empty Stopover heading for this session with the completed section. ' +
    'Local time: ' + stamp + '. ' +
    'Measured now: context ' + (n ?? 'unknown') + ' tokens, threshold ' + (Number.isFinite(limit) ? Math.ceil(limit) : 'Claude Code') + '. Use these numbers if you mention size. ' +
    (focus ? 'Keep in focus: ' + focus + '\n' : '') +
    'Do nothing else. ' +
    "Reply with one short sentence in the user's language, then the two lines: `STOPOVER-CARD: <exact heading line>` and `" +
    (kind === 'handoff' ? HANDOFF_READY : CARD_READY) + '`. Send these lines after saving the section.'
}

export function cardHeading(answer: string, marker = CARD_READY) {
  const lines = answer.split(/\r?\n/).map(line => line.trim().replace(/^`+|`+$/g, '').trim())
  const end = lines.findLastIndex(line => line === marker || line.startsWith(marker + '.'))
  if (marker === HANDOFF_READY && end < 0) return
  return lines.slice(0, end < 0 ? lines.length : end).reverse()
    .map(line => /^STOPOVER-CARD:\s*`*(## .+?)`*$/.exec(line)?.[1]?.trimEnd()).find(Boolean)
}

export type Section = { heading: string; key: string; block: string; body: string }
export type Candidate = Section & { needsHint?: boolean }

export function sections(text: string): Section[] {
  text = text.replace(/^\uFEFF/, '')
  const yaml = /^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*\r?$/m.exec(text)
  const result: Section[] = []
  if (yaml?.index === 0) {
    const block = yaml[0].trimEnd()
    result.push({ heading: '', key: '', block, body: block })
    text = text.slice(yaml[0].length)
  }
  let fence = ''
  let start = 0
  let heading = ''
  function add(end: number) {
    const block = text.slice(start, end).trimEnd()
    if (!block) return
    const key = heading.trimStart().startsWith('## ') && heading.includes(' · ') ? heading.split(' · ').at(-1)!.trim() : ''
    result.push({ heading, key, block, body: block.slice(heading.length).trim() })
  }
  for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,}|#{1,2} )[^\r\n]*/gm)) {
    const token = match[1]!
    if (fence) {
      if (token.startsWith(fence) && match[0].trim() === token) fence = ''
    } else if (!token.startsWith('#')) fence = token
    else {
      add(match.index!)
      start = match.index!
      heading = match[0].trimEnd()
    }
  }
  add(text.length)
  return result
}

function cleanLines(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trimEnd()
}

export function sameNote(a: string, b: string) {
  return a === b || cleanLines(a) === cleanLines(b)
}

// Match unchanged siblings first, including repeated keys and reordered sections.
export function changes(pre: string, post: string) {
  const previous = sections(pre)
  const current = sections(post)
  const unchanged = new Map<string, Section[]>()
  for (const part of previous) {
    const block = cleanLines(part.block)
    const group = unchanged.get(block) ?? []
    group.push(part)
    unchanged.set(block, group)
  }
  const changed = current.filter(part => {
    const old = unchanged.get(cleanLines(part.block))?.pop()
    if (!old) return true
    return false
  })
  const removedOrEdited = [...unchanged.values()].flat()
  const byKey = new Map<string, Section[]>()
  for (const part of removedOrEdited) {
    const group = byKey.get(part.key) ?? []
    group.push(part)
    byKey.set(part.key, group)
  }
  const addedOrEdited = changed.filter(part => {
    const group = byKey.get(part.key)
    if (!group?.length) return true
    const index = group.findIndex(old => old.heading === part.heading)
    if (index < 0 && !part.key) return true
    const old = group.splice(index < 0 ? 0 : index, 1)[0]!
    return !sameNote(old.body, part.body)
  })
  return { changed, addedOrEdited, removedOrEdited, previous }
}

export function ambiguous(parts: Section[]) {
  return new Set(parts.map(p => p.key).filter(Boolean)).size > 1
}

export type ToolEvidence = { expected: string } | { command: string }

export function toolEvidence(pre: string, post: string, source?: ToolEvidence) {
  if (!source) return () => false
  if ('command' in source) return (p: Section) =>
    !!p.heading && (source.command.includes(p.heading) || p.key.length === 8 && source.command.includes(p.key))
  if (source.expected === post) return () => true
  const blocks = new Set(changes(pre, source.expected).changed.map(p => cleanLines(p.block)))
  return (p: Section) => blocks.has(cleanLines(p.block))
}

export function cardWindow(beforeKeys: Set<string>, keys: string[], pre: string, post: string,
    accepts: (p: Section) => boolean = () => true) {
  const { changed, removedOrEdited, previous } = changes(pre, post)
  const witnessed = changed.filter(accepts)
  const foreign = removedOrEdited.filter(p => !keys.includes(p.key))
  const existing = new Set(previous.map(p => p.key))
  const added = witnessed.filter(p => p.key && !keys.includes(p.key) && !beforeKeys.has(p.key) && !existing.has(p.key) &&
    !foreign.some(old => old.key && (old.body && sameNote(old.body, p.body) ||
      old.heading.slice(0, -old.key.length) === p.heading.slice(0, -p.key.length))))
  const owned = new Set(ambiguous(witnessed) ? keys : [...keys, ...added.map(p => p.key)])
  const observed: Candidate[] = witnessed.filter(p => owned.has(p.key))
  // Unresolved additions cannot authorize further edits or win by order alone.
  if (ambiguous(added)) observed.push(...added.map(p => ({ ...p, needsHint: true })))
  return { observed,
    others: [...new Set([...foreign, ...changed.filter(p => !owned.has(p.key))]
      .map(p => p.heading || '(intro)'))] }
}

export function foreignParts(pre: string, post: string, keys: string[]) {
  return changes(pre, post).removedOrEdited.filter(p => !keys.includes(p.key)).map(p => p.heading || '(intro)')
}

function normalizeEditText(text: string) {
  return text.replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/\r\n/g, '\n')
}

function previewNormalizedEdit(text: string, from: string, to: string, all: boolean) {
  const normalized = normalizeEditText(text)
  const needle = normalizeEditText(from)
  let index = normalized.indexOf(needle)
  if (index < 0 || !all && index !== normalized.lastIndexOf(needle)) return

  // Map normalized offsets back to the original text, accounting for each removed CR.
  const lineBreaks = text.matchAll(/\r\n/g)
  let lineBreak = lineBreaks.next().value
  let removed = 0
  const originalIndex = (offset: number) => {
    while (lineBreak && lineBreak.index < offset + removed) {
      removed++
      lineBreak = lineBreaks.next().value
    }
    return offset + removed
  }
  const defaultLineEnding = text.match(/\r?\n/)?.[0]
  const pieces: string[] = []
  let end = 0
  while (index >= 0) {
    const start = originalIndex(index)
    pieces.push(text.slice(end, start))
    end = originalIndex(index + needle.length)
    const lineEnding = text.slice(start, end).match(/\r?\n/)?.[0] ?? defaultLineEnding
    pieces.push(lineEnding === '\r\n' ? to.replace(/\r?\n/g, '\r\n') : to)
    index = normalized.indexOf(needle, index + needle.length)
  }
  return pieces.join('') + text.slice(end)
}

export function previewEdit(text: string, tool: string, input: Record<string, unknown>) {
  if (tool === 'Write') return typeof input.content === 'string' ? input.content : undefined
  const edits = tool === 'MultiEdit' ? input.edits : tool === 'Edit' ? [input] : undefined
  if (!Array.isArray(edits)) return
  for (const edit of edits) {
    const { old_string: from, new_string: to, replace_all: all } = edit ?? {}
    if (typeof from !== 'string' || typeof to !== 'string') return
    if (!from) return tool === 'Edit' && text === '' ? to : undefined
    const index = text.indexOf(from)
    if (index >= 0) {
      if (!all && index !== text.lastIndexOf(from)) return
      text = text.split(from).join(to)
    } else {
      const expected = previewNormalizedEdit(text, from, to, !!all)
      if (expected === undefined) return
      text = expected
    }
  }
  return text
}

export function sessionCard(text: string, key: string) {
  const matches = sections(text).filter(part => part.key === key && key)
  return matches.length === 1 && matches[0]?.body ? matches[0] : undefined
}

export function verifyCard(text: string, keys: string[], observed: Candidate[], hint?: string) {
  // A new key is provisional until its observed block wins verification on disk.
  const parts = sections(text)
  const disk = parts.filter(p => p.body && p.key)
  let verified: Section | undefined
  if (hint !== undefined) {
    const matching = parts.filter(p => p.heading === hint.trimEnd())
    const part = matching[0]
    if (matching.length === 1 && part?.body && part.key &&
        observed.some(change => sameNote(part.block, change.block))) verified = part
  } else {
    for (let i = observed.length - 1; i >= 0 && !verified; i--) {
      const change = observed[i]!
      if (!change.needsHint) verified = disk.find(p => sameNote(p.block, change.block))
    }
  }
  if (verified) return { section: verified, tier: 'verified' as const }
  const previous = keys.map(key => disk.find(p => p.key === key)).find(Boolean)
  return { section: previous, tier: previous ? 'previous' as const : 'snapshot' as const }
}

export function recheckCard(after: string, block: string) {
  if (!sections(after).some(p => sameNote(p.block, block))) return 'failed:card'
}

export function mismatch(card: string, measured?: number) {
  if (measured === undefined) return false
  for (const match of card.matchAll(/(\d+(?:\.\d+)?)\s?([KkMm])\b/g)) {
    const n = Number(match[1]) * (match[2]!.toLowerCase() === 'k' ? 1000 : 1000000)
    if (Math.abs(n - measured) > measured * 0.25) return true
  }
  return false
}

export function instructions(focus: string | undefined, card: string, capture: Capture, previous = false, note = '') {
  card = limit(card, 12000, '[truncated, full card in ' + note + ']')
  const earlier = capture.pointerBytes || !capture.path ? 'Earlier card, may be outdated.' : 'Earlier card, may be outdated; the snapshot below is newer.'
  return (focus ? focus + '\n\n' : '') + SUMMARY +
    (card ? '\n\n' + (previous ? earlier : 'Session handoff card:') + '\n' + card : '') +
    (capture.pointerBytes ? '\n\nTranscript pointer saved at ' + capture.path + ':\n' + capture.text :
      capture.path ? '\n\nVerbatim state snapshot (newest first, saved at ' + capture.path + '):\n' + capture.text : '') +
    (capture.transcript ? '\n\nFull transcript: ' + capture.transcript + '. If a detail is missing, read it from there instead of guessing.' : '')
}

const shortened = '[truncated, full text in transcript]'
function limit(text: string, max: number, suffix = shortened) {
  return text.length <= max ? text : text.slice(0, max - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
}

// Quoted values can span lines. Unquoted values include spaces up to the line break.
const assignmentValue = /(?:"(?:\\[\s\S]|[^"\\])*(?:"|(?![\s\S]))|'(?:\\[\s\S]|[^'\\])*(?:'|(?![\s\S]))|[^\r\n]*)/.source
const envAssignment = new RegExp(/^([ \t]*(?:export[ \t]+)?[\w.-]+[ \t]*=(?!=)[ \t]*)/.source + assignmentValue, 'gm')
const upperAssignment = new RegExp(/^([ \t]*(?:export[ \t]+)?[A-Z_][A-Z0-9_]*[ \t]*=(?!=)[ \t]*)/.source + assignmentValue, 'gm')
// Keep whole-line masking for legacy assignments, except ordinary names and counters.
const ordinaryName = /(?:author|authority|keyword|tokenizer|(?:keys|tokens)(?=[ \t]*[=:][ \t]*\d+[ \t]*$)|keyboard|key_name|token_?count|tokens(?:Before|After)|(?:input|output|total|max|cache_read_input|cache_creation_input)_tokens|--passwd|--pwd)[ \t]*[=:]/.source
const secretAssignment = new RegExp('^(' + /[ \t]*(?:export[ \t]+)?/.source + '(?!' + ordinaryName + ')' +
  /(?=[\w.-]*(?:secret|token|key|password|passwd|pwd|auth|credential))[\w.-]+[ \t]*[=:](?!=)[ \t]*/.source + ')' + assignmentValue, 'gim')
const quoted = /"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)/.source
const option = new RegExp(/((?:--(?:[\w-]{1,64}[-_]|api|access|private|secret|client)?(?:token|key|secret|password|passwd|pwd)|\bauthorization)\b["']?(?:[ \t]*[=:][ \t]*|[ \t]+))(?:Basic[ \t]+|Bearer[ \t]+)?/.source +
  '(?:' + quoted + '|\\S+)', 'gi')
// An unquoted value can run into the next assignment, as in key=1,password="...".
const secretSuffix = new RegExp(/((?<![\w-])[\w-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTHORIZATION)["']?[ \t]*[=:]\s*)/.source +
  String.raw`(?:${quoted}|[^\s"']+(?:(?<=(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTHORIZATION)[=:])\s*(?:${quoted}))?)`, 'gi')
const cookieField = new RegExp(/(\b(?:set-)?cookie["'][ \t]*:\s*)/.source +
  String.raw`(?:\[(?:${quoted}|[^\]"'])*(?:\]|$)|${quoted}|\S+)`, 'gi')
const cookieFlag = new RegExp(/((?:^|\s)(?:-b|--cookie)(?:[ \t]+|=))/.source + '(?:' + quoted + '|\\S+)', 'g')

// Only parse a value after checking its name. An outer object can contain other secret fields.
function redactFields(text: string) {
  const field = /(?<![\w.-])([\w.-]+)["']?[ \t]*[=:]\s*/g
  const value = new RegExp(quoted + /|[^\s"',;{}&]+/.source, 'y')
  let result = ''
  let start = 0
  for (let match; (match = field.exec(text));) {
    const name = match[1]!
    if (/^(?:token_?count|key_name)$/i.test(name)) continue
    const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    // Bare auth also names modules and scripts, so require auth=value or a quoted value.
    const auth = /^_?auth$/i.test(name) && (match[0].endsWith('=') || /["']/.test(text.charAt(field.lastIndex)))
    if (!auth && !/(?:^|[_.-])(?:secret|token|key|password|passwd|pwd|credentials?)(?:[_.-]|$)/i.test(parts)) continue
    value.lastIndex = field.lastIndex
    if (!value.test(text)) continue
    result += text.slice(start, field.lastIndex) + '[redacted]'
    start = field.lastIndex = value.lastIndex
  }
  return result + text.slice(start)
}

function redact(text: string) {
  // An explicitly pasted environment file can use arbitrary variable names.
  const assignment = /(?:^|[^\w])\.env\b/i.test(text) ? envAssignment : upperAssignment
  const masked = text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/^[ \t]*\x60{3,}(?:dotenv|\.?env)\b[^\n]*\n[\s\S]*?(?:\n[ \t]*\x60{3,}|(?![\s\S]))/gim, '[redacted]')
    .replace(assignment, '$1[redacted]')
    .replace(secretAssignment, '$1[redacted]')
    .replace(option, '$1[redacted]')
    .replace(/(\b[a-z][\w+.-]{0,31}:\/\/[^/\s:@]+:)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(?<![\w-])(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{35}|glpat-[\w-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|sbp_[a-f0-9]{40}|sb_secret_[\w-]{16,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|ya29\.[\w-]{20,}|SG\.[\w-]{16,}\.[\w-]{16,}|xapp-\d+-[A-Za-z0-9-]{8,}|https:\/\/hooks\.slack(?:-gov)?\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9_-]+|https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+)/g, '[redacted]')
    .replace(/(?:(?<![\w-])|(?<=\/bot))\d{6,10}:[A-Za-z0-9_-]{35}(?![\w-])/g, '[redacted]')
    .replace(secretSuffix, '$1[redacted]')
    .replace(cookieField, '$1[redacted]')
    .replace(/(?:^|[ \t;&|])curl\b(?:\\\r?\n|[^"';&|\r\n]|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*')*/gm,
      command => command.replace(cookieFlag, '$1[redacted]'))
    .replace(/('(?:set-)?cookie:[ \t]*)[^'\r\n]*|("(?:set-)?cookie:[ \t]*)(?:\\[^\r\n]|[^"\\\r\n])*|(\b(?:set-)?cookie:[ \t]*)[^\r\n]*/gi, '$1$2$3[redacted]')
  return redactFields(masked)
}

type Task = { content: string; status: string }
function tasks(items: Partial<Task>[]): Task[] {
  return items.filter((t): t is Task => typeof t?.content === 'string' && typeof t.status === 'string')
}

function updatePlan(plan: Task[], input: Record<string, unknown>) {
  const at = (n: unknown) => typeof n === 'number' && Number.isInteger(n) ? plan[n - 1] : undefined
  if (Array.isArray(input.done)) {
    for (const n of input.done) {
      const task = at(n)
      if (task) task.status = 'completed'
    }
  }
  const start = at(input.start)
  if (start) {
    for (const task of plan) if (task.status === 'in_progress') task.status = 'completed'
    start.status = 'in_progress'
  }
  if (input.advance === true) {
    const current = plan.findIndex(task => task.status === 'in_progress')
    if (current < 0) return
    plan[current]!.status = 'completed'
    const next = plan.find((task, i) => i > current && task.status === 'pending')
    if (next) next.status = 'in_progress'
  }
}

export function absolutePath(file: string, cwd: string) {
  const absolute = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/
  if (!absolute.test(file) && (!absolute.test(cwd) || /^~[\\/]/.test(file))) return ''
  const joined = absolute.test(file) ? file : cwd + '/' + file
  const path = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(joined) ? joined.replace(/\\/g, '/') : joined
  const root = path.match(/^(?:[A-Za-z]:\/|\/\/|\/)/)![0]
  const parts: string[] = []
  for (const part of path.slice(root.length).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return root + parts.join('/')
}

export function parseSnapshot(tail: string, cwd = '', home = '') {
  let omitted = false
  const humans: string[] = []
  const edits: { path: string; id?: string }[] = []
  const failed = new Set<string>()
  const commands: string[] = []
  let todos: Task[] = []
  let desktopPlan = false
  const created = new Map<string, Task>()
  const pendingTasks = new Map<string, { name: string; input: Record<string, unknown> }>()
  let sequence = 0
  let assistant = ''
  for (const line of tail.split('\n')) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.type !== 'user' && row?.type !== 'assistant') continue
    if (row.isSidechain) continue
    const content = row.message?.content
    const blocks: { type?: string; id?: string; tool_use_id?: string; is_error?: boolean; content?: unknown; text?: string; name?: string; input?: Record<string, unknown> }[] =
      Array.isArray(content) ? content : []
    const text = typeof content === 'string' ? content :
      blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
    if (row.type === 'user') {
      for (const block of blocks) {
        if (block?.type !== 'tool_result' || !block.tool_use_id) continue
        if (block.is_error) failed.add(block.tool_use_id)
        const pending = pendingTasks.get(block.tool_use_id)
        if (!pending) continue
        pendingTasks.delete(block.tool_use_id)
        if (block.is_error) continue
        const { name, input } = pending
        if (name === 'TaskCreate' && typeof input.subject === 'string') {
          const resultId = typeof block.content === 'string' ? block.content.match(/Task #(\d+) created/i)?.[1] : undefined
          const id = String(row.toolUseResult?.task?.id ?? resultId ?? input.taskId ?? input.id ?? ++sequence)
          sequence = Math.max(sequence, Number(id) || 0)
          created.set(id, { content: input.subject, status: 'pending' })
        } else if (name === 'TaskUpdate' && input.taskId != null) {
          const id = String(input.taskId)
          const task = created.get(id) ?? { content: '#' + id, status: 'pending' }
          if (typeof input.subject === 'string') task.content = input.subject
          if (typeof input.status === 'string') task.status = input.status
          if (task.status === 'deleted') created.delete(id)
          else created.set(id, task)
        } else if (name === 'mcp__ccd_turn__update_plan' || name === 'update_plan') {
          const items = input.items ?? input.plan
          if (Array.isArray(items)) {
            todos = tasks(items.map(item => ({ content: item?.content ?? item?.step, status: item?.status })))
            desktopPlan = true
          }
          if (desktopPlan) updatePlan(todos, input)
        }
      }
      // Only messages a person typed: task notifications, subagent handbacks and hook text are left out.
      const kind = row.origin?.kind
      const start = text.trimStart()
      const human = kind === undefined
        ? !start.startsWith('<task-notification>') && !start.startsWith('<system-reminder>') && !start.startsWith('Another Claude session sent a message')
        : ['composer', 'human', 'bridge', 'sdk', 'unclassified', 'slack-ping'].includes(kind)
      if (human && !row.isCompactSummary && !row.message?.isCompactSummary &&
          !start.startsWith('This session is being continued from a previous conversation') &&
          !row.isMeta && !row.message?.isMeta && text.trim() && (kind === 'composer' || !start.startsWith('Stopover:')) &&
          !start.startsWith('This session was compacted by Stopover')) {
        humans.push(limit(redact(text), 20000))
        if (humans.length > 32) {
          humans.shift()
          omitted = true
        }
      }
      continue
    }
    if (text.trim()) assistant = text
    for (const b of blocks) {
      if (b?.type !== 'tool_use' || !b.input) continue
      const input = b.input
      if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name ?? '')) {
        const path = input.file_path ?? input.notebook_path
        if (typeof path === 'string' && path) {
          const file = home && /^~[\\/]/.test(path) ? home + path.slice(1) : path
          const full = absolutePath(file, typeof row.cwd === 'string' ? row.cwd : cwd)
          if (full) edits.push({ path: full, id: b.id })
          else omitted = true
        }
      } else if (b.name === 'Bash' && typeof input.command === 'string') {
        const command = /(?:^|[^\w])\.env(?:\b|[.-])/i.test(input.command) ? '[redacted .env command]' : redact(input.command)
        commands.push(limit(command, 2000))
      } else if (b.id && b.name && ['TaskCreate', 'TaskUpdate', 'mcp__ccd_turn__update_plan', 'update_plan'].includes(b.name)) {
        pendingTasks.set(b.id, { name: b.name, input })
      } else if (b.name === 'TodoWrite' && Array.isArray(input.todos)) {
        todos = tasks(input.todos)
        desktopPlan = false
      }
    }
  }
  const files = new Set<string>()
  for (const edit of edits) {
    if (edit.id && failed.has(edit.id)) continue
    files.delete(edit.path)
    files.add(edit.path)
  }
  assistant = redact(assistant)
  if (assistant.length > 6000) assistant = shortened + assistant.slice(shortened.length - 6000).replace(/^[\uDC00-\uDFFF]/, '')
  return { humans, files: [...files].slice(-40).map(redact), commands: commands.slice(-15),
    ...(omitted || files.size > 40 || commands.length > 15 ? { omitted: true } : {}),
    todos: [...todos, ...created.values()].map(t => redact('[' + t.status + '] ' + t.content)),
    assistant }
}

export function snapshotMarkdown(tail: string, cwd = '', partial = false, home = '') {
  const { humans, files, commands, todos, assistant, omitted } = parseSnapshot(tail, cwd, home)
  const latest = humans.pop()
  const sections = [
    ['Latest user message', latest],
    ['Open tasks', todos.filter(task => !/^\[(completed|deleted|cancelled|canceled)\]/.test(task)).join('\n')],
    ['Last assistant reply', assistant],
    ['Earlier user messages (newest first)', humans.reverse().join('\n\n')],
    ['Files edited (newest first)', files.reverse().join('\n')],
    ['Bash commands (newest first)', commands.reverse().map(command => '- ' + command).join('\n')],
  ].filter(([, text]) => text).map(([title, text]) => ({ title: '## ' + title + '\n', text: text! }))
  if (!sections.length) throw Error('Empty snapshot')
  const prefix = partial || omitted ? shortened + '\n\n' : ''
  let budget = 64000 - prefix.length - sections.reduce((n, s) => n + s.title.length + 2, 0)
  // Keep the latest request intact. Trim the oldest messages before other sections.
  budget -= latest?.length ?? 0
  const rest = sections.slice(latest ? 1 : 0)
  const earlier = rest.find(s => s.title.startsWith('## Earlier'))
  if (earlier) {
    const excess = rest.reduce((n, s) => n + s.text.length, 0) - budget
    if (excess > 0) earlier.text = limit(earlier.text, Math.max(shortened.length, earlier.text.length - excess))
  }
  const bySize = rest.sort((a, b) => a.text.length - b.text.length)
  for (const [i, section] of bySize.entries()) {
    const max = Math.floor(budget / (bySize.length - i))
    if (section.title.startsWith('## Files') && section.text.length > max) {
      const end = section.text.lastIndexOf('\n', max - shortened.length - 1)
      section.text = (end < 0 ? '' : section.text.slice(0, end + 1)) + shortened
    } else section.text = limit(section.text, max)
    budget -= section.text.length
  }
  return prefix + sections.map(s => s.title + s.text).join('\n\n') + '\n'
}
