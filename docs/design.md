# Stopover 2.0.4 design

The default path saves a local Markdown snapshot at the start of compaction. Claude Code or the user chooses when to compact. After success, the first human prompt carries a short reminder with the available backup and transcript paths.

In 14 compactions from a 45-day review, cards raised coverage from 42 to 44 of 104 tracked details. Neither the summaries nor the cards preserved any of the 13 complete edit paths or 40 exact commands. Of 94 plugin prompts, 18 arrived during ongoing work. In a separate test, four summaries of one session retained 8, 0, 4 and 48 facts out of 48. The second contained 16 invented details. The card retained none of the 48 facts. A snapshot plus Grep recovered all 48 at about 21K input tokens. The test measured recall. Overall task success remains unmeasured.

Upgrade from 1.x by setting `handoffCards: true` to restore the note workflow. With cards off, the first interactive session checks for a configured `handoffFile` or a Markdown file in `notes/`. A missing directory counts as no notes. Retry a failed check at the next interactive start. Once the check succeeds, set the shared `notice:cards` key with `ifVersion: 0`. Only the session that sets it can show the notice, and only if it found evidence of card use. A saved `mode: "auto"` still schedules compaction independently. Switch to `manual` to leave timing to the engine and user.

## Principles

1. Pass engine compactions through unchanged. For a `session.compact` event with an `auto` or `precompute` trigger, or a `manual` trigger without a Stopover marker, call `next(e)` with the original event. Adding instructions to these compactions makes the engine discard its precomputed summary ("ready summary no longer fits"). The one exception is an `auto` event that Stopover itself asked for during a turn, described under Automatic notes and compaction.
2. Stopover hands off a session only after a card is verified on disk. Only the opt-in card workflow sends a snapshot and any verified card to the summarizer.
3. Stopover uses the current Claude Code session and makes no network requests of its own.
4. Each Stopover message visible in the chat is a single line in the user's language. The model receives detailed instructions as hidden context.
5. Keep user settings to a minimum and use fixed internal rules.

## Settings

| Key | Type | Default | Behavior |
|---|---|---|---|
| `meter` | string `threshold` \| `always` | `threshold` | Controls whether to show the plain context row. |
| `mode` | string `manual` \| `auto` | `manual` | Only `auto` schedules compaction. Unknown values fall back to `manual`. |
| `handoffCards` | boolean | `false` | Only literal `true` enables card prompts and shared note handling. A saved path alone has no effect. |
| `compactAt` | number | 0 | Zero selects an automatic limit. A positive safe integer requests a fixed limit. If the engine passes a string, `settings()` converts it to a number only if it consists entirely of digits. Stopover computes the effective threshold using the rules below. |
| `handoffFile` | string | empty | An absolute path or a home-relative path starting with `~`. Stopover expands `~` using `HOME`, then `USERPROFILE` if `HOME` is unset. If the path is empty or invalid, including `~user/`, Stopover asks Claude to write `~/.claude/stopover/notes/<project>-<hash>.md`. It replaces characters matching `[^A-Za-z0-9._-]` in the project name with `-` and uses `root` for an empty name. A short hash of the full working directory distinguishes projects with the same name. |
| `language` | string `auto` \| `en` \| `tr` | `auto` | In `auto`, Stopover uses `tr` if the `language` field in `~/.claude/settings.json` is `tr`, `tr-TR`, `turkish`, or `türkçe`, ignoring case. It uses `en` if it cannot read the setting or the setting specifies another language. |

Other tuning values are internal constants (see below).

## Internal constants

