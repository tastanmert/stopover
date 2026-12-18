// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { PluginOptions, SessionState, SessionUsage } from 'claude-code'
import type { StopoverSession } from '../types'
import type { Job } from './runtime'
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
  handoffFile: string
}

export function settings(options: PluginOptions): Settings {
  const { meter, mode, language, compactAt, handoffFile } = options
  const path = typeof handoffFile === 'string' ? handoffFile.trim() : ''
  const limit = typeof compactAt === 'string' && /^\d+$/.test(compactAt.trim()) ? Number(compactAt) : compactAt
  return {
    meter: meter === 'always' ? meter : 'threshold',
    mode: mode === 'auto' ? 'auto' : 'manual',
    language: language === 'en' || language === 'tr' ? language : 'auto',
    compactAt: typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : 250000,
    handoffFile: /^(?:\/|[A-Za-z]:[\\/]|\\\\|~(?:[\\/]|$))/.test(path) && !/[\r\n]/.test(path) ? path : '',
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
    cardInterruptedAt: s.cardInterruptedAt, lastCompactAfter: s.lastCompactAfter ?? 0 }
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

export function warm(u: SessionUsage, now: number) {
  const cache = u.promptCache
  return cache?.isWarm === true && cache.expiresAt !== undefined && now < cache.expiresAt
}

export type EngineLimits = { window: number; engineAt?: number }

export function maxThreshold(u: SessionUsage | undefined, engine?: EngineLimits) {
  const window = engine?.window ?? u?.context.window ?? 0
  const limit = window > 0 ? Math.floor(window * 0.6) : Infinity
  return engine?.engineAt === undefined ? limit : engine.engineAt - 40000
}

export function threshold(u: SessionUsage | undefined, s: Settings, engine?: EngineLimits, lastCompactAfter = 0) {
  return Math.max(60000, lastCompactAfter + 40000, Math.min(s.compactAt, maxThreshold(u, engine)))
}

export function meter(u: SessionUsage, s: Settings, language: Language, engine?: EngineLimits, lastCompactAfter = 0) {
  const n = u.context.tokens
  const limit = threshold(u, s, engine, lastCompactAfter)
  const over = n !== undefined && n >= limit
  const suffix = over ? ' · ' + messages[language].over : ''
  const value = (n === undefined ? '?' : tokens(n)) + ' / ' + tokens(limit) + suffix
  const text = messages[language].context(n === undefined ? '?' : tokens(n), tokens(limit)) + suffix
  return { text, value, row: over ? text : null }
}

export const SUMMARY = `Preserve, in this order:
1. The user's current goal and their last request, quoted verbatim.
2. Decisions, rules and constraints the user stated in this session, verbatim where short.
3. Files created or changed (full paths), branch, commits, PRs.
4. Open problems: failing tests by name, exact error messages, what is red or green.
5. Approaches tried and ruled out, each with the reason.
6. The exact next step.
Drop raw tool output, resolved debugging, and file contents that can be re-read from disk.`
export const CARD_READY = 'STOPOVER-CARD-READY'
export const HANDOFF_READY = 'STOPOVER-HANDOFF-READY'

export function cardPrompt(path: string, id: string, n: number | undefined, limit: number, kind: Job['kind'], focus?: string) {
  return (kind === 'note'
    ? "Update only this session's section in the note at " + path + ". Follow the project's session card format if it has one. "
    : "Update this session's section in the handoff note at " + path + ". If the project's own instructions define a session card or closing protocol, follow it. ") +
    'Otherwise use a section headed `## <YYYY-MM-DD HH:MM> · <short label> · ' + id.slice(0, 8) +
    '` with: what was done, what is open, the next step, ruled-out approaches, the last working command. Replace only this session\'s section and leave every other part of the file unchanged. ' +
    "Update an existing section in place. Unless the project protocol says otherwise, put a new section immediately before the first `## ` heading in the file. If there is no `## ` heading, append it to the end of the file. " +
    'Unless that protocol says otherwise, use the Read and Edit (or Write) tools for the note, not shell commands. ' +
    'Take the date and time for the heading from the system clock, for example with `date "+%Y-%m-%d %H:%M"`. ' +
    'Measured now: context ' + (n ?? 'unknown') + ' tokens, threshold ' + limit + '. Use these numbers if you mention size. ' +
    (focus ? 'Keep in focus: ' + focus + '\n' : '') +
    'Read the section back from disk to verify. Do nothing else. ' +
    "Reply with one short sentence in the user's language, then the two lines: `STOPOVER-CARD: <exact heading line>` and `" +
    (kind === 'handoff' ? HANDOFF_READY : CARD_READY) + '`. Only send these lines after verification.'
}

export function cardHeading(answer: string, marker = CARD_READY) {
  const lines = answer.split(/\r?\n/).map(line => line.trim().replace(/^`+|`+$/g, '').trim())
  const end = lines.findLastIndex(line => line.startsWith(marker))
  return lines.slice(0, end < 0 ? lines.length : end).reverse()
    .map(line => /^STOPOVER-CARD:\s*`*(## .+?)`*$/.exec(line)?.[1]?.trimEnd()).find(Boolean)
}

export type Section = { heading: string; key: string; block: string; body: string }
export type Candidate = Section & { needsHint?: boolean }

export function sections(text: string): Section[] {
  text = text.replace(/^\uFEFF/, '').replace(/^---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*\r?$/m, (yaml, at) => at === 0 ? '' : yaml)
  const result: Section[] = []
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
    if (typeof from !== 'string' || !from || typeof to !== 'string') return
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
  const disk = sections(text).filter(p => p.body && p.key)
  let verified: Section | undefined
  if (hint !== undefined) {
    const matching = disk.filter(p => p.heading === hint.trimEnd() &&
      observed.some(change => sameNote(p.block, change.block)))
    if (matching.length === 1) verified = matching[0]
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

export function instructions(focus: string | undefined, card: string, capture: { path: string; transcript: string; text: string }) {
  return (focus ? focus + '\n\n' : '') + SUMMARY +
    (card ? '\n\nSession handoff card:\n' + card : '') +
    (capture.path ? '\n\nVerbatim state snapshot (newest first, saved at ' + capture.path + '):\n' + capture.text : '') +
    (capture.transcript ? '\n\nFull transcript: ' + capture.transcript + '. If a detail is missing, read it from there instead of guessing.' : '')
}

const shortened = '[truncated, full text in transcript]'
function limit(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - shortened.length).replace(/[\uD800-\uDBFF]$/, '') + shortened
}

function redact(text: string) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/g, 'Bearer [redacted]')
    .replace(/(?<![\w-])(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g, '[redacted]')
    .replace(/(\b\w*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD)["']?[ \t]*[=:]\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s"']+)/gi, '$1[redacted]')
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

export function parseSnapshot(tail: string) {
  const humans: string[] = []
  const files = new Set<string>()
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
          !start.startsWith('This session was compacted by Stopover') &&
          !blocks.some(b => b?.type === 'tool_result')) {
        if (humans.length) humans[humans.length - 1] = limit(humans.at(-1)!, 2000)
        humans.push(limit(redact(text), 20000))
        if (humans.length > 8) humans.shift()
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
          files.delete(path)
          files.add(path)
        }
      } else if (b.name === 'Bash' && typeof input.command === 'string') {
        commands.push(limit(redact(input.command).replace(/\r\n?|\n/g, ' \\n '), 300))
      } else if (b.id && b.name && ['TaskCreate', 'TaskUpdate', 'mcp__ccd_turn__update_plan', 'update_plan'].includes(b.name)) {
        pendingTasks.set(b.id, { name: b.name, input })
      } else if (b.name === 'TodoWrite' && Array.isArray(input.todos)) {
        todos = tasks(input.todos)
        desktopPlan = false
      }
    }
  }
  assistant = redact(assistant)
  if (assistant.length > 1500) assistant = shortened + assistant.slice(shortened.length - 1500).replace(/^[\uDC00-\uDFFF]/, '')
  return { humans, files: [...files].slice(-40).map(redact), commands: commands.slice(-15),
    todos: [...todos, ...created.values()].map(t => redact('[' + t.status + '] ' + t.content)),
    assistant }
}

export function snapshotMarkdown(tail: string) {
  const { humans, files, commands, todos, assistant } = parseSnapshot(tail)
  const latest = humans.pop()
  const sections = [
    ['Latest user message', latest],
    ['Tasks', todos.join('\n')],
    ['Last assistant reply', assistant],
    ['Earlier user messages (newest first)', humans.reverse().join('\n\n')],
    ['Files edited (newest first)', files.reverse().join('\n')],
    ['Bash commands (newest first)', commands.reverse().map(command => '- ' + command).join('\n')],
  ].filter(([, text]) => text).map(([title, text]) => ({ title: '## ' + title + '\n', text: text! }))
  if (!sections.length) throw Error('Empty snapshot')
  let budget = 24000 - sections.reduce((n, s) => n + s.title.length + 2, 0)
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
    section.text = limit(section.text, Math.floor(budget / (bySize.length - i)))
    budget -= section.text.length
  }
  return sections.map(s => s.title + s.text).join('\n\n') + '\n'
}
