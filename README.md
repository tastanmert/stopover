# Stopover 1.5.0

<img src=".claude-plugin/icon.png" width="88" alt="">

Stopover asks Claude Code to keep a Markdown note for each session. You can save the note and keep working, compact the conversation or start a fresh session. Only a verified note lets Stopover clear the conversation.

![Stopover in a terminal session: the row above the prompt passes the threshold, /stopover-compact writes the session note, checks it and compacts the conversation](assets/demo.gif)

## What you get

- Each session keeps one section in the note: what was done, what is still open, the next step, approaches that were ruled out, and the last command that worked. Sessions sharing a note use separate sections, newest first.
- When `/stopover-handoff` asks Claude to update the card, it waits for `STOPOVER-HANDOFF-READY` and checks for a unique matching heading on disk before clearing. Your first message in the new session gets the saved section as hidden context.
- With a cold prompt cache, Stopover can reuse the section this session updated during the last answer. It checks that the section is unique and unchanged before clearing.
- The row above the prompt shows context size at the limit you choose. Stopover displays one short line in English or Turkish and sends Claude the detailed instructions as hidden context.
- Stopover makes no network requests and no extra model calls to keep the cache warm. Snapshots and logs stay under `~/.claude/stopover/`.

## Requirements

- Claude Code with plugin hooks modules. Tested on 2.1.345, in the terminal and in the Claude desktop app, on macOS.
- Stopover installs a small companion plugin, `stopover-relay`, as a dependency. Keep both enabled. If the relay is disabled, Claude Code does not load Stopover either.

## Install

In Claude Code:

```text
/plugin marketplace add tastanmert/stopover
/plugin install stopover@stopover
```

Or from a shell:

```bash
claude plugin marketplace add tastanmert/stopover
claude plugin install stopover@stopover
```

`stopover-relay` is installed with it. Restart Claude Code, then run `/stopover` to check that it is active.

## Using the status row

At the limit, choose **Compact & continue** or **Start fresh**. **Hide** dismisses the row until the context crosses the limit again. When Claude Code compacts on its own, Stopover announces it and mentions the backup if it saved one. Check **History** or `/stopover` for before and after sizes.

Open **Settings** to save just the note or change the alert limit and mode for all sessions. Auto is the default alert limit. The fixed presets are 150K, 250K, 400K and 600K. Select a dimmed preset to see the current model's limit. If there's room, **History** shows the last three actions with their local times. After the first measured reply following compaction, history shows the full input context. Older entries still show the summary count. Choose **Settings** again to close the panel.

The automatic limit uses the session's base context and how fast it grows per model call, adjusted for the model's cache prices and cache lifetime. On Haiku 5.5 it aims for 85K or 95K when possible because a prompt over 100K costs five times as much for the whole request. If the measured base leaves too little room, especially in a 200K window, Stopover tells you once and leaves compaction to Claude Code.

**Manual** is the default. Use a button or command to save a note or compact the conversation.

**Auto** asks Claude Code to compact with the best session note it can verify. It never runs `/clear`. Stopover waits for another answer if Claude Code reports a cold or expired prompt cache. When you start or resume a session, Auto requires a warm cache until Claude answers. After that, Auto can run if the cache status is unknown. After compaction, Auto waits for a new context measurement.

- At or above the alert limit, Stopover waits three seconds after Claude finishes an answer. If the answer already updated your section, Stopover uses it without another model turn.
- Below the limit, Stopover waits 45 minutes from the last model response. Context must reach both 200K and the midpoint between the base and the limit. If your computer sleeps, Claude Code may compact first.

Stopover checks the timers when you open or load a session and when you switch to Auto. Typing or starting a turn cancels the wait. Claude must be idle with an empty prompt box and no active tool calls. Background shells only block **Start fresh**.

After a failed automatic attempt, Stopover waits a minute before trying again. A second failure extends the wait to five minutes. After three failures it suggests **Compact & continue**. A rejected prompt gets one retry. If Claude Code explicitly skips compaction, Stopover shows the reason and stops retrying. Cancelling a card turn costs no attempt and pauses new automatic card turns for ten minutes.

At 95% of the context window Stopover skips the note request. It uses your last section if it can verify it on disk. Without a usable note, it sends the summarizer a backup and the transcript path. If both backup methods fail, Claude can still compact using the conversation and transcript path.

To keep **Settings** visible below the limit, set `meter` to `always` in `/config`.

## Commands

| Command | What it does |
| --- | --- |
| `/stopover` | Shows the context size and limit, current mode, note path and up to five recent log entries. |
| `/stopover-note` | Writes and verifies the note without compacting or clearing the conversation. |
| `/stopover-compact [focus]` | Compacts with your latest verified section or a backup. The optional focus tells Claude what to keep, for example `/stopover-compact keep the migration plan`. |
| `/stopover-handoff` | Clears only after verifying an updated note. If verification or clearing fails, type `/clear` within ten minutes to carry over the paths and any available section. |

