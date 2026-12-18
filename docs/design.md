# Stopover 1.3.0 design

Stopover saves a session note on request. Auto mode saves a note and requests compaction at the alert limit or after a long idle period. Stopover records a snapshot and prepares a reminder when the engine compacts a conversation.

## Principles

1. Pass engine compactions through unchanged. For a `session.compact` event with an `auto` or `precompute` trigger, or a `manual` trigger without a Stopover marker, call `next(e)` with the original event. Adding instructions to these compactions makes the engine discard its precomputed summary ("ready summary no longer fits").
2. Stopover requires a card verified on disk before it compacts or hands off a session.
3. Stopover uses the current Claude Code session and makes no network requests of its own.
4. Each Stopover message visible in the chat is a single line in the user's language. The model receives detailed instructions as hidden context.
5. Keep user settings to a minimum and use fixed internal rules.

## Settings

| Key | Type | Default | Behavior |
|---|---|---|---|
| `meter` | string `threshold` \| `always` | `threshold` | Controls whether to show the plain context row. |
| `mode` | string `manual` \| `auto` | `manual` | Only `auto` schedules notes followed by compaction. Unknown values fall back to `manual`. |
| `compactAt` | number | 250000 | The value must be a positive safe integer. If the engine passes a string, `settings()` converts it to a number only if it consists entirely of digits. Stopover computes the effective threshold using the rules below. |
| `handoffFile` | string | empty | An absolute path or a home-relative path starting with `~`. Stopover expands `~` using `HOME`, then `USERPROFILE` if `HOME` is unset. If the path is empty or invalid, including `~user/`, Stopover creates `~/.claude/stopover/notes/<proje>-<hash>.md`. It replaces characters matching `[^A-Za-z0-9._-]` in the project name with `-` and uses `root` for an empty name. A short hash of the full working directory distinguishes projects with the same name. |
| `language` | string `auto` \| `en` \| `tr` | `auto` | In `auto`, Stopover uses `tr` if the `language` field in `~/.claude/settings.json` is `tr`, `tr-TR`, `turkish`, or `türkçe`, ignoring case. It uses `en` if it cannot read the setting or the setting specifies another language. |

Other tuning values are internal constants (see below).

## Internal constants

- Stopover measures the compaction window locally with `$.session.usage({ breakdown: 'summary' })` when the session starts, when it loads, and after each successful compaction. It caches the result for one minute per session and retries after 30 seconds if the read fails. The first value at session start may be the model default if account settings have yet to load. After the cache expires, Stopover refreshes it on the first use.
- `W` is `context.breakdown.rawMaxTokens`. If the measurement fails or the field is absent, Stopover uses `context.window`. If engine auto-compaction is enabled, Stopover uses `autoCompactThreshold` for `engineAt`.
- The effective threshold is `threshold = min(compactAt, floor(W * 0.6), engineAt - 60000)`. Omit terms that depend on an unknown `W` or `engineAt`.

## Engine behavior and relay

Claude Code can skip a plugin's own hooks on re-entry. Stopover depends on `stopover-relay` to supply hidden instructions through `prompt.submit`. The relay exposes `armPrompt`, `disarm` and `status` through `engine.create`. It consumes a matching prompt once. Cancellation clears the pending instruction.

## Features

### 1. Banner (AbovePrompt)

At or above the effective threshold the row shows `Context 312K / 250K · past the alert limit` or `Bağlam 312K / 250K · uyarı sınırı geçildi`. While idle it offers Compact & continue and Start fresh. Hide dismisses the row until the next threshold crossing. Sending a regular message also dismisses it. With `meter` set to `always`, a plain row and Settings remain visible below the threshold or after dismissal. The row stays hidden immediately after compaction.

Settings toggles the panel for this session. Each available row after the main row shows the next item.

1. Alert offers 150K, 250K, 400K and 600K. The saved limit is selected. Dimmed presets show the model's maximum when pressed. While idle, Just save a note shares this row or takes the next row on narrow screens.
2. Mode offers Manual and Auto. The selected button uses the primary variant.
3. History shows up to three outcomes with local times, newest first. Counts appear when both token measurements are available. The panel caches the list for 30 seconds and invalidates it on each log write.