- Stopover measures the compaction window locally with `$.session.usage({ breakdown: 'summary' })` when the session starts, when it loads, and after each successful compaction. It caches the result for one minute per session and retries after 30 seconds if the read fails. The first value at session start may be the model default if account settings have yet to load. After the cache expires, Stopover refreshes it on the first use.
- `W` is `context.breakdown.rawMaxTokens`. If the measurement fails or the field is absent, Stopover uses `context.window`. If engine auto-compaction is enabled, Stopover uses `autoCompactThreshold` for `engineAt`.
- The maximum threshold is `engineAt - 40000`, or `floor(W * 0.6)` when only the window is known. A fixed limit starts at the lower of the requested count and this maximum. Its floor is 60,000 or 40,000 above the last measured context after compaction, whichever is higher. Leave compaction to the engine if this floor exceeds `engineAt`.
- Sum the `used` categories except `messages` for the initial base `B`. Without a usable breakdown, take the first main response in a fresh session. On resume, estimate the base as the smaller of 150K and the current context. Only a measured base can trigger the low-space notice. The expected reset size `R` starts at `B + 15000`. After compaction, use the first measured context for both values.
- For `n` main calls since the base measurement, use `g = (16 × 2200 + max(0, context − B)) / (16 + n)`. Cache reads cost `r = 0.025` for Fable and Mythos 5.1 or 5.2, `0.05` for Opus and Sonnet 5.5 or 5.6, and `0.1` otherwise. A five-minute cache uses write cost `w = 1.25` and cold probability `p = 0.15`. An hour or unknown lifetime uses `w = 2` and `p = 0.05`.
- Set `H = 65000 + 2rR + (1 − p)(w − r)R`. Clamp `B + sqrt(2Hg / (r + p(w − r)))` between `max(60000, B + 40000, R + 40000, lastCompactAfter + 40000, pendingLimit)` and the smaller of the maximum threshold and 500K. If the lower bound exceeds the upper bound, show one notice per session and leave compaction to Claude Code.
- Before applying the lower bound, Haiku 5.5 tries 85K if `R + 10000` fits, otherwise 95K. Cap the target at the upper bound and use it only if it meets both `B + 5000` and `R + 10000`.
- Refresh the window and engine limit without using the cache just before automatic work.

## Engine behavior and relay

Claude Code can skip a plugin's own hooks on re-entry. Stopover depends on `stopover-relay` to supply hidden instructions through `prompt.submit`. The relay exposes `armPrompt`, `disarm` and `status` through `engine.create`. It consumes a matching prompt once. Cancellation clears the pending instruction.

## Features

### 1. Banner (AbovePrompt)

At or above the effective threshold the row shows `Context 312K / 250K · past the alert limit` or `Bağlam 312K / 250K · uyarı sınırı geçildi`. While idle it offers Compact & continue. Cards enable Start fresh. Hide dismisses the row until the next threshold crossing. Sending a regular message also dismisses it. From the third failure of a crossing, and after a Stop, the row starts with a warning that names the next attempt. It uses the warning color, stays through regular messages and yields only to Hide. Hide lasts until the warning has cleared and returns. With `meter` set to `always`, a plain row and Settings remain visible below the threshold or after dismissal. The row stays hidden immediately after compaction.

Settings toggles the panel for this session. Each available row after the main row shows the next item.

1. Alert offers Auto, 150K, 250K, 400K and 600K. The context row shows the calculated limit when Auto is selected. The saved limit is selected. Dimmed presets show the model's maximum when pressed. With cards enabled and Claude idle, Just save a note shares this row or takes the next row on narrow screens.
2. Mode offers Manual and Auto. The selected button uses the primary variant.
3. History shows up to three outcomes with local times, newest first. The after count uses `contextAfter` when available and falls back to `tokensAfter`. The panel caches the list for 30 seconds and invalidates it on each log write.

Stopover finds the `compactAt` and `mode` rows by key and provider in `$.config.list()` and writes the selected key with `$.config.set()` for all sessions. A refusal leaves the value in place and displays the reason. A successful write can reload the plugin. The panel state, background shell IDs and pending confirmation live in session memory across reloads. The first activation to claim the confirmation shows it once.

The transcript stores `cardKeys`, `lastVerifiedKey`, `afterCompact`, `lastCompactAfter`, automatic retry state and reminders. Read a legacy `cardKey` into the set and count `autoNoted: true` as one attempt. A legacy session mode cannot override the plugin setting.

Paths under `~/.claude` move with an absolute `CLAUDE_CONFIG_DIR`. Ignore a relative or `~` value, since Claude Code does not expand it.

Each job tries to claim `~/.claude/stopover/leases/<session>.json` with `ifVersion`. The lease identifies the owner and attempt. It expires after 12 minutes and renews every five minutes. A competing job logs `skipped:other-process`. If release failed, the same process can reclaim its inactive lease with `ifVersion`.

