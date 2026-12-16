# Stopover 1.0.5 design

Stopover aims to manage long Claude Code sessions without disrupting the user, following the official guidance to run `/compact` while the cache is warm and save a note and run `/clear` when the work is done. The interface uses the user's language (`tr` or `en`).

## Principles

1. Pass engine compactions through unchanged. For a `session.compact` event with an `auto` or `precompute` trigger, or a `manual` trigger without a Stopover marker, call `next(e)` with the original event. Adding instructions to these compactions makes the engine discard its precomputed summary ("ready summary no longer fits").
2. Stopover requires a card verified on disk before it compacts or hands off a session.
3. The conversation stays local and never goes to another model or an external API. Stopover makes no model requests to keep the cache warm.
4. Each Stopover message visible in the chat is a single line in the user's language. The model receives detailed instructions as hidden context.
5. Keep user settings to a minimum and use fixed internal rules.

## Settings

| Key | Type | Default | Behavior |
|---|---|---|---|
| `mode` | string `manual` \| `auto` | `manual` | Manual mode enables the banner and commands only. Auto mode runs the card turn and compaction automatically and enables the tool gate. |
| `meter` | string `threshold` \| `always` | `threshold` | Controls whether to show the plain context row. |
| `compactAt` | number | 250000 | The value must be a positive safe integer. If the engine passes a string, `settings()` converts it to a number only if it consists entirely of digits. Stopover computes the effective threshold using the rules below. |
| `handoffFile` | string | empty | An absolute path or a home-relative path starting with `~`. Stopover expands `~` using `HOME`, then `USERPROFILE` if `HOME` is unset. If the path is empty or invalid, including `~user/`, Stopover creates `~/.claude/stopover/notes/<proje>-<hash>.md`. It replaces characters matching `[^A-Za-z0-9._-]` in the project name with `-` and uses `root` for an empty name. A short hash of the full working directory distinguishes projects with the same name. |
| `language` | string `auto` \| `en` \| `tr` | `auto` | In `auto`, Stopover uses `tr` if the `language` field in `~/.claude/settings.json` is `tr`, `tr-TR`, `turkish`, or `türkçe`, ignoring case. It uses `en` if it cannot read the setting or the setting specifies another language. |

Other tuning values are internal constants (see below).

## Internal constants

- Stopover measures the compaction window locally with `$.session.usage({ breakdown: 'summary' })` when the session starts, when it loads, and after each successful compaction. It caches the result for one minute per session and retries after 30 seconds if the read fails. The first value at session start may be the model default if account settings have yet to load. After the cache expires, Stopover refreshes it on the first use.
- `W` is `context.breakdown.rawMaxTokens`. If the measurement fails or the field is absent, Stopover uses `context.window`. If engine auto-compaction is enabled, Stopover uses `autoCompactThreshold` for `engineAt`.
- The effective threshold is `threshold = min(compactAt, floor(W * 0.6), engineAt - 60000)`. Omit terms that depend on an unknown `W` or `engineAt`.
- When `engineAt` is known, the tool gate activates at `gateAt = max(threshold, engineAt - 40000)`. Otherwise it activates at `gateAt = max(threshold, min(threshold * 1.4, W * 0.85))`. If `W` is unknown or nonpositive, use `max(threshold, threshold * 1.4)`.
- An automatic card requires `tokens >= threshold` and a warm cache with at most 10 minutes remaining. The normal flow waits for at least two minutes of idle time. This wait is sufficient for a five-minute cache.
- Compaction does not start if the job is more than 120 seconds past its original scheduled time. Stopover suggests a handoff in the banner and logs `skipped:late`. Rescheduling keeps the original time for this check.
- Stopover runs at most two consecutive automatic card turns with compaction between user messages. After that, it only shows the banner.

## Engine behavior and relay

In a live test, the engine skipped Stopover's own hook for a Stopover-initiated `session.compact` event and reported `skipped: re-entry`. The same happened for `prompt.submit` from the timer. The hook did run when a manual command queued the prompt. Other plugins could receive these events.

Stopover installs `stopover-relay` as a dependency. The relay adds the `$.stopoverRelay` interface through `engine.create`. The relay consumes each request on its first match. On cancellation, `disarm()` clears both requests. Unmatched events pass through unchanged with `next(e)`.

## Features

### 1. Banner (AbovePrompt)

The main row shows text on the left and buttons on the right. Both the banner and `/stopover` show the effective `threshold`. When Stopover schedules a job, the row shows the minutes remaining, rounded up. While the job waits, it shows the number of active agents and shells or says that the turn needs to finish. Cancelling or starting the job clears the wait reason.