## Settings

You can also change Stopover's settings in `/config` or under `/plugin`. To edit `~/.claude/settings.json` directly, use this format.

```json
{
  "pluginConfigs": {
    "stopover@stopover": {
      "options": {
        "compactAt": 0,
        "mode": "manual",
        "handoffFile": "~/Documents/Notes/Claude sessions.md",
        "language": "auto"
      }
    }
  }
}
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `meter` | `threshold` | `always` keeps a dim context row with a Settings button below the threshold and after dismissal. |
| `mode` | `manual` | Choose `auto` to save a note and compact at the limit or after 45 minutes idle from 200K tokens. |
| `compactAt` | `0` | Auto calculates the alert limit from the session’s base context, growth per model call and model price. Enter a positive token count for a fixed limit. Both use the engine limit when available. `/stopover` shows the value in use. |
| `handoffFile` | blank | Path to the note. Absolute, or starting with `~`. If a path is relative or contains a line break, Stopover warns you and uses the default. A blank setting gives you one note per project under `~/.claude/stopover/notes/`. |
| `language` | `auto` | `en` or `tr`. `auto` follows the `language` setting in `~/.claude/settings.json` and uses English for anything other than Turkish. |

## Using it with Obsidian

Point `handoffFile` at a note in your vault:

```json
"handoffFile": "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/MyVault/Claude/Sessions.md"
```

- Claude adds new sections above the first `##` heading and updates existing sections in place. Stopover protects YAML front matter and ignores headings inside code fences.
- When a note contains another section, Stopover rejects a full-file Write and asks Claude to edit its own section. During a card turn it also checks Edit and MultiEdit for changes to neighboring sections. A shell command can still change other sections. In that case Stopover saves the previous note under `snapshots/` and attaches a warning to your next message. It leaves the shared file as written.
- If iCloud has evicted the file, open the note once to download it. Stopover leaves the placeholder alone and can still compact using a backup.
- Claude follows the session card format in your project's `CLAUDE.md` or `AGENTS.md`. Only `/stopover-handoff` asks Claude to run the project's closing routine.

## What happens on disk

| Path | Contents |
| --- | --- |
| your `handoffFile` | The session note. |
| `~/.claude/stopover/notes/` | Default notes, one per project. |
| `~/.claude/stopover/snapshots/<session>/` | Conversation backups mask common secret formats. A `note-before-*.md` file contains the original shared note in full. Keep these files private. |
| `~/.claude/stopover/log.jsonl` | The last 2,000 events, including the start and outcome of each attempt. |

After compaction, Stopover attaches the note path and any available snapshot and transcript paths to your next message as hidden context. Stopover keeps all snapshots from the last 24 hours and up to five older snapshots per session. It keeps `note-before` copies for 14 days outside that count. Cleanup removes backups older than 14 days unless a reminder or pending handoff still needs them.

The `attempt` field links entries for one operation. Automatic attempts use kind `auto-compact`. The `trigger` field is `limit` for the three-second wait and `idle` for the 45-minute wait.

| Result | Meaning |
| --- | --- |
| `started` | A requested action began. This entry appears only in the log file. |
| `saved:note` | Stopover verified the update and left the conversation open. |
| `saved:unchanged` | The previous note is still on disk. |
| `saved:fresh-card` | In 1.2.0, the last answer updated the note. Older automatic saves use kind `auto-note`. |
| `saved:engine-compacted` | Claude Code already compacted the conversation, so Stopover kept the verified note and skipped a second summary. |
| `card:reused` | Auto or handoff used the section updated during the last answer. |
| `compacted:summarizer` | Claude Code compacted. The `card` field records `verified`, `previous` or `snapshot`. |
| `compacted:by-other` | Another summary finished while Stopover was waiting. |
| `compacted:detected` | Context size dropped below 60% of its original size, so Stopover skipped the retry. |
| `cleared` | Handoff finished and the session was cleared. |
| `compacted` (kind `official`) | Claude Code compacted on its own. Stopover did not change it. |
| `waiting:handoff` | Stopover kept the conversation open. The handoff paths are available for ten minutes. |
| `failed:note` | Just save a note could not verify a section. The notice explains why. |
| `skipped:…` | Stopover stood down, for example because you were typing or the session was busy. |

## Limitations

- If you open the same session twice with `--resume`, both processes can start Auto independently.
- Auto can still compact without a card if both the transcript backup and the message backup fail.
- The first Write is not atomic. If it reports overwriting another session’s changes, Stopover tries to save them in a `note-before` backup and warns you.

## Troubleshooting

- **The row never shows up.** With `meter` set to `threshold`, it appears when the context reaches the limit. Run `/stopover` to see the numbers.
- **`/stopover` is unknown.** Check `claude plugin list`. `stopover@stopover` and `stopover-relay@stopover` should both be enabled. Restart Claude Code after installing or updating.
- **`card:others-changed-kept`**. Check the listed sections against the `note-before-*.md` file before restoring any text. Another session may have archived its own section.