Only a storage error during acquisition lets a manual job start without a lease. Auto logs `skipped:lease-error` and retries with backoff. After acquisition, a storage error during a check or renewal stops either kind of job. If compaction or `/clear` is already running, Stopover preserves the result and checks the recorded error before any retry.

Stopover checks the file version first so a partial read during renewal cannot invalidate a matching lease. It checks ownership after the last note read before `/clear` and renews a lease with less than a minute left. Release uses the last version the owner wrote.

### Automatic notes and compaction

Evaluate Auto when a session starts or loads, when the user selects Auto, when a main turn ends and between the steps of a main turn. Ignore subagent and card turns. Keep one timer. Wait for a context measurement after compaction. Check for a cold or expired prompt cache when scheduling, at launch and just before sending a card prompt. Require a warm cache until the first main answer after startup or load. After that, missing cache data allows Auto to run.

- At or above the effective limit, wait three seconds after an answer or initialization and one minute after a turn that ended in an error (`limit`).
- Below the limit and at or above `max(200000, (B + limit) / 2)`, wait 45 minutes from the last model response (`idle`).

Typing, submitting a message or starting another main turn cancels the timer. Recheck a pending retry when the composer empties or the next turn ends. If a fresh measurement changes the trigger, restart the timer for that trigger. Before launch check the session ID, generation, mode and current token count. Wait for the main turn to end with no draft or active main tools. When blocked, check again every five minutes while the cache is warm, and at once when `session.state` turns idle. Background shells only prevent handoff.

Session status is `busy` while a background agent runs, so follow the main turn through `turn.start` and `turn.complete`. Once it has ended, a `busy` status does not block an automatic job. The engine runs a queued `/compact` beside a running agent, the agent survives and its notification starts a turn on the compacted conversation. List running agents from `$.agent.list()` with their IDs in the summary instructions. A turn that such a notification starts cancels the timer without delaying the next attempt. A manual job still waits for `idle`.

#### Kept lessons

Append `LESSONS` to the instructions of every summary Stopover requests: the button, `/stopover-compact`, Auto between turns and Auto inside a turn. It asks for a final "Kept lessons" section with facts and working commands that were confirmed in the session and can matter again. An earlier list is copied word for word and changes only on contrary evidence. Exclude guesses, one-off bugs, secrets and anything that reads as permission for an action the user must approve each time. Keep at most 40 lines.

Leave the engine's own compactions without it (principle 1). Stopover neither parses the list nor writes it to a file.

In copies of two real sessions, 18 of 21 useful lessons were still usable after four compactions with the request, and 6 of 21 in the summaries those sessions had without it. Across five sessions, 67 of the 72 lines in the last lists were judged useful and one was partly wrong. Of 116 lessons in earlier lists, 112 reached the next summary unchanged. In short scripted sessions both variants kept everything. Whether the list reduces repeated mistakes is unmeasured.

#### Inside a running turn

`$.session.compact` and `$.command.run` only work between turns. Ending the turn to compact it loses work: a one-shot `claude -p` exits with the rest undone, and a host treats the cut turn as finished or stopped. The engine compacts between two steps by itself when the context passes its own limit, so let it do that at Stopover's limit.

After the last main tool result of a step, if the context is at or above the effective limit, set `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` through `$.env.set` to a share of the window just below the current count. The engine checks before its next request and raises `session.compact` with trigger `auto`. Restore the previous value as soon as that event arrives, before forwarding it, so no agent or child process sees the lowered limit. Also restore it at the next step, at the end of the turn, on a new turn and on reset. The percentage leaves the engine's blocking limit alone, unlike `CLAUDE_CODE_AUTO_COMPACT_WINDOW`. Never write a settings file for this.

