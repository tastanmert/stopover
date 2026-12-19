# Stopover 1.5.0 design

Stopover saves a session note on request. Auto mode saves a note and requests compaction at the alert limit or after a long idle period. Stopover records a snapshot and prepares a reminder when the engine compacts a conversation.

## Principles

1. Pass engine compactions through unchanged. For a `session.compact` event with an `auto` or `precompute` trigger, or a `manual` trigger without a Stopover marker, call `next(e)` with the original event. Adding instructions to these compactions makes the engine discard its precomputed summary ("ready summary no longer fits").
2. Stopover hands off a session only after a card is verified on disk. For compaction it uses the best card it can verify, and falls back to the snapshot alone.
3. Stopover uses the current Claude Code session and makes no network requests of its own.
4. Each Stopover message visible in the chat is a single line in the user's language. The model receives detailed instructions as hidden context.
5. Keep user settings to a minimum and use fixed internal rules.

## Settings

| Key | Type | Default | Behavior |
|---|---|---|---|
| `meter` | string `threshold` \| `always` | `threshold` | Controls whether to show the plain context row. |
| `mode` | string `manual` \| `auto` | `manual` | Only `auto` schedules notes followed by compaction. Unknown values fall back to `manual`. |
| `compactAt` | number | 0 | Zero selects an automatic limit. A positive safe integer requests a fixed limit. If the engine passes a string, `settings()` converts it to a number only if it consists entirely of digits. Stopover computes the effective threshold using the rules below. |
| `handoffFile` | string | empty | An absolute path or a home-relative path starting with `~`. Stopover expands `~` using `HOME`, then `USERPROFILE` if `HOME` is unset. If the path is empty or invalid, including `~user/`, Stopover asks Claude to write `~/.claude/stopover/notes/<project>-<hash>.md`. It replaces characters matching `[^A-Za-z0-9._-]` in the project name with `-` and uses `root` for an empty name. A short hash of the full working directory distinguishes projects with the same name. |
| `language` | string `auto` \| `en` \| `tr` | `auto` | In `auto`, Stopover uses `tr` if the `language` field in `~/.claude/settings.json` is `tr`, `tr-TR`, `turkish`, or `türkçe`, ignoring case. It uses `en` if it cannot read the setting or the setting specifies another language. |

Other tuning values are internal constants (see below).

## Internal constants

- Stopover measures the compaction window locally with `$.session.usage({ breakdown: 'summary' })` when the session starts, when it loads, and after each successful compaction. It caches the result for one minute per session and retries after 30 seconds if the read fails. The first value at session start may be the model default if account settings have yet to load. After the cache expires, Stopover refreshes it on the first use.
- `W` is `context.breakdown.rawMaxTokens`. If the measurement fails or the field is absent, Stopover uses `context.window`. If engine auto-compaction is enabled, Stopover uses `autoCompactThreshold` for `engineAt`.
- The maximum threshold is `engineAt - 40000`, or `floor(W * 0.6)` when only the window is known. A fixed limit starts at the lower of the requested count and this maximum. Its floor is 60,000 or 40,000 above the last measured context after compaction, whichever is higher. Leave compaction to the engine if this floor exceeds `engineAt`.
- Sum the `used` categories except `messages` for the initial base `B`. Without a usable breakdown, take the first main response in a fresh session. On resume, estimate the base as the smaller of 150K and the current context. Only a measured base can trigger the low-space notice. The expected reset size `R` starts at `B + 15000`. After compaction, use the first measured context for both values.
- For `n` main calls since the base measurement, use `g = (16 × 2200 + max(0, context − B)) / (16 + n)`. Cache reads cost `r = 0.025` for Fable and Mythos 5.1 or 5.2, `0.05` for Opus and Sonnet 5.5, and `0.1` otherwise. A five-minute cache uses write cost `w = 1.25` and cold probability `p = 0.15`. An hour or unknown lifetime uses `w = 2` and `p = 0.05`.
- Set `H = 65000 + 2rR + (1 − p)(w − r)R`. Clamp `B + sqrt(2Hg / (r + p(w − r)))` between `max(60000, B + 40000, R + 40000, lastCompactAfter + 40000, pendingLimit)` and the smaller of the maximum threshold and 500K. If the lower bound exceeds the upper bound, show one notice per session and leave compaction to Claude Code.
- Before applying the lower bound, Haiku 5.5 tries 85K if `R + 10000` fits, otherwise 95K. Cap the target at the upper bound and use it only if it meets both `B + 5000` and `R + 10000`.
- Refresh the window and engine limit without using the cache just before automatic work.

## Engine behavior and relay

