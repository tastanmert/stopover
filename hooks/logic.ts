// Parts adapted from cache-maxxing (MIT) by 5m0k3: https://github.com/5m0k3/cache-maxxing
import type { PluginOptions, SessionState, SessionUsage } from 'claude-code'
import type { StopoverSession } from '../types'
import type { Job } from './runtime'
import { messages } from './i18n'
import type { Language } from './i18n'

export const MINUTE = 60_000
export type Settings = {
  language: Language | 'auto'
  mode: 'manual' | 'auto'
  meter: 'threshold' | 'always'
  compactAt: number
  handoffFile: string
}

export function settings(options: PluginOptions): Settings {
  const { mode, meter, language, compactAt, handoffFile } = options
  const path = typeof handoffFile === 'string' ? handoffFile.trim() : ''
  const limit = typeof compactAt === 'string' && /^\d+$/.test(compactAt.trim()) ? Number(compactAt) : compactAt
  return {
    mode: mode === 'auto' ? mode : 'manual',
    meter: meter === 'always' ? meter : 'threshold',
    language: language === 'en' || language === 'tr' ? language : 'auto',
    compactAt: typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : 250000,
    handoffFile: /^(?:\/|[A-Za-z]:[\\/]|\\\\|~(?:[\\/]|$))/.test(path) && !/[\r\n]/.test(path) ? path : '',
  }
}

export function detectLanguage(value: unknown): Language {
  return typeof value === 'string' && ['tr', 'tr-tr', 'turkish', 'türkçe'].includes(value.trim().toLowerCase().replace('i\u0307', 'i')) ? 'tr' : 'en'
}

export const initial: StopoverSession = {
  mode: null, paused: false, cardKey: null, automatic: 0, gateDisabled: false, idleSince: null, afterCompact: false, reminder: null,
}

export function checked(s: StopoverSession) {
  if (!s || ![null, 'manual', 'auto'].includes(s.mode) || typeof s.afterCompact !== 'boolean' ||
      (s.paused !== undefined && typeof s.paused !== 'boolean') ||
      (s.gateDisabled !== undefined && typeof s.gateDisabled !== 'boolean') ||
      !Number.isSafeInteger(s.automatic) || s.automatic < 0 ||
      (s.idleSince !== null && !Number.isSafeInteger(s.idleSince)) ||
      (s.cardKey !== null && typeof s.cardKey !== 'string') ||
      (s.reminder !== null && typeof s.reminder !== 'string')) throw Error('Invalid session')
  return s.paused === undefined ? { ...s, paused: false } : s
}

export function tokens(n: number) {
  if (n >= 1000000) return String(Math.round(n / 10000) / 100) + 'M'
  if (n >= 1000) return String(Math.round(n / 100) / 10) + 'K'
  return String(n)
}

export function desktopFallback(status: SessionState['status'] | undefined, error: unknown) {
  return status === 'idle' || (status === undefined && String(error).includes('compaction here runs inside a turn'))
}

export function warm(u: SessionUsage, now: number) {
  const cache = u.promptCache
  return cache?.isWarm === true && cache.expiresAt !== undefined && now < cache.expiresAt
}

export type EngineLimits = { window: number; engineAt?: number }

export function maxThreshold(u: SessionUsage, engine?: EngineLimits) {
  const window = engine?.window ?? u.context.window
  const limit = window > 0 ? Math.floor(window * 0.6) : Infinity
  return engine?.engineAt === undefined ? limit : Math.min(limit, engine.engineAt - 60000)
}

export function threshold(u: SessionUsage, s: Settings, engine?: EngineLimits) {
  return Math.min(s.compactAt, maxThreshold(u, engine))
}

export function shellOverrideAt(engine?: EngineLimits) {
  return engine?.engineAt === undefined ? Infinity : engine.engineAt - 25000
}

export function gateAt(u: SessionUsage, s: Settings, engine?: EngineLimits) {
  const limit = threshold(u, s, engine)
  if (engine?.engineAt !== undefined) return Math.max(limit, engine.engineAt - 40000)
  const window = engine?.window ?? u.context.window
  return Math.max(limit, Math.min(limit * 1.4, window > 0 ? window * 0.85 : Infinity))
}

export function meter(u: SessionUsage, now: number, s: Settings, language: Language, engine?: EngineLimits) {
  const t = messages[language]
  const n = u.context.tokens
  const cache = u.promptCache
  const left = cache?.expiresAt === undefined ? undefined : Math.ceil((cache.expiresAt - now) / MINUTE)
  const cold = !!cache && (!cache.isWarm || (left !== undefined && left <= 0))
  const cacheText = cold ? t.cold : left === undefined ? t.unknown : t.remaining(left)
  const limit = threshold(u, s, engine)
  const text = t.context(n === undefined ? '?' : tokens(n), tokens(limit))
  const level = n === undefined || n < limit ? 0 : n >= gateAt(u, s, engine) ? 2 : 1
  if (cold && (n ?? 0) >= 150000) {
    // Round the 12.5 tie to even, as in the 5-minute example.
    const ratio = (cache.ttl === '5m' ? 1.25 : 2) / 0.1
    return { text, cacheText, row: t.cost(ratio === 12.5 ? 12 : Math.round(ratio)), level, cold: true }
  }
  return { text, cacheText, row: level ? cold ? text + ' · ' + t.cold : text : null, level, cold: false }
}