Save the backup first, as for any engine event. Without one, answer with a skip and log `skipped:no-backup`. Log success as `compacted:in-turn` with kind `auto-compact`. After a skip or a failure the turn continues and the next attempt waits for its backoff. If the next step starts without a compaction event, log `skipped:engine-declined`. While the limit is lowered, answer an agent's own `auto` event with a skip. If the write returns after the turn has gone on, put the previous value back again. Hold back while failures wait for their backoff or for an answer. Do not ask in Manual mode, with cards enabled (`deferred:turn-cards`), when engine auto-compaction is off (`deferred:turn-engine-off`), when the variable cannot be written (`deferred:turn-denied`) or while the prompt box holds a draft. The check gets three seconds, because the turn waits for it.

#### Retries

While the context is past the limit, every result must leave a timer or name the event that brings Auto back. `retryKind` in `logic.ts` holds the rule for each result, and an unlisted one counts as a failure.

| Kind | Results | Next attempt |
| --- | --- | --- |
| `backoff` | `failed:…`, `skipped:compact`, `skipped:no-backup`, `skipped:lease-error`, `skipped:engine-declined` | 1, 5, 10, then every 20 minutes. Counts as a failure. |
| `wait` | `skipped:blocked`, `skipped:command`, `skipped:host-wait`, `skipped:other-process` | 1 minute, then every 5. No failure, unless a card turn was spent. |
| `input` | `skipped:user-turn`, `skipped:edit`, `skipped:interrupted`, `skipped:replaced` | 1 minute, then 5. A running turn or a draft in the prompt box comes first. |
| `answer` | `skipped:stopped`, `skipped:cold-cache` | After the next answer. |
| `engine` | `skipped:engine-compacted` | One minute after an engine compaction that did not complete. |

`auto` stores the failure count, the next eligible time, the last trigger and result, and whether the next answer has to come first. That applies after six failures, or three that spent a card turn. The third failure shows one notice. A failed manual job hands the crossing back to Auto after a minute. Reset on successful compaction, a new session, `/clear` or a drop below the trigger's minimum.

Host calls can hang. Arm the next look (`GUARD`, seven minutes) before each evaluation and before the result of a cancelled job is written, and cancel it afterwards. Give up on a preparation after 2 minutes, on a job that never answers after 17, manual jobs in Auto mode included, on an engine compaction that never reports after 15 and on a reminder write after 30 seconds. A new main turn clears tool and engine flags left by the last one. The session state itself cannot be bounded this way: reads wait for a pending write.

Log `deferred:<reason>` when the context is past the limit and Auto waits, once for each new reason: `stopped`, `cold-cache`, `draft`, `busy`, `engine-first`, `engine-compacting`, `no-measurement`, `error` or one of the `turn-` reasons above.

User interruptions leave the count alone and do not move an attempt that is already planned. Once a card turn has actually started, interrupting it also sets a ten-minute minimum before another automatic card turn. Esc logs `skipped:interrupted`.

Both timers use `kind: auto-compact`. With cards disabled, proceed directly to compaction after saving a backup. With cards enabled, when the triggering answer updated its own section during a tool call, reuse the block after checking it again. Otherwise ask for a card only if a backup exists. Auto never invokes `/clear`.

### 2. Commands

- `/stopover` shows context size and the effective limit, followed by the mode, the note path if enabled and up to five recent entries with local dates and times.
- With cards disabled, `/stopover-note` and `/stopover-handoff` point to the setting and return without starting a job.
- With cards enabled, `/stopover-note` and Just save a note start a `note` job. Stopover checks ownership and verifies the card, remembers the section key and logs `saved:note`. An unchanged section logs `saved:unchanged`. A missing section or incomplete reply logs `failed:note`. The job skips the snapshot and leaves the conversation open. A background shell can keep running.
- `/stopover-compact [focus]` (`/stopover-compact [neyi korusun]`) saves a snapshot and passes only the optional focus and the kept-lessons request to the summarizer by default. With cards enabled it includes the best available card and backup.
- `/stopover-handoff` normally writes the card following the project's closing protocol. After verification, it runs `/clear`. It runs only when a person typed it: in the terminal, over Remote Control, or in an Agent SDK host such as the desktop app. Task notifications, schedules, other sessions and plugins get `cancelled`.

Require `STOPOVER-HANDOFF-READY` only for a new handoff card turn. Always check for a unique matching heading before `/clear`. Read and compare the block immediately before each command, after preparing the reminder. If the ID stays unchanged, check again at 0.5, 1.5 and 3 seconds from the first call. When verification fails, leave the session open and log `waiting:handoff`. If the command fails, log `failed:clear`. Keep the note path, available backup path and any owned section for ten minutes in either case.