Claude Code can skip a plugin's own hooks on re-entry. Stopover depends on `stopover-relay` to supply hidden instructions through `prompt.submit`. The relay exposes `armPrompt`, `disarm` and `status` through `engine.create`. It consumes a matching prompt once. Cancellation clears the pending instruction.

## Features

### 1. Banner (AbovePrompt)

At or above the effective threshold the row shows `Context 312K / 250K · past the alert limit` or `Bağlam 312K / 250K · uyarı sınırı geçildi`. While idle it offers Compact & continue and Start fresh. Hide dismisses the row until the next threshold crossing. Sending a regular message also dismisses it. With `meter` set to `always`, a plain row and Settings remain visible below the threshold or after dismissal. The row stays hidden immediately after compaction.

Settings toggles the panel for this session. Each available row after the main row shows the next item.

1. Alert offers Auto, 150K, 250K, 400K and 600K. The context row shows the calculated limit when Auto is selected. The saved limit is selected. Dimmed presets show the model's maximum when pressed. While idle, Just save a note shares this row or takes the next row on narrow screens.
2. Mode offers Manual and Auto. The selected button uses the primary variant.
3. History shows up to three outcomes with local times, newest first. The after count uses `contextAfter` when available and falls back to `tokensAfter`. The panel caches the list for 30 seconds and invalidates it on each log write.

Stopover finds the `compactAt` and `mode` rows by key and provider in `$.config.list()` and writes the selected key with `$.config.set()` for all sessions. A refusal leaves the value in place and displays the reason. A successful write can reload the plugin. The panel state, background shell IDs and pending confirmation live in session memory across reloads. The first activation to claim the confirmation shows it once.

The transcript stores `cardKeys`, `lastVerifiedKey`, `afterCompact`, `lastCompactAfter`, automatic retry state and reminders. Read a legacy `cardKey` into the set and count `autoNoted: true` as one attempt. A legacy session mode cannot override the plugin setting.

### Automatic notes and compaction

Evaluate Auto when a session starts or loads, when the user selects Auto and when a main turn ends. Ignore subagent and card turns. Keep one timer. Wait for a context measurement after compaction. Check for a cold or expired prompt cache when scheduling, at launch and just before sending a card prompt. Require a warm cache until the first main answer after startup or load. After that, missing cache data allows Auto to run.

- At or above the effective limit, wait three seconds after an answer or initialization (`limit`).
- Below the limit and at or above `max(200000, (B + limit) / 2)`, wait 45 minutes from the last model response (`idle`).

Typing, submitting a message or starting another main turn cancels the timer. Recheck a pending retry when the composer empties or the next turn ends. If a fresh measurement changes the trigger, restart the timer for that trigger. Before launch check the session ID, generation, mode and current token count. Wait for Claude to be idle with no draft or active tools. When blocked, check again at five-minute intervals up to twice. Background shells only prevent handoff.

`auto` stores the failure count, the next eligible time and the last trigger and result. Retry after one minute and then five minutes. The third failure logs `auto:gave-up` and shows one notice. A rejected automatic prompt gets one retry after a minute. An explicit engine skip ends retries for this crossing. Reset on successful compaction, a new session, `/clear` or a drop below the trigger's minimum.

User interruptions leave the count alone. Wait one minute after the first interruption and five after the next. Once a card turn has actually started, interrupting it also sets a ten-minute minimum before another automatic card turn. Esc logs `skipped:interrupted`.

Both timers use `kind: auto-compact`. When the triggering answer updated its own section during a tool call, reuse the block after checking it again. Otherwise ask for a card. Auto never invokes `/clear`.

### 2. Commands

- `/stopover` shows context size and the effective limit, followed by the mode, note path and up to five recent entries with local dates and times.
- `/stopover-note` and Just save a note start a `note` job. Stopover checks ownership and verifies the card, remembers the section key and logs `saved:note`. An unchanged section logs `saved:unchanged`. A missing section or incomplete reply logs `failed:note`. The job skips the snapshot and leaves the conversation open. A background shell can keep running.
- `/stopover-compact [focus]` (`/stopover-compact [neyi korusun]`) compacts with the best available card and backup.
- `/stopover-handoff` normally writes the card following the project's closing protocol. After verification, it runs `/clear`. It runs only when a person typed it: in the terminal, over Remote Control, or in an Agent SDK host such as the desktop app. Task notifications, schedules, other sessions and plugins get `cancelled`.

Require `STOPOVER-HANDOFF-READY` only for a new handoff card turn. Always check for a unique matching heading before `/clear`. Read and compare the block immediately before each command, after preparing the reminder. If the ID stays unchanged, check again at 0.5, 1.5 and 3 seconds from the first call. When verification fails, leave the session open and log `waiting:handoff`. If the command fails, log `failed:clear`. Keep the note path, available backup path and any owned section for ten minutes in either case.

