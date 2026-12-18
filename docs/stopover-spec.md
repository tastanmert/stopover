# Stopover 1.2.0

## User actions

In Manual mode (default), a button or command starts each attempt. The alert limit defaults to 250K tokens, subject to the [engine limits](design.md#internal-constants). Settings saves the mode and limit for all sessions.

| Command | Button | Log kind | Success |
| --- | --- | --- | --- |
| `/stopover-note` | Just save a note | `note` | `saved:note` |
| Automatic at the alert limit | Mode set to Auto | `auto-note` | `saved:note` or `saved:fresh-card` |
| `/stopover-compact [focus]` | Compact & continue | `manual` | `compacted:summarizer` or `saved:engine-compacted` |
| `/stopover-handoff` | Start fresh | `handoff` | `cleared` |

`/stopover` displays status, mode and up to five recent entries. The panel shows up to three outcomes when there is room below Mode. Both omit `started`.

## Automatic notes

Only an uninterrupted main-agent answer outside a card turn qualifies. With `mode=auto`, no Stopover job running and context at or above the effective limit, use the session section if the answer just updated it. Otherwise wait three seconds. Cancel on typing or a new turn. Check the same session and generation, Auto mode, threshold and idle status again. Skip silently if there is a draft, an active tool or another job. The next answer can qualify.

Set `autoNoted` when accepting a fresh card or starting an automatic note. Keep it set even if the engine refuses submission. Reset it below the threshold, on successful compaction by either path, on `/clear` or in a new session. Auto only saves a note. Claude Code decides when to compact automatically.

## Card and session boundaries

- Verify the heading and changed section on disk before acting. A normal handoff requires `STOPOVER-HANDOFF-READY`. Other card turns require `STOPOVER-CARD-READY`.
- Pass engine compactions through unchanged. For successful main-session auto and unmarked manual compactions, save a snapshot and attach a reminder to the next user message. Record `compacted` with kind `official` separately.
- If the engine compacts during a card turn, finish verification. Handoff still clears the session, and note-only still saves. Compact & continue reports `saved:engine-compacted` without a second summary. If verification already finished, cancel the outstanding summary and invalidate any desktop queue marker.
- With a cold cache, reuse the section only if its body changed during the last answered main turn and the block still matches on disk. Require a known key and a unique section in the same session and file. Otherwise submit a normal card prompt.
- Recheck the block before each `/clear`. Bind the reminder only to a different session ID reported with source `clear` within two minutes. The ID change alone does not close the attempt.

## Log results

Each attempt records `started` with its kind and initial token count before any snapshot or model turn. It ends with one success from the table above or one failure or skip. Intermediate events do not close an attempt.

| Result | Meaning |
| --- | --- |
| `saved:fresh-card` | The main answer updated the section. Record only this result with kind `auto-note`, without `started` or a new model turn. |
| `card:reused` | Handoff skipped the model turn and entered the clear flow. |
| `card:inline` | The hidden instruction was missing. Stopover resubmitted it in the prompt. |
| `card:numbers-mismatch` | A count in the note differs from the measurement by more than 25%. |
| `skipped:user-turn`, `skipped:edit` | A user turn or draft edit interrupted the attempt. |
| `skipped:session-changed`, `skipped:replaced` | A session change or a new request superseded the work. |
| `skipped:engine-compacted` | The engine compacted before a matching card was active. |
| `skipped:blocked`, `skipped:clear`, `skipped:command` | A safety check stopped the action, a clear attempt or the desktop command. |
| `skipped:compact` | The engine skipped the requested summary. |
| `skipped:handoff-not-cleared` | The start event was missing or did not confirm a valid handoff. |
| `failed:preparation`, `failed:snapshot` | Preparation or snapshot verification failed. |
| `failed:card-read`, `failed:card-submit`, `failed:card` | The note could not be read, submitted or verified. |
| `failed:card-owner`, `failed:card-others-changed` | The section key failed verification or the edit affected protected content. |
| `failed:compact`, `failed:command`, `failed:timeout` | The summary or desktop command failed, or the queue expired. |
| `failed:clear`, `failed:reminder` | The session could not be cleared or the new session could not store its reminder. |