Bind a pending reminder to a different session ID only on a start event with source `clear`, including `classic.SessionStart` after a user types `/clear`. Only a clear of the source session qualifies. Resume and fork cancel the pending handoff. The ten minutes start when the reminder is prepared. A late manual clear consumes a waiting reminder without logging a second outcome. Attach the reminder as hidden context on the first user prompt. Keep it if the host drops the prompt or strips the context.

### 3. Card turn (opt-in)

A requested action checks for active tools and unsent text. Stopover tracks background shells through Bash and `classic.Stop`. On a cold cache, handoff may reuse a unique section updated during the last completed main turn if its block still matches the same session and path.

Before the card turn, Stopover conditionally creates a heading with an empty body only if the note is missing. A version conflict forces a reread. Remove an unused placeholder only at the version returned on creation. Claude fills the section with Edit. An empty heading never counts as a card. An unreadable file or an iCloud placeholder skips the card request. A note-only job reports why verification failed. Handoff waits and compaction continues with the backup.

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

The session owns its eight-character ID prefix and keys verified during Stopover card turns. For Edit or MultiEdit targeting the note, predict the result from the input and count only changed blocks that match the prediction on disk. If the edit cannot be predicted, it establishes no ownership. A Bash command must mention the filename and either the section heading or its eight-character key. Ignore denied, failed and read-only calls. Reuse the previous read when the file version, size and modification time match. Skip unreadable files and files larger than 4 MiB.

Outside card turns, only changes to already owned keys qualify for reuse. During a card turn, a new key must have been absent at the start of the turn. If one call adds several new keys, the reply must identify one of them by its exact heading to claim it. Persist only the key of the selected, verified block. Changing a foreign section's time cannot establish ownership. Match unchanged siblings before examining duplicate keys. Keep the changed blocks across successive tool calls so a separate heading fix still qualifies. Ignore changes between calls. A section without a key never enters the summary.

Reject Write on the note, including calls from subagents. During a card turn, preview Edit and MultiEdit when possible. Deny damage to another section and name it so Claude can correct the call. For changes that reach disk, including shell writes and concurrent archiving, save the original note once as `snapshots/<session>/note-before-<time>.md`. Log `card:others-changed-kept` and attach the affected titles and backup path to the next user message. Never restore the shared file automatically.

### 4. Compact & continue

Save a snapshot first. Read the last 4 MiB of JSONL. Use the working directory on each edit record or the session directory to resolve relative paths. Skip tool output and file bodies. Keep up to 32 human messages (20,000 characters each), 40 distinct edit paths and 15 Bash commands (2,000 characters each). Include open tasks and the tail of the last assistant reply (6,000 characters). Mask common secrets before clipping. Mask Cookie and Set-Cookie headers, including quoted fields and arrays. Mask curl cookies passed with `-b` or `--cookie`. Handle escaped quotes in password options such as `--passwd` and `--pwd`. Check compound field names such as `client_secret_value` and `apiKeyProd` after the existing assignment and suffix rules. Match Discord webhook URLs with an optional API version. Keep token counts and keyboard settings. Telegram bot tokens have a 6 to 10 digit ID followed by a colon and 35 letters, digits, underscores or hyphens. Keep the `/bot` prefix in API URLs. Match Slack and GovSlack webhook paths under `/services/` with uppercase alphanumeric IDs starting with `T` and `B`, followed by the secret. Omit commands referencing `.env` files. Mark truncated text and limit the Markdown to 64,000 characters, keeping the latest request first.

If reading or saving fails, try up to 32 recent session messages through the same masking and size limits (`snapshot:fallback`). If both fail, save the transcript path, byte count and timestamp as a Markdown pointer (`snapshot:pointer`). Before compaction, check that the pointer still names the session’s regular transcript file and that its size covers the recorded byte count. Retry the backup chain if the check fails. Log `snapshot:none` when all methods fail. Without a verified update or backup, Auto stops with `skipped:no-backup`. Manual compaction can proceed even if no backup succeeds.