Stopover finds the `compactAt` and `mode` rows by key and provider in `$.config.list()` and writes the selected key with `$.config.set()` for all sessions. A refusal leaves the value in place and displays the reason. A successful write can reload the plugin. The panel state, background shell IDs and pending confirmation live in session memory across reloads. The first activation to claim the confirmation shows it once.

The card key, post-compaction flag, `autoNoted` and pending reminder persist in the transcript. Older transcripts default to `autoNoted: false`. A legacy session mode cannot override the plugin setting.

### Automatic notes and compaction

Each main-agent `turn.complete` cancels the previous wait. Stopover skips its own card turns and interrupted cards. In Auto mode, with no job running, it chooses one timer based on the current token count.

- At or above the effective limit, only an uninterrupted answer with `autoNoted: false` starts `autoTimer`. It waits three seconds (`trigger: limit`). If blocked, it leaves the next answer eligible.
- Below the limit, any turn ending with at least `IDLE_MIN` (200,000 tokens) starts `idleTimer` for `IDLE_NOTE_DELAY` (45 minutes, `trigger: idle`). This leaves time for the note while a one-hour cache is still warm. If blocked, Stopover checks again at five-minute intervals, at most twice.

Typing, a human prompt submission or a new main turn cancels the wait. So do a work reset, `/clear`, a session change, switching to Manual and successful engine compaction. If the computer sleeps and Claude Code compacts first, `official()` handles it. A `precompute` event alone leaves the timer running.

The callback checks the session ID and generation, Auto mode and current usage against the applicable minimum. It requires an idle session, an empty prompt box and no active job, tool or background shell. When these checks pass, Stopover sets `autoNoted` and launches the same `manual` job as Compact & continue, without a consent string. A failed attempt still counts for that crossing. An attempt the user stops by typing or sending a message does not. The flag resets below the limit, on successful compaction, on `/clear` and in a new session.

Both timers log `kind: auto-compact` and include `trigger` on every event. After `started`, Stopover saves the snapshot. If the triggering answer updated the session's section in the same file, Stopover logs `card:reused` and skips the model turn regardless of cache temperature. Otherwise it requests and verifies a card. Both paths recheck the block and snapshot before compaction and use the same desktop queue. Success logs `compacted:summarizer`. Neither path runs `/clear`.

### 2. Commands

- `/stopover` shows context size and the effective limit, followed by the mode, note path and up to five recent entries with local dates and times.
- `/stopover-note` and Just save a note start a `note` job. Stopover checks ownership and verifies the card, stores the `cardKey` and logs `saved:note`. It skips the snapshot and leaves the conversation open. A background shell can keep running.
- `/stopover-compact [focus]` (`/stopover-compact [neyi korusun]`) writes and verifies the card, then compacts the session.
- `/stopover-handoff` normally writes the card following the project's closing protocol. After verification, it runs `/clear`. It runs only when a person typed it: in the terminal, over Remote Control, or in an Agent SDK host such as the desktop app. Task notifications, schedules, other sessions and plugins get `cancelled`.

If the handoff was requested at most two minutes ago and the start event reports `source === 'clear'`, Stopover associates the card and its path with the new session ID. In this engine version, `classic.SessionStart` reports the source after `/clear`. The same check applies to `session.start` if it carries a source. The pending handoff survives the session reset and still requires the clear event even if the session ID changes. If the source is `resume` or any other value, or if the request expires, Stopover drops the handoff and logs `skipped:handoff-not-cleared`.

Stopover adds the card to the first user prompt as hidden context. It consumes the reminder only after `next` succeeds in `prompt.submit`. If the result is `drop`, the reminder stays pending for the next prompt.

### 3. Card turn

A requested action checks for ongoing tools and unsent text. Background shells block compaction and handoff. Stopover counts Bash tasks and reconciles notifications with the shell list in `classic.Stop`. Tool calls pass through to the engine.