Bind a pending reminder to a different session ID only on a start event with source `clear`, including `classic.SessionStart` after a user types `/clear`. Only a clear of the source session qualifies. Resume and fork cancel the pending handoff. The ten minutes start when the reminder is prepared. A late manual clear consumes a waiting reminder without logging a second outcome. Attach the reminder as hidden context on the first user prompt. Keep it if the host drops the prompt or strips the context.

### 3. Card turn

A requested action checks for active tools and unsent text. Stopover tracks background shells through Bash and `classic.Stop`. On a cold cache, handoff may reuse a unique section updated during the last completed main turn if its block still matches the same session and path.

Only Claude writes the note, including the initial file. An unreadable file or an iCloud placeholder skips the card request. A note-only job reports why verification failed. Handoff waits and compaction continues with the backup.

Stopover submits the card prompt with `$.prompt.submit({ text, consent })`. The `text` field is a single line in the user's language. Bind the first turn containing that line, even when the host prefixes it with a command.

| Action | English | Turkish |
|---|---|---|
| Just save a note | `Stopover: saving a session note.` | `Stopover: oturum notu alınıyor.` |
| Auto at the limit | `Stopover: past the alert limit. Saving a note, then compacting the conversation.` | `Stopover: bağlam uyarı sınırını geçti. Önce not alınıyor, sonra sohbet özetlenecek.` |
| Auto after inactivity | `Stopover: the session has been idle. Saving a note, then compacting the conversation.` | `Stopover: oturum uzun süredir boşta. Önce not alınıyor, sonra sohbet özetlenecek.` |
| Compact & continue | `Stopover: saving a note first, then compacting.` | `Stopover: önce not alınıyor, sonra sohbet özetlenecek.` |
| Start fresh | `Stopover: saving a note first, then starting a fresh session.` | `Stopover: önce not alınıyor, sonra yeni oturum açılacak.` |

Before submitting the card prompt, Stopover calls `armPrompt({ text, context })`. The relay adds the instruction only if `origin.kind === 'plugin'`, `origin.name === 'stopover'`, and the text matches the pending card prompt. If the relay is absent, Stopover makes the same check in its own `prompt.submit` hook. After `next({ ...e, context: [...(e.context ?? []), talimat] })` returns, Stopover marks the prompt as `injected` if the returned `context` contains the instruction (`talimat`). If the hook fails to run or the instruction is removed, Stopover appends the instruction to the card prompt text, resubmits it once, and logs `card:inline`. If the user has pressed Enter and cancelled the card in the meantime, `drop` stops the delayed card prompt.

The instructions are generic and contain no project-specific names.

- "Update this session's section in the handoff note at `<path>`. Follow the project's session card format. Otherwise use a section headed `## <YYYY-MM-DD HH:MM> · <short label> · <session id first 8>` with: what was done, what is open, the next step, ruled-out approaches, the last working command. Replace only this session's section."
- Update the existing card in place. Unless the project protocol specifies a different location, insert a new card just before the first `## ` heading. The introduction stays above the card. If the file has no `## ` heading, append the card. Verification works regardless of the card's location.
- Stopover adds the measured values to the instructions. "Measured now: context `<N>` tokens, threshold `<threshold>`. Use these numbers if you mention size."
- Stopover supplies local time and verifies the section on disk. Compaction requests exclude receipts and updates to other files. Only handoff requests the closing protocol.
- The reply format is "Reply with one short sentence in the user's language, then the two lines: `STOPOVER-CARD: <exact heading line>` and `STOPOVER-CARD-READY`."
- If the user supplied a focus, add "Keep in focus: `<focus>`".

Accept backticks, fenced replies and trailing prose. If the reply names a heading, exactly one eligible block on disk must match it. Otherwise verification fails. Only compaction and note saves may use the last eligible change when the heading is missing. Protect the YAML front matter as shared content. Ignore a leading BOM and headings inside fenced code. A level-one heading ends a card. Every level-two heading starts a section, even without a hexadecimal key. Normalize line endings and trailing spaces for comparisons.

The session owns its eight-character ID prefix and keys verified during Stopover card turns. For Edit, Write or MultiEdit targeting the note, predict the result from the input and count only changed blocks that match the prediction on disk. If the edit cannot be predicted, it establishes no ownership. A Bash command must mention the filename and either the section heading or its eight-character key. Ignore denied, failed and read-only calls. Reuse the previous read when the file version, size and modification time match. Skip unreadable files and files larger than 4 MiB.

Outside card turns, only changes to already owned keys qualify for reuse. During a card turn, a new key must have been absent at the start of the turn. If one call adds several new keys, the reply must identify one of them by its exact heading to claim it. Persist only the key of the selected, verified block. Changing a foreign section's time cannot establish ownership. Match unchanged siblings before examining duplicate keys. Keep the changed blocks across successive tool calls so a separate heading fix still qualifies. Ignore changes between calls. A section without a key never enters the summary.