export function planAt(u: SessionUsage, now: number, s: Settings, idle: number, immediate = false, engine?: EngineLimits) {
  const end = u.promptCache?.expiresAt
  if (!warm(u, now) || end === undefined || (u.context.tokens ?? 0) < threshold(u, s, engine)) return null
  // Work after the gate does not wait for the cache to expire: it starts right away while the cache is warm.
  const at = immediate ? idle : Math.max(idle + 2 * MINUTE, u.promptCache?.ttl === '5m' ? 0 : end - 10 * MINUTE)
  return at < end ? at : null
}

const MAINTENANCE = "The most recent Stopover card turn was an automatic maintenance step, not a user request; do not treat it as the user's latest instruction."
export const SUMMARY = `Preserve, in this order:
1. The user's current goal and their last request, quoted verbatim.
2. Decisions, rules and constraints the user stated in this session, verbatim where short.
3. Files created or changed (full paths), branch, commits, PRs.
4. Open problems: failing tests by name, exact error messages, what is red or green.
5. Approaches tried and ruled out, each with the reason.
6. The exact next step.
Drop raw tool output, resolved debugging, and file contents that can be re-read from disk.` + '\n' + MAINTENANCE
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
  const lines = answer.replace(/[\r\n]+$/, '').split(/\r?\n/)
  const line = lines.at(-2)
  if (lines.at(-1) !== marker || !line?.startsWith('STOPOVER-CARD: ## ')) return
  const heading = line.slice('STOPOVER-CARD: '.length)
  if (heading.slice(3).trim()) return heading
}

function headingKey(heading: string) {
  return heading.includes(' · ') ? heading.split(' · ').at(-1)!.trim() : ''
}

function section(text: string, heading: string, knownKey?: string) {
  text = text.replace(/^\uFEFF/, '')
  const headings = [...text.matchAll(/^#{1,2} [^\r\n]*/gm)]
  const matches = headings.filter(m => m[0].startsWith('## ') &&
    (m[0] === heading || (knownKey && m[0].endsWith(' · ' + knownKey))))
  const ownKey = knownKey ?? headingKey(heading)
  const others = new Map<string, number>()
  let card: { block: string; body: string } | undefined
  let rest = ''
  let start = 0
  for (const [i, match] of headings.entries()) {
    if (!match[0].startsWith('## ')) continue
    const end = headings[i + 1]?.index ?? text.length
    if (matches.length === 1 && match === matches[0]) {
      const block = text.slice(match.index, end).trimEnd()
      card = { block, body: block.slice(match[0].length).trim() }
    } else {
      const key = headingKey(match[0])
      if (key === ownKey || !/^[a-f0-9-]{8}$/.test(key)) continue
      others.set(key, (others.get(key) ?? 0) + 1)
    }
    rest += text.slice(start, match.index)
    start = end
  }
  return { card, others, rest: rest + text.slice(start) }
}

function cleanLines(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trimEnd()
}

export function sameNote(a: string, b: string) {
  return a === b || cleanLines(a) === cleanLines(b)
}

function normalizeRest(text: string) {
  return cleanLines(text).replace(/\n{3,}/g, '\n\n').trimStart()
}

function preserved(previous: ReturnType<typeof section>, current: ReturnType<typeof section>) {
  for (const [key, count] of previous.others) {
    if ((current.others.get(key) ?? 0) < count) return false
  }
  return normalizeRest(current.rest) === normalizeRest(previous.rest)
}

export type CardWindow = { pre: string; post: string }

export function verifyCard(before: string, after: string, heading: string, knownKey?: string, windows?: CardWindow[]) {
  const current = section(after, heading)
  if (!current.card?.body) return { error: 'failed:card' }
  const previous = section(before, heading, knownKey)
  const intact = windows === undefined ? preserved(previous, current) :
    windows.every(({ pre, post }) => preserved(section(pre, heading, knownKey), section(post, heading)))
  if (!intact) return { error: 'failed:card-others-changed' }
  if (previous.card && sameNote(current.card.body, previous.card.body)) return { error: 'failed:card' }
  return { block: current.card.block }
}

export function recheckCard(after: string, block: string) {
  const heading = block.split(/\r?\n/, 1)[0]!.trimEnd()
  const current = section(cleanLines(after), heading)
  if (!current.card || !sameNote(current.card.block, block)) return 'failed:card'
}

export function mismatch(card: string, measured?: number) {
  if (measured === undefined) return false
  for (const match of card.matchAll(/(\d+(?:\.\d+)?)\s?([KkMm])\b/g)) {
    const n = Number(match[1]) * (match[2]!.toLowerCase() === 'k' ? 1000 : 1000000)
    if (Math.abs(n - measured) > measured * 0.25) return true
  }
  return false
}

export function ownedCardKey(before: string, heading: string, cardKey: string | null, id: string) {
  const key = headingKey(heading)
  if (!key) return null
  const lines = before.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (cardKey !== null && key !== cardKey) {
    // A project protocol may key cards by its own session id. Take the new key only for a
    // heading this turn added, and only while no section still carries the old key.
    const stale = lines.some(line => /^#{1,2} /.test(line) && headingKey(line) === cardKey)
    return stale || lines.includes(heading) ? null : key
  }
  if (cardKey !== null || key === id.slice(0, 8)) return key
  return lines.includes(heading) ? null : key
}

export function instructions(focus: string | undefined, card: string, capture: { path: string; transcript: string; text: string }) {
  return (focus ? focus + '\n\n' : '') + SUMMARY + '\n\nSession handoff card:\n' + card +
    '\n\nVerbatim state snapshot (newest first, saved at ' + capture.path + '):\n' + capture.text +
    '\n\nFull transcript: ' + capture.transcript + '. If a detail is missing, read it from there instead of guessing.'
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