For handoff, a cold cache means `warm(u, now)` is false. At the start of a main turn, Stopover reads the unique section for the stored session key. At the end of an answered turn, it compares the body with the starting version. Only a changed, nonempty section qualifies. A later answer without a change or a failed card verification clears freshness. Aborted turns and subagent answers cannot make a card fresh.

With a cold cache, Stopover checks that the session and note path still match and reads the section again. If the same block is on disk, it logs `card:reused` and enters the usual `/clear` flow without a model turn. A warm cache, unknown key, missing or ambiguous section, or stale block takes the normal card path.

If the custom note does not exist yet, the card turn starts with empty content. The model can create the file during this turn. If the file is still absent at the end of the turn, Stopover suggests checking the folder and write permissions. Stopover stops if it cannot read the note or if only an iCloud placeholder (`.ad.md.icloud`) exists. These errors produce a single line for the user and a `failed:` audit entry. The placeholder case logs `failed:card-read`.

Stopover submits the card prompt with `$.prompt.submit({ text, consent })`. The `text` field is a single line in the user's language.

| Action | English | Turkish |
|---|---|---|
| Just save a note | `Stopover: saving a session note.` | `Stopover: oturum notu alınıyor.` |
| Auto at the limit | `Stopover: past the alert limit. Saving a note, then compacting the conversation.` | `Stopover: bağlam uyarı sınırını geçti. Önce not alınıyor, sonra sohbet özetlenecek.` |
| Auto after inactivity | `Stopover: the session has been idle. Saving a note, then compacting the conversation.` | `Stopover: oturum uzun süredir boşta. Önce not alınıyor, sonra sohbet özetlenecek.` |
| Compact & continue | `Stopover: saving a note first, then compacting.` | `Stopover: önce not alınıyor, sonra sohbet özetlenecek.` |
| Start fresh | `Stopover: saving a note first, then starting a fresh session.` | `Stopover: önce not alınıyor, sonra yeni oturum açılacak.` |

Before submitting the card prompt, Stopover calls `armPrompt({ text, context })`. The relay adds the instruction only if `origin.kind === 'plugin'`, `origin.name === 'stopover'`, and the text matches the pending card prompt. If the relay is absent, Stopover makes the same check in its own `prompt.submit` hook. After `next({ ...e, context: [...(e.context ?? []), talimat] })` returns, Stopover marks the prompt as `injected` if the returned `context` contains the instruction (`talimat`). If the hook fails to run or the instruction is removed, Stopover appends the instruction to the card prompt text, resubmits it once, and logs `card:inline`. If the user has pressed Enter and cancelled the card in the meantime, `drop` stops the delayed card prompt.

The instructions are generic and contain no project-specific names.

- "Update this session's section in the handoff note at `<path>`. If the project's own instructions define a session card or closing protocol, follow it. Otherwise use a section headed `## <YYYY-MM-DD HH:MM> · <short label> · <session id first 8>` with: what was done, what is open, the next step, ruled-out approaches, the last working command. Replace only this session's section."
- Update the existing card in place. Unless the project protocol specifies a different location, insert a new card just before the first `## ` heading. The introduction stays above the card. If the file has no `## ` heading, append the card. Verification works regardless of the card's location.
- Stopover adds the measured values to the instructions. "Measured now: context `<N>` tokens, threshold `<threshold>`. Use these numbers if you mention size."
- "Read the section back from disk to verify. Do nothing else."
- The reply format is "Reply with one short sentence in the user's language, then the two lines: `STOPOVER-CARD: <exact heading line>` and `STOPOVER-CARD-READY`."
- If the user supplied a focus, add "Keep in focus: `<focus>`".

Handoff requires `STOPOVER-HANDOFF-READY` as the final line. The heading in the reply must appear exactly once in the file, and the section content must have changed. If Stopover has a stored `cardKey`, the key at the end of the heading must match it. On the first save, Stopover accepts the first eight characters of the session ID. If the project uses a different key, the heading must be absent from the previous version of the file.