- At `tokens >= threshold`, the banner shows `Context 312K / 250K · Auto compact on` (`Bağlam 312K / 250K · Otomatik özet açık`) when auto compact is on. The buttons are Save and compact (Kaydet ve özetle), Save, new session (Kaydet, yeni oturum), and Hide (Gizle).
- If the cache is cold and `tokens >= 150000`, the banner shows `cache cold, next message costs ~12x` (`önbellek soğudu, sonraki mesaj ~12 kat pahalı`) with Save, new session and Hide. A cold turn writes the full context to the cache at 1.25 times the input price for a 5-minute TTL or 2 times the input price for a 1-hour TTL. A warm turn reads from the cache at 0.1 times the input price. The ratio is the write multiplier divided by 0.1, rounded to an integer. Stopover keeps no pricing table.
- In other cases, the default `threshold` setting keeps the banner hidden.

Hide (Gizle) hides the banner until the next threshold crossing or until the cache goes cold again. A regular chat message also hides it. With `meter` set to `always`, a plain row shows context size, limit and auto compact status below the threshold or after dismissal whenever the plugin is idle and the view allows the row. The row warns when the cache is cold. Cache time is available in `/stopover`.

Settings appears on both rows. Pressing it toggles the panel for this session in memory. The panel uses the rows left in `maxRows` after the main row, in this order.

1. Auto compact (On or Off) and Limit (150K, 250K, 400K, 600K). The primary buttons show the effective session mode and the saved limit. Mobile, VS Code and terminals with fewer than 64 available columns put the two labeled groups on separate rows. Presets above the window or engine limit appear dim. Pressing one shows the limit and skips the write.
2. Pause in this session or Resume auto compact, plus Save note only while idle.
3. Recent (Son) shows up to three actions, newest first. Each entry shows local time and includes token counts when both are available. Intermediate entries such as `card:inline` appear in `/stopover`. Stopover caches the panel list for 30 seconds and drops the cache on each audit write.

Stopover finds its own `mode` and `compactAt` rows by provider and field in `$.config.list()`. It passes the listed key to `$.config.set()`, which writes the setting for all sessions. A refusal leaves the current value in place and displays the reason. Choosing a global mode clears the current session's mode override.

Changing a setting reloads the plugin. Stopover keeps the open panel and background shell IDs in `$.state` for the life of the session. They survive a reload and stay out of the transcript, so resuming in a new process starts with no shells. The first activation to claim the pending confirmation shows it once. If `session.start` skips the new activation, the first banner draw, command or tool call initializes Stopover and rebuilds the schedule.

The transcript stores `paused` separately from the mode. Older sessions default to `false`. While paused, the row says so, automatic jobs stay off and the tool gate passes calls through. Manual actions remain available. Changing the mode preserves the pause. Resume auto compact recalculates the schedule.

### 2. Commands

- `/stopover` shows the context size, limit, cache time, auto compact status and note file. It lists up to five audit entries with local dates and times. `/stopover auto` and `/stopover manual` change the mode for the current session. The persistent setting is `mode`. The command ignores leading and trailing whitespace and is case-insensitive. An unknown argument leaves the mode unchanged and shows one line of help.
- `/stopover-note` and Save note only start a `note` job. It uses the same origin rules as `/stopover-compact` and asks Claude only to update the session card. After checking ownership and verifying the card, Stopover records the `cardKey`, logs `saved:note` and shows a confirmation. It skips the snapshot and leaves the conversation open. A background shell can keep running. When the note succeeds or fails, Stopover recalculates the automatic schedule from the original idle time. The automatic counter and tool gate stay unchanged.
- `/stopover-compact [focus]` (`/stopover-compact [neyi korusun]`) writes and verifies the card, then compacts the session.
- `/stopover-handoff` writes the card following the project's closing protocol. After verification, it runs `/clear`. It runs only when a person typed it: in the terminal, over Remote Control, or in an Agent SDK host such as the desktop app. Task notifications, schedules, other sessions and plugins get `cancelled`.

If the handoff was requested at most two minutes ago and the start event reports `source === 'clear'`, Stopover associates the card and its path with the new session ID. In this engine version, `classic.SessionStart` reports the source after `/clear`. The same check applies to `session.start` if it carries a source. The pending handoff survives the session reset and still requires the clear event even if the session ID changes. If the source is `resume` or any other value, or if the request expires, Stopover drops the handoff and logs `skipped:handoff-not-cleared`.