Once the saved file matches the readback, start cleanup in the background. Run one scan at a time, including for `note-before` saves. Protect files verified during the scan. Just before removal, check for reminders awaiting delivery or restored during the scan. The daily scan also removes regular, non-symlink `leases/<session>.json` files more than 24 hours past expiry. Use the modification time for malformed leases. Skip active local leases and require the observed version for removal.

Keep all snapshots up to 24 hours old and the newest five older snapshots per session. Exclude `note-before` files from the count. Remove backups older than 14 days unless a reminder or pending handoff references them.

With cards enabled, use a verified changed block first. For `card:unchanged`, prefer a nonempty section matching the session ID prefix. Then try `lastVerifiedKey` before the other owned keys. Without one, omit the card entirely. At 95% of the window skip the model turn (`card:skipped-full`). Recheck the selected block and backup before sending instructions, including on desktop. Log `compacted:summarizer` with `card` set to `verified`, `previous` or `snapshot`.

Include up to 12,000 characters of the card, counting the link to the full note if truncated. Ask for the current card verbatim at the end of the summary. Mark earlier cards as background. After compaction, attach the available paths to the next user message as in section 5.

If Claude is still busy after the card turn, poll after delays of 250 ms, 1 second, 3 seconds and 10 seconds. If a manual compaction is still blocked after the last delay only because the session is `busy`, and the main turn has ended, the work belongs to the background: go ahead. Retry a transient `$.session.compact` failure with the same card and snapshot after 5 seconds, 30 seconds and 2 minutes. Check for a draft and running work each time. Stop polling after ten minutes. If context has dropped below 60% of the original token count, log `compacted:detected` and skip the retry. A skip reports the engine's reason. A successful result takes precedence over typing while the request was running.

For a known desktop incompatibility, queue `/compact stopover-<n>-<n>`. Only a matching manual event may consume the marker. After two minutes replace an expired marker once. Reject stale markers.

### 5. Engine compactions

For main-session `auto` and unmarked `manual` events that Stopover did not ask for, start the snapshot in `session.compact`. The first `BACKUP_WAIT` (5 seconds) covers session lookup and attempt creation as well as the backup. Call `next(e)` once even if preparation or the backup fails. Race the work against an abortable `clock.sleep`. A refused sleep ends the wait immediately. Stopover's own requests already saved a backup or verified a card in section 4. Pass `precompute` and subagent events through untouched.

The engine can replace the transcript during compaction. When the timer expires or the host refuses it, forward the event and try to save up to 32 messages supplied with it. Use the original session lookup and wait for the home directory if necessary. Naming this file requires no clock call. If the transcript read stalls and the message backup fails, keep the known transcript path in the reminder. Ignore transcript reads that finish after forwarding. The first verified backup wins, even if both writes finish. With an empty event, discard late transcript reads and any live messages still in flight. Ignore transcript sizes read after forwarding. After success, wait up to another 5 seconds for a pending backup. If it still hasn’t finished, record `backup: none` and return the engine result without waiting for the log. A later write can leave a file on disk but cannot change the reminder.

A skip or failure leaves the snapshot on disk without a reminder. After success, queue the reminder in memory by source session ID before returning the result. Persist it to the transcript only while the session ID and generation still match. If the user switches sessions first, deliver the pending reminder on the next human prompt in the original session. Unsaved reminders last only for the current plugin process. The prompt claims pending reminders without waiting for a write. Cancel local work immediately. Allow up to one second for cancellation and reminder lookup in parallel. Leave an unread reminder for the next prompt. At turn completion, wait at most one second for pending reminder writes. Ignore delivered copies in this process even if disk cleanup stalls or fails. Restore the reminder if the host drops the prompt or strips its context. After a session switch, keep the restored reminder in memory for the source session. Log `compacted` under the source session ID even after a switch. Log writes and engine refreshes run in the background. Refresh the UI and measurements only in the original session. Include available paths even if one backup failed. Include the note path only with cards enabled. When a backup or transcript path is available, the English reminder ends with “Do not guess missing details. Use Grep to search this file.” Keep the reminder until a human prompt carries it successfully.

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
