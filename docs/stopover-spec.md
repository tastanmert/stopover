# Stopover 1.3.0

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

In Auto mode, reconsider the wait after each main-agent turn outside Stopover work. Exclude card turns, including cancelled cards. Schedule at most one timer.

| Trigger | Condition | Wait | If blocked |
| --- | --- | --- | --- |
| `limit` | Uninterrupted answer at or above the effective limit with `autoNoted: false` | 3 seconds | Leave the next answer eligible. |
| `idle` | Any turn ending at 200,000 tokens or more, below the effective limit | 45 minutes | Retry every 5 minutes, at most twice. |

Cancel on typing, human prompt submission, a new main turn or a work reset. Also cancel on `/clear`, a session change, switching to Manual or successful engine compaction. Ignore subagent turns and `precompute`.

On expiry, check the session and generation, Auto mode and the trigger's minimum token count again. Require Claude to be idle with no pending Stopover work, unsent text, active tools or background shells. If blocked, stay silent and leave `autoNoted` unchanged.

Set `autoNoted` before starting the job. Keep it set on failure. Clear it when the user's own activity stops the job (`skipped:edit`, `skipped:user-turn`, `skipped:blocked`, `skipped:replaced`). Reset it below the alert limit, on successful compaction, on `/clear` or in a new session. Record `kind: auto-compact` and the same `trigger` on all events for the attempt.

Save and verify the snapshot first. If the triggering answer updated this session's section, reuse that block without another model turn. Otherwise request the card without a consent string and verify it on disk. Follow Compact & continue for the summary and desktop fallback. Never run `/clear` automatically.

## Card and session boundaries

- Verify the heading and changed section on disk before acting. A normal handoff requires `STOPOVER-HANDOFF-READY`. Other card turns require `STOPOVER-CARD-READY`.
- Pass engine compactions through unchanged. For successful main-session auto and unmarked manual compactions, save a snapshot and attach a reminder to the next user message. Record `compacted` with kind `official` separately.
- If the engine compacts during a card turn, finish verification. Handoff still clears the session, and note-only still saves. Compact & continue and Auto report `saved:engine-compacted` without a second summary. If verification already finished, cancel the outstanding summary and invalidate any desktop queue marker.
- For handoff with a cold cache, reuse the section only if its body changed during the last answered main turn and the block still matches on disk. Require a known key and a unique section in the same session and file. Otherwise submit a normal card prompt.
- Recheck the block before each `/clear`. Bind the reminder only to a different session ID reported with source `clear` within two minutes. The ID change alone does not close the attempt.

## Log results

Each attempt records `started` with its kind and initial token count before any snapshot or model turn. It ends with one success from the table above or one failure or skip. Intermediate events do not close an attempt.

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
| `failed:preparation`, `failed:snapshot` | Preparation or snapshot verification failed. |
| `failed:card-read`, `failed:card-submit`, `failed:card` | The note could not be read, submitted or verified. |
| `failed:card-owner`, `failed:card-others-changed` | The section key failed verification or the edit affected protected content. |
| `failed:compact`, `failed:command`, `failed:timeout` | The summary or desktop command failed, or the queue expired. |
| `failed:clear`, `failed:reminder` | The session could not be cleared or the new session could not store its reminder. |