## Uninstall

```bash
claude plugin uninstall stopover@stopover
claude plugin uninstall stopover-relay@stopover
claude plugin marketplace remove stopover
```

Your notes stay where they are. Remove `~/.claude/stopover/` if you also want the snapshots and log gone.

## Development

```bash
claude plugin validate .
claude plugin validate relay
claude plugin test .
claude plugin test relay
node --test tests/
```

`docs/design.md` has the full design, including the threshold formulas and result codes.

## Credits

Parts of the cache handling are adapted from [cache-maxxing](https://github.com/5m0k3/cache-maxxing) by 5m0k3 (MIT).

## License

MIT. See [LICENSE](LICENSE).

## 1.5.0

- History shows the full context measured after compaction when available.
- The alert limit defaults to Auto. Saved fixed limits still apply.

## 1.4.0

- Compaction no longer stops halfway. Stopover uses this session's verified note, then an earlier verified note, then the conversation backup.
- Stopover recognizes sections keyed by a project's own session ID, including sections written before Stopover asked. Only edits made by this session's own tool calls count as proof.
- Edits that would change another session's section are refused. If another process changes the note during a turn, Stopover keeps a copy of the earlier note.
- Auto retries temporary failures up to three times per crossing and waits longer after you interrupt it. Background shells no longer block compaction.
- If a handoff cannot verify the note, the session stays open. Running `/clear` yourself within ten minutes still carries the note path over.

## 1.3.0

- Auto now saves a note and compacts once Claude is idle. At the alert limit, it waits three seconds after an answer.
- Below the limit, sessions with at least 200K tokens get the same treatment after 45 minutes of inactivity, ahead of Claude Code's idle compaction.
- An automatic job you stop by typing can start again after the next answer.

## 1.2.0

- Settings now offers Manual and Auto. Auto saves a session note once at the alert limit when Claude is idle. In 1.2.0, only Claude Code initiated automatic compaction.
- `/stopover` shows the current mode. History distinguishes automatic notes from manual saves.

## 1.1.4

- The History row uses short labels and whole thousands (`oto özet 343K → 42K`), so three entries fit on one line. `/stopover` keeps the full wording.

## 1.1.3

- Clearer wording on buttons, notices and history. Compact & continue, Start fresh and Just save a note say what happens; the row says when the context is past the alert limit; skipped entries name the reason.
- When Claude Code compacts automatically, a notice shows the sizes and whether a backup copy was saved.

## 1.1.2

- Context, Limit and Recent share one label column, so their values line up. Buttons stay on the right.

## 1.1.1

- The settings panel puts the limit presets and Just save a note on one row. Narrow views keep two rows.

## 1.1.0

- Removed automatic mode and the tool gate. Stopover acts when you choose a button or run a command.
- Removed Relay's direct compaction path. Stopover now uses Claude Code's summarizer.
- If Claude Code compacts while the note is being written, handoff still runs and Compact & continue skips a second summary.
- Every attempt writes a `started` entry before work begins. Recent activity hides those entries.
- With a cold cache, handoff can reuse a fresh note without a model turn.
- Removed the cold-cache cost warning.

## 1.0.5

- Simpler labels: the row, buttons, settings panel and recent activity use plain words.
- Save note works when the project's own card format puts a different session id in the heading than Stopover saw before.

## 1.0.4

- The mode and threshold buttons in Settings now save. In 1.0.3 they showed "could not complete" because the plugin looked for its own settings under the wrong name.

## 1.0.3

- Settings above the prompt lets you change the default mode and compaction threshold. The panel also shows recent activity.
- You can pause automatic compaction for the current session and resume it later.
- Save note and `/stopover-note` update the note without ending the session.
- The status row shows the time left until compaction or the reason for a delay.

## 1.0.2

- The tool gate now waits until 40,000 tokens before Claude Code's own auto-compaction, so long turns are not cut off early.
- Background agents now count as busy work: the gate and automatic compaction wait for them, like background shells.

## 1.0.1

- Optional context row below the threshold: set `meter` to `always` to see the context, cache and mode at all times.

## 1.0.0

- First public release.
- Claude writes a session note, and Stopover checks it on disk before it compacts or hands off. After `/clear`, the saved section comes back as hidden context.
- Auto mode follows Claude Code's own compaction window, so the note gets written before the engine's auto-compaction starts.
- Sessions that share a note keep separate sections, newest first.
- Other sessions can rewrite or archive their own sections in a shared note while a card is being written. Only changes made by this session's own tool calls are checked.
- Notes in an Obsidian vault work: frontmatter and links stay as they are, and iCloud placeholders are handled.
- Note paths can use `~`. Windows paths and notes with BOM or CRLF line endings work.
- The status line shortens paths under your home folder to `~`.
- `/stopover-handoff` works in the desktop app. Task notifications, schedules and other sessions can't start it.
- Local audit log. No network requests.