Reject full-file Write when any section belongs to another session or has no known owner. During a card turn, preview Edit and MultiEdit when possible. Deny damage to another section and name it so Claude can correct the call. For changes that reach disk, including shell writes and concurrent archiving, save the original note once as `snapshots/<session>/note-before-<time>.md`. Log `card:others-changed-kept` and attach the affected titles and backup path to the next user message. Never restore the shared file automatically.

### 4. Compact & continue

Save a snapshot first. The last 4 MiB of the transcript supply up to 24,000 characters, with common secrets masked before trimming. If reading or saving fails, try up to 32 recent session messages through the same masking and size limits (`snapshot:fallback`). If both fail, log `snapshot:none`. Keep the summary instructions and any verified card, along with the transcript path if available.

Keep all snapshots up to 24 hours old and the newest five older snapshots per session. Exclude `note-before` files from the count. Remove backups older than 14 days unless a reminder or pending handoff references them.

Use a verified changed block first. For `card:unchanged`, prefer a nonempty section matching the session ID prefix. Then try `lastVerifiedKey` before the other owned keys. Without one, omit the card entirely. At 95% of the window skip the model turn (`card:skipped-full`). Recheck the selected block and backup before sending instructions, including on desktop. Log `compacted:summarizer` with `card` set to `verified`, `previous` or `snapshot`.

Include up to 12,000 characters of the card, counting the link to the full note if truncated. Ask for the current card verbatim at the end of the summary. Mark earlier cards as background. After compaction, attach the available paths to the next user message as in section 5.

If Claude is still busy after the card turn, poll after delays of 250 ms, 1 second, 3 seconds and 10 seconds. Retry a transient `$.session.compact` failure with the same card and snapshot after 5 seconds, 30 seconds and 2 minutes. Check for a draft and running work each time. Stop polling after ten minutes. If context has dropped below 60% of the original token count, log `compacted:detected` and skip the retry. A skip reports the engine's reason. A successful result takes precedence over typing while the request was running.

For a known desktop incompatibility, queue `/compact stopover-<n>-<n>`. Only a matching manual event may consume the marker. After two minutes replace an expired marker once. Reject stale markers.

### 5. Engine compactions

For `auto` and unmarked `manual` events, Stopover reads the transcript and prepares a snapshot in memory. It then passes the event unchanged to `next(e)`. Only after successful compaction does it write the snapshot to `~/.claude/stopover/snapshots/<session>/<zaman>.md` and add this hidden reminder to the next user message. "This session was compacted. Snapshot: `<path>`. Handoff note: `<path>`. Full transcript: `<path>`. Read them before guessing a missing detail." Stopover passes `precompute` straight to `next(e)`. Keep the note and transcript paths even if the backup fails. Save the reminder before logging the result.

Cancel a card only before submission. Keep a submitted card attached while waiting for its turn to start. When the engine compacts during a card turn in the same session, Stopover keeps the card and verifies the answer as usual. Handoff continues to `/clear`. Just save a note reports the verification result. Compact & continue and Auto skip the snapshot recheck and log `saved:engine-compacted` once the card passes verification. A successful main-session compaction by the engine or another plugin cancels a pending or queued summary with `compacted:by-other`. Late callbacks cannot log a second outcome.

### 6. Audit log

`~/.claude/stopover/log.jsonl` keeps the last 2,000 events. History skips malformed lines. Each line has `attempt`, `at`, `session`, `kind`, `result`, `tokensBefore` and `tokensAfter`. Automatic attempts also include `trigger`. Unknown counts are null. After Stopover or the engine compacts, Stopover waits for the first measured main-model response in `session.usage()`. It updates the same outcome with `contextAfter` and uses that reading as the new base. An unavailable reading can be filled by a later response. If the base exceeds 60% of the effective limit, Stopover shows one notice per session. Each attempt logs `started` before its snapshot or prompt. Both history views hide those entries and still recognize older automatic compactions and `auto-note` saves.

Each attempt ends with one outcome, including `waiting:handoff` when verification fails. A new user turn logs `skipped:user-turn`, typing logs `skipped:edit` and a session reset logs `skipped:session-changed`. A pending handoff survives the reset caused by `/clear` so only the binding event records `cleared`. If no start event arrives within ten minutes of the first clear attempt, Stopover logs `skipped:handoff-not-cleared`. See [the result codes](stopover-spec.md) for other outcomes.

## Testing

```sh
claude plugin validate .
claude plugin validate relay
claude plugin test .
claude plugin test relay
node --test tests/
```