Stopover adds the card to the first user prompt as hidden context. It consumes the reminder only after `next` succeeds in `prompt.submit`. If the result is `drop`, the reminder stays pending for the next prompt.

### 3. Card turn

Subagent turns do not start a card turn.

If the custom note does not exist yet, the card turn starts with empty content. The model can create the file during this turn. If the file is still absent at the end of the turn, Stopover suggests checking the folder and write permissions. Stopover stops if it cannot read the note or if only an iCloud placeholder (`.ad.md.icloud`) exists. These errors produce a single line for the user and a `failed:` audit entry. The placeholder case logs `failed:card-read`.

Stopover submits the card prompt with `$.prompt.submit({ text, consent })`. The `text` field is a single line in the user's language.

| Action | English | Turkish |
|---|---|---|
| Save note only | `Stopover: saving the session note.` | `Stopover: oturum notunu kaydediyorum.` |
| Save and compact | `Stopover: saving the note, then compacting.` | `Stopover: notu kaydedip sohbeti özetliyorum.` |
| Save, new session | `Stopover: saving the note, then starting a new session.` | `Stopover: notu kaydedip yeni oturuma geçiyorum.` |

Before submitting the card prompt, Stopover calls `armPrompt({ text, context })`. The relay adds the instruction only if `origin.kind === 'plugin'`, `origin.name === 'stopover'`, and the text matches the pending card prompt. If the relay is absent, Stopover makes the same check in its own `prompt.submit` hook. After `next({ ...e, context: [...(e.context ?? []), talimat] })` returns, Stopover marks the prompt as `injected` if the returned `context` contains the instruction (`talimat`). If the hook fails to run or the instruction is removed, Stopover appends the instruction to the card prompt text, resubmits it once, and logs `card:inline`. If the user has pressed Enter and cancelled the card in the meantime, `drop` stops the delayed card prompt.

The instructions are generic and contain no project-specific names.

- "Update this session's section in the handoff note at `<path>`. If the project's own instructions define a session card or closing protocol, follow it. Otherwise use a section headed `## <YYYY-MM-DD HH:MM> · <short label> · <session id first 8>` with: what was done, what is open, the next step, ruled-out approaches, the last working command. Replace only this session's section."
- Update the existing card in place. Unless the project protocol specifies a different location, insert a new card just before the first `## ` heading. The introduction stays above the card. If the file has no `## ` heading, append the card. Verification works regardless of the card's location.
- Stopover adds the measured values to the instructions. "Measured now: context `<N>` tokens, threshold `<threshold>`. Use these numbers if you mention size."
- "Read the section back from disk to verify. Do nothing else."
- The reply format is "Reply with one short sentence in the user's language, then the two lines: `STOPOVER-CARD: <exact heading line>` and `STOPOVER-CARD-READY`."
- If the user supplied a focus, add "Keep in focus: `<focus>`".

The heading in the reply must appear exactly once in the file, and the section content must have changed. If Stopover has a stored `cardKey`, the key at the end of the heading must match it. On the first save, Stopover accepts the first eight characters of the session ID. If the project uses a different key, the heading must be absent from the previous version of the file.

During the card turn, Stopover reads the note before and after each tool call in the current session. It checks each pair of reads that differs. Other sessions can rewrite or archive their cards between calls. If any read fails, Stopover compares the note from the start of the turn with the final version.

A `## ` section belongs to another session if its heading ends with a ` · ` separator followed by a `[a-f0-9-]{8}` key different from the current session's key. For each comparison, the number of cards for each other session's key must stay the same or increase. Text outside the cards, including YAML front matter and the introduction, must stay intact. If either check fails, Stopover logs `failed:card-others-changed` and stops with a one-line notice.

Once Stopover verifies the card, it checks only that the current session's section still matches the verified version. This check runs just before compaction, when the desktop queue runs the command, and on each `/clear` attempt.

Stopover recognizes a UTF-8 BOM before the first heading. It ignores differences between CRLF and LF, trailing whitespace on lines, and blank lines at the end of the file when checking for content changes. Those differences alone do not count as a card update. If token counts matching `\d+(\.\d+)?\s?[KkMm]` in the card differ from the measured count by more than 25%, the card remains valid and Stopover logs `card:numbers-mismatch`.

### 4. Compaction without the summarizer

Stopover adds the verified card, snapshot, and transcript path to the `SUMMARY` instruction. It tracks the request in `pendingCompact` to prevent duplicate compaction. It calls `armCompact({ instructions, messagesText, tokensBefore })` and then `$.session.compact({ instructions })`. Cancelling clears `pendingCompact`.

