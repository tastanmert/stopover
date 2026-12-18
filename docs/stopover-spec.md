# Stopover 1.4.0

## User actions

In Manual mode (default), a button or command starts each attempt. The alert limit defaults to 250K tokens, subject to the [engine limits](design.md#internal-constants). Settings saves the mode and limit for all sessions.

| Command | Button | Log kind | Success |
| --- | --- | --- | --- |
| `/stopover-note` | Just save a note | `note` | `saved:note` |
| Automatic at the alert limit or after inactivity | Mode set to Auto | `auto-compact` | `compacted:summarizer` or `saved:engine-compacted` |
| `/stopover-compact [focus]` | Compact & continue | `manual` | `compacted:summarizer` or `saved:engine-compacted` |
| `/stopover-handoff` | Start fresh | `handoff` | `cleared` |

`/stopover` displays status, mode and up to five recent entries. The panel shows up to three outcomes when there is room below Mode. Both omit `started`.

## Automatic notes and compaction

Evaluate Auto at session start or load, on switching to Auto and after main turns. Ignore subagent and card turns. Schedule one timer.

| Trigger | Condition | Initial wait |
| --- | --- | --- |
| `limit` | At or above the effective limit after an answer or initialization | 3 seconds |
| `idle` | At least 200K tokens and below the effective limit | 45 minutes |

Refresh the window and engine limit before starting. Use the lower of the requested limit and `engineAt - 40000`. When the engine limit is unknown use 60% of the window as the cap. Keep a floor of `max(60000, lastCompactAfter + 40000)`. Leave the job to the engine if this exceeds its own limit.

Cancel the wait on typing, human submission or a new main turn. Require idle status, an empty composer and no running tool. Background shells block only handoff. Retry temporary blocks twice at five-minute intervals. After the card turn, poll a busy session after delays of 250 ms, 1 second, 3 seconds and 10 seconds.

Persist `auto` as `{ attempts, nextAt, last }` or null. Retry failed jobs after one minute and five minutes. Stop at three failures with one notice. Retry a dropped automatic submission once after a minute. Ask the user to retry a dropped manual submission. Interruptions cost no attempt. Back off for one minute, then five, with at least ten minutes after an interrupted card turn. Reset on successful compaction, `/clear`, a new session or a drop below the trigger's minimum.

## Card and session boundaries

- Compare notes up to 4 MiB only during main-agent calls targeting the note. Only successful writes count. For Edit, MultiEdit and Write, require each changed block to match the predicted edit. For Bash, require the command to mention the filename and the section heading or its eight-character key.
- Outside card turns, learn keys of newly written sections or changed bodies. If several keys change together, accept only previously owned keys. During a card turn, accept the session ID prefix and stored keys. Save a new key only after verifying the selected block on disk.
- Parse headings outside YAML and code fences. A heading in the reply must match exactly one eligible change still on disk. If it fails to match, verification fails. Without a hint, take the last eligible change, excluding new keys added together in one call.
- Reject Write on a shared note. Deny a predictable Edit or MultiEdit that would overwrite another section. For changes observed after a call, preserve the pre-turn note and warn on the next message. Never write back to the shared file.
- Prefer the session ID prefix for unchanged sections, followed by the last verified key and then other owned keys. At 95% full, skip the card turn for compaction. Without a card, compact from the snapshot. If it fails, try masked session messages, then keep the summary instructions and any available card or transcript path.
- Reuse the last answer's verified update for Auto or cold-cache handoff. Recheck before every `/clear`. If verification fails, leave the session open. Preserve the paths and any owned card for ten minutes, including after `failed:clear`. Bind only on a different session ID with source `clear`.
- Retry transient compaction errors after 5 seconds, 30 seconds and 2 minutes without another card turn. Stop polling for a free session after ten minutes. Show a skip reason and stop. Requeue an expired desktop marker once. Record success if Claude finishes while the user types.
- Pass `auto`, `precompute` and unmarked `manual` through unchanged. On successful engine compaction, save a snapshot and attach a reminder. Preserve existing reminders if the save fails. If Claude compacts first, avoid a second summary.

## Log results

Group entries by `attempt` and ignore malformed JSON lines. Each attempt records `started` with its kind and initial token count before any snapshot or model turn. Record one outcome per attempt. For `compacted:summarizer` include a `card` field with `verified`, `previous` or `snapshot`. The `backup` field records the source as `transcript` or `messages`, or `none` if both failed. Intermediate events do not close an attempt.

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
| `compacted:by-other` | Another compaction completed while the summary was pending. |
| `compacted:detected` | Context dropped below 60% of the original count before a retry. |
| `failed:card-submit`, `failed:note` | Prompt submission or note-only verification failed. |
| `waiting:handoff` | No verified update. Keep the paths for a manual clear. |
| `card:unchanged`, `card:skipped-full` | An earlier card was available or the context was too full for a new turn. |
| `card:others-changed-kept` | Other sections changed during a tool call. Preserve the previous version. |
| `snapshot:fallback`, `snapshot:none` | The backup came from session messages or neither method worked. |
| `skipped:interrupted` | The card turn was interrupted. |
| `auto:gave-up` | The crossing reached three failed attempts. |
| `failed:compact`, `failed:command`, `failed:timeout` | The summary or desktop command failed, or the queue expired. |
| `failed:clear`, `failed:reminder` | The session could not be cleared or the new session could not store its reminder. |