During the card turn, Stopover reads the note before and after each tool call in the current session. It checks each pair of reads that differs. Other sessions can rewrite or archive their cards between calls. If any read fails, Stopover compares the note from the start of the turn with the final version.

A `## ` section belongs to another session if its heading ends with a ` · ` separator followed by a `[a-f0-9-]{8}` key different from the current session's key. For each comparison, the number of cards for each other session's key must stay the same or increase. Text outside the cards, including YAML front matter and the introduction, must stay intact. If either check fails, Stopover logs `failed:card-others-changed` and stops with a one-line notice.

Once Stopover verifies the card, it checks only that the current session's section still matches the verified version. This check runs just before compaction, when the desktop queue runs the command, and on each `/clear` attempt.

Stopover recognizes a UTF-8 BOM before the first heading. It ignores differences between CRLF and LF, trailing whitespace on lines, and blank lines at the end of the file when checking for content changes. Those differences alone do not count as a card update. If token counts matching `\d+(\.\d+)?\s?[KkMm]` in the card differ from the measured count by more than 25%, the card remains valid and Stopover logs `card:numbers-mismatch`.

### 4. Compact & continue

Stopover writes and verifies a snapshot before submitting the card prompt. The filename ends in `-manual.md` so an engine snapshot taken in the same millisecond has its own path. Once the card passes verification, Stopover rechecks the snapshot and note. It includes the verified block, snapshot and transcript path in the summarizer instructions, along with any focus the user supplied. It calls `$.session.compact({ instructions })` and records `compacted:summarizer` on success.

If the desktop host cannot compact here, Stopover queues `/compact stopover-<n>-<n>`. The matching manual event consumes the marker once, rechecks the card and snapshot, and forwards the instructions to the summarizer. An unmatched or cancelled marker cannot trigger another summary. The queue expires after two minutes.

The snapshot uses the last 4 MiB of the transcript and fits in 24,000 characters. It keeps up to 20,000 characters of the latest user message and 2,000 of each earlier message. It skips engine summaries, trims the oldest messages first and masks common secret formats before trimming. It includes tasks from `TaskCreate`, `TaskUpdate` and `update_plan`, plus recent files and commands.

### 5. Engine compactions

For `auto` and unmarked `manual` events, Stopover reads the transcript and prepares a snapshot in memory. It then passes the event unchanged to `next(e)`. Only after successful compaction does it write the snapshot to `~/.claude/stopover/snapshots/<session>/<zaman>.md` and add this hidden reminder to the next user message. "This session was compacted. Snapshot: `<path>`. Handoff note: `<path>`. Full transcript: `<path>`. Read them before guessing a missing detail." Stopover passes `precompute` straight to `next(e)`.

When the engine compacts during a card turn in the same session, Stopover keeps the card and verifies the answer as usual. Handoff continues to `/clear`. Just save a note still logs `saved:note`. Compact & continue and Auto skip the snapshot recheck and log `saved:engine-compacted` once the card passes verification. If the card already passed and the summary is pending or queued, Stopover cancels the pending work and reports the same outcome. Late callbacks cannot log a second outcome.

### 6. Audit log

`~/.claude/stopover/log.jsonl` keeps the last 2,000 events. Each line has `at`, `session`, `kind`, `result`, `tokensBefore` and `tokensAfter`. Automatic attempts also include `trigger`. Unknown counts are null. Each attempt logs `started` before its snapshot or prompt. Both history views hide those entries and still recognize older automatic compactions and `auto-note` saves.

Each attempt ends with a success, a `failed:*` error or a `skipped:*` reason. A new user turn logs `skipped:user-turn`, typing logs `skipped:edit` and a session reset logs `skipped:session-changed`. A pending handoff survives the reset caused by `/clear` so only the binding event records `cleared`. If no start event arrives within two minutes of the first clear attempt, Stopover logs `skipped:handoff-not-cleared`. See [the result codes](stopover-spec.md) for other outcomes.

## Testing

```sh
claude plugin validate .
claude plugin validate relay
claude plugin test .
claude plugin test relay
node --test tests/
```
