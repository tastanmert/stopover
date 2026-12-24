# Stopover 2.0.4

## User actions

In Manual mode (default), a button or command starts each Stopover attempt. Claude Code can still compact on its own. Cards are off by default. Set `handoffCards` to `true` to enable note and handoff actions and include a card in Stopover compactions. The alert limit defaults to Auto. The [threshold calculation](design.md#internal-constants) uses measured context and is capped by the engine limits. Settings also offers fixed limits. Settings saves the mode and limit for all sessions.

With cards off, check for `handoffFile` or a Markdown file under `notes/` at the first interactive start. Show the upgrade notice once across sessions if either exists. A missing directory completes the check. Retry other read failures at the next interactive start.

| Command | Button | Log kind | Success |
| --- | --- | --- | --- |
| `/stopover-note` | Just save a note | `note` | `saved:note` |
| Automatic at the alert limit or after inactivity | Mode set to Auto | `auto-compact` | `compacted:summarizer` or `saved:engine-compacted` |
| `/stopover-compact [focus]` | Compact & continue | `manual` | `compacted:summarizer` or `saved:engine-compacted` |
| `/stopover-handoff` | Start fresh | `handoff` | `cleared` |

`/stopover` displays status, mode and up to five recent entries. The panel shows up to three outcomes when there is room below Mode. Both omit `started` and show measured post-compaction context when available. Older entries use the original summary count.

## Automatic notes and compaction

Evaluate Auto at session start or load, on switching to Auto, after main turns and between the steps of a main turn. Ignore subagent and card turns. Schedule one timer.

| Trigger | Condition | Initial wait |
| --- | --- | --- |
| `limit` | At or above the effective limit after an answer or initialization | 3 seconds, or 1 minute after an API error |
| `limit` | At or above the effective limit after the tools of a step, cards off | None. The engine compacts before its next request. |
| `idle` | At least 200K tokens and halfway from base to limit, below the limit | 45 minutes from the last model response |

Pause Auto while waiting for a post-compaction measurement. Require a warm cache before the first answer after startup or load. Check for an explicitly cold or expired cache when scheduling, before launching and immediately before submitting. Refresh the window and engine limit before starting. Cap Auto and fixed limits at `engineAt - 40000`, or 60% of the window if the engine limit is unknown. Auto also caps the limit at 500K. If the base is measured and the [calculated floor](design.md#internal-constants) cannot fit, leave compaction to Claude Code and notify the user once per session. Fixed limits keep a floor of `max(60000, lastCompactAfter + 40000)`. Leave a fixed-limit job to the engine if its floor exceeds the engine limit.

Cancel the wait on typing, human submission or a new main turn. Require an ended main turn, an empty composer and no running main tool. A background agent does not block an automatic job. Include running agents and their IDs in the summary instructions. Add the [kept-lessons request](design.md#kept-lessons) to every summary Stopover asks for, and never to one the engine or a plain `/compact` starts. Background shells block only handoff. Check temporary blocks every five minutes while the cache is warm. After the card turn, poll a busy session after delays of 250 ms, 1 second, 3 seconds and 10 seconds.

During a turn, lower the engine's own limit with `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` in the current process after the last tool result, and restore it when `session.compact` arrives, at the next step or when the turn ends. Never end the turn and never write settings. Require Auto mode, disabled cards, enabled engine auto-compaction, an empty composer and a saved backup. A skip or failure must leave the turn running.

Past the limit, each result must end in a compaction, an armed timer or a named event that schedules the next attempt. The [retry table](design.md#retries) lists every result. Persist `auto` as `{ attempts, nextAt, waits?, last, noBackupNotified? }` or null. Retry failures after 1, 5, 10 and then every 20 minutes with one notice at the third. After six failures, or three that spent a card turn, require an answer before each further attempt. Show the next attempt in the context row and `/stopover` from the third failure on. Only Hide, a retry in progress or a reset removes that warning; a regular message does not. After a Stop the engine refuses plugin commands and prompts until someone sends input. Record `skipped:stopped`, cost no attempt, set no timer and retry after the next answer. Treat a state saved by 2.0.2 with `nextAt: null` the same way. Ask the user to retry a dropped manual submission. Interruptions cost no attempt. Back off for one minute, then five, with at least ten minutes after an interrupted card turn. Reset on successful compaction, `/clear`, a new session or a drop below the trigger's minimum.

## Card and session boundaries

Note checks and card turns apply only when cards are enabled.

- Compare notes up to 4 MiB only during main-agent calls targeting the note. Only successful writes count. For Edit and MultiEdit, require each changed block to match the predicted edit. For Bash, require the command to mention the filename and the section heading or its eight-character key.
- Outside card turns, reuse only sections with the session ID prefix or an already verified key. During a card turn, accept the session ID prefix and stored keys. Save a new key only after verifying the selected block on disk.
- Parse headings outside YAML and code fences. A heading in the reply must match exactly one eligible change still on disk. If it fails to match, verification fails. For note saves and compaction without a hint, take the last eligible change, excluding new keys added together in one call.
- Create an empty session heading with a version check only for missing notes. Remove an unused placeholder only if its version still matches. Reject Write on the target note. Deny a predictable Edit or MultiEdit that would overwrite another section. For changes observed after a call, preserve the pre-turn note and warn on the next message. Never restore the shared file automatically.
- Prefer the session ID prefix for unchanged sections, followed by the last verified key and then other owned keys. At 95% full, skip the card turn for compaction. Without a card, compact from the snapshot. If it fails, try masked session messages, then a transcript pointer. Auto requires a verified update or a backup.
- Reuse the last answer's verified update for Auto or cold-cache handoff. Require `STOPOVER-HANDOFF-READY` only for a new handoff card turn. Recheck the unique matching heading and block before every `/clear`. If verification fails, leave the session open. Preserve the paths and any owned card for ten minutes, including after `failed:clear`. Bind only when the source session clears into a different ID. Cancel on resume or fork.
- Retry transient compaction errors after 5 seconds, 30 seconds and 2 minutes without another card turn. Stop polling for a free session after ten minutes. Show a skip reason once and retry with backoff. Requeue an expired desktop marker once. Record success if Claude finishes while the user types.
- Forward engine `auto` and unmarked `manual` events unchanged, unless Stopover asked for them during a turn, after waiting up to 5 seconds for the backup. Include setup in that wait. Forward even if setup or the backup fails. A refused timer ends the wait immediately. Skip precomputation and subagents.
- Discard transcript and live message reads that finish after forwarding. On timeout or timer refusal, start an independent backup from available event messages. Allow a late home directory lookup. Keep the known transcript path if the read stalls and the message backup fails. Use the first verified backup and ignore later results. After success, allow up to 5 more seconds for a pending backup. Omit later backups from the reminder.
- Verify snapshots by reading them back. Run one cleanup scan at a time in the background. Check for pending or restored reminders before removing a file. Protect new files. On the daily scan, remove regular `leases/<session>.json` files more than 24 hours past expiry using `ifVersion`. For malformed leases use the modification time. Skip symlinks and active local leases.
- Mask cookie headers and curl cookie options. Handle escaped quotes in password flags and recognize secret fields such as `access_token_prod`. Include versioned Discord webhook URLs. Preserve token counts and keyboard settings.
- Mask Telegram bot tokens with 6 to 10 digit IDs, including those in API URLs. Mask Slack and GovSlack webhook URLs with `T…/B…/…` paths. Preserve trailing path segments.
- Queue available paths for the first human prompt in the source session before returning success. Keep an unsaved reminder in memory across session switches until delivery or plugin exit. Deliver pending reminders without waiting for their writes. Allow one second for disk lookup and cancellation in parallel. Limit the wait for reminder writes at turn completion to one second. Suppress delivered copies even when deletion fails. Restore reminders on dropped prompts or stripped context, writing only in the original session. Log success under the original session ID. Return the engine result without waiting for logging or a window refresh. Include the Grep reminder when a backup or transcript path is available. Include the note path only with cards enabled. If Claude compacts first, avoid a second summary.

## Log results

Group entries by `attempt` and ignore malformed JSON lines. When an exception, a skip or a dropped prompt ends an attempt, add `error`: masked first, then collapsed to one line and cut to 300 characters. Each attempt records `started` with its kind and initial token count before any snapshot or model turn. Record one outcome per attempt. For `compacted:summarizer` include a `card` field with `verified`, `previous` or `snapshot`. The `backup` field records the source as `transcript`, `messages` or `pointer`, or `none` if all failed or the backup timed out. Intermediate events do not close an attempt. Successful compactions keep `tokensAfter` from the compaction result and add `contextAfter` on the first available measurement after a main-model response.

| Result | Meaning |
| --- | --- |
| `saved:fresh-card` | Legacy `auto-note` result for a section updated by the main answer. |
| `card:reused` | Auto or handoff skipped the model turn to use the updated section. |
| `card:inline` | The hidden instruction was missing. Stopover resubmitted it in the prompt. |
| `card:numbers-mismatch` | A count in the note differs from the measurement by more than 25%. |
| `skipped:user-turn`, `skipped:edit` | A user turn or draft edit interrupted the attempt. |
| `skipped:session-changed`, `skipped:replaced` | A session change or a new request superseded the work. |
| `skipped:engine-compacted` | The engine compacted before a matching card was active. |
| `skipped:blocked`, `skipped:clear`, `skipped:command` | A safety check stopped the action, a clear attempt or the desktop command. |
| `skipped:compact` | The engine skipped the requested summary. |
| `skipped:handoff-not-cleared` | The start event was missing or did not confirm a valid handoff. |
| `failed:preparation` | The job could not start. |
| `saved:unchanged` | The note-only job found the previous section unchanged. |
| `compacted:in-turn` | The engine compacted at Auto's request between two steps of a turn. |
| `compacted:by-other` | Another compaction completed while the summary was pending. |
| `compacted:detected` | Context dropped below 60% of the original count before a retry. |
| `failed:card-submit`, `failed:note` | Prompt submission or note-only verification failed. |
| `waiting:handoff` | No verified update. Keep the paths for a manual clear. |
| `card:unchanged`, `card:skipped-full` | An earlier card was available or the context was too full for a new turn. |
| `card:others-changed-kept` | Other sections changed during a tool call. Preserve the previous version. |
| `snapshot:fallback`, `snapshot:pointer`, `snapshot:none` | Stopover saved recent messages, saved a transcript pointer or exhausted all backups. |
| `skipped:other-process` | Another process holds the lease or Stopover could not confirm ownership after the version changed. |
| `skipped:lease-error` | A storage error prevented Auto from acquiring a lease or stopped a manual or automatic job during a lease check or renewal. Only an acquisition error lets a manual job proceed without a lease. A renewal failure during compaction or `/clear` preserves the result of that call. |
| `skipped:no-backup` | Auto could not save a backup or verify a new card. |
| `skipped:interrupted` | The card turn, or a turn that was about to compact, was interrupted. |
| `skipped:engine-declined` | The engine sent its next request without compacting. |
| `skipped:host-wait` | The engine is not accepting plugin requests yet because the session waits for auto mode. |
| `skipped:stopped` | The engine refused the command or prompt because the turn was stopped and nobody has sent input since. |
| `deferred:…` | Past the limit, but Auto waits. Logged once for each new reason and outside any attempt. |
| `auto:gave-up` | Written by 2.0.2 and earlier after three failures. |
| `failed:compact`, `failed:command`, `failed:timeout` | The summary or desktop command failed, or the queue expired. |
| `failed:clear`, `failed:reminder` | The session could not be cleared or the new session could not store its reminder. |