In the main session, the relay's `session.compact` hook returns a message without calling `next` if `trigger === 'plugin'` and the instruction matches the pending request. If the hook misses the call, the engine uses the model to summarize with the same instruction. On desktop, the `/compact stopover-<n>-<n>` queue can serve as a fallback. The direct response is a single user-role message with no `handle` field. It contains the following, in order.

1. "This session was compacted by Stopover without a model summary. Continue the same work."
2. The verified card section.
3. The snapshot, capped at 24,000 characters. It includes user messages from `composer` and skips lines marked `isCompactSummary` and engine summary messages. It keeps up to 20,000 characters of the latest request and up to 2,000 characters of each earlier request. If space runs short, it trims the oldest messages first and the current request last. Trimmed text includes `[truncated, full text in transcript]`. The snapshot keeps tasks as well as files and commands. Task sources include `TaskCreate`, `TaskUpdate`, and `update_plan`. Stopover masks secrets before trimming. Whitespace after the colon is optional for quoted JSON keys.
4. The full transcript path, followed by "If a detail is missing, read it from there instead of guessing."

Stopover logs `tokensBefore` and `tokensAfter` when it can measure them. If it cannot prepare the direct message, it logs `fallback:summarizer`. For an empty or invalid message, the relay calls `next(e)`. After successful compaction, Stopover logs `compacted:direct` or `compacted:summarizer` according to the relay's `status().direct`. If the relay is absent, the engine runs its summarizer.

### 5. Engine compactions

For `auto` and unmarked `manual` events, Stopover reads the transcript and prepares a snapshot in memory. It then passes the event unchanged to `next(e)`. Only after successful compaction does it write the snapshot to `~/.claude/stopover/snapshots/<session>/<zaman>.md` and add this hidden reminder to the next user message. "This session was compacted. Snapshot: `<path>`. Handoff note: `<path>`. Full transcript: `<path>`. Read them before guessing a missing detail." Stopover passes `precompute` straight to `next(e)`.

### 6. Tool gate (auto mode only)

A gate episode begins when the context reaches `gateAt`. During that episode, `tool.call` can return a denial at most once. Tool calls pass through while Stopover writes a card or compacts the session. A running background shell or a running or pending background agent delays the gate, unless `engineAt` is known and `tokens >= engineAt - 25000`. The limit on consecutive automatic jobs also applies to the gate.

The denial message is "Stopover: context is at `<N>` tokens. Do not start new tool calls. Finish this answer in a few sentences. Tell the user in one short sentence that Stopover will save the session note and compact."

After a denial, `gateDisabled` stays set. If the flow ends with `failed:*` or `skipped:*`, or if the user sends a message, the gate still does not deny another call in the same episode. The episode ends only when compaction succeeds or the context drops below `threshold`. The automatic job that follows a denial skips the two-minute idle wait. The cache and busy-state rules still apply.

### 7. Automatic mode

At the end of a turn, if the context and cache meet the requirements, Stopover writes and verifies the card, then starts compaction. If the user types or chooses Hide (Gizle) in the banner, Stopover cancels the pending job.

Stopover delays the job for up to 10 minutes while the session is busy, a background shell is running, or a background agent is running or pending. If `engineAt` is known and `tokens >= engineAt - 25000`, Stopover ignores background shells and agents for this check. If the 10 minutes expire, Stopover logs `skipped:busy` and shows the banner. If the session becomes idle sooner, Stopover checks how late the job is against its original scheduled time before starting it.

### 8. Audit log

`~/.claude/stopover/log.jsonl` stores one `{ at, session, kind, result, tokensBefore, tokensAfter }` record per line. A successful `note` job records `saved:note` with `tokensAfter` set to `null`.

## Testing

```sh
claude plugin validate .
claude plugin validate relay
claude plugin test .
claude plugin test relay
node --test tests/
```

- Parsing all four settings, including `auto` language selection.
- Passing `auto`, `precompute`, and `manual` engine compactions unchanged through `next(e)`.
- Showing a single line in the user's language during the card turn and injecting the hidden context.
- Verifying the card and logging a mismatch when its token counts differ from the measurement.
- Returning a direct compaction message without calling `next` and falling back to the model summarizer on error.
- Denying tool calls at the gate threshold in auto mode only and exempting tools used during the card turn.
- Handling late timers and enforcing the consecutive automatic job limit.
- Hide (Gizle) behavior.
- Injecting the card into the new session after a handoff.
