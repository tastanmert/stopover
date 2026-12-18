# Stopover 1.3.0

<img src=".claude-plugin/icon.png" width="88" alt="">

Stopover saves a Markdown note when you ask Claude Code to compact a conversation or start a new session. It checks the note on disk before it acts. You can also save the note and keep working in the same session.

In Auto mode, Stopover saves a note and asks Claude Code to compact when the session is idle. If Claude Code compacts first, Stopover saves a snapshot and adds a reminder to your next message.

![Stopover in a terminal session: the row above the prompt passes the threshold, /stopover-compact writes the session note, checks it and compacts the conversation](assets/demo.gif)

## What you get

- Each session keeps one section in the note: what was done, what is still open, the next step, approaches that were ruled out, and the last command that worked. Sessions sharing a note keep separate sections, newest first, and Stopover leaves the other sections as they are.
- `/stopover-handoff` clears the session after checking the note. Your first message in the new session gets the saved section as hidden context.
- If the prompt cache is cold and the last answered turn updated your section, Stopover can reuse it without asking Claude to write it again.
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

At the limit, choose **Compact & continue** or **Start fresh**. **Hide** dismisses the row until the context crosses the limit again. When Claude Code compacts on its own, a short notice shows the before and after sizes and whether a backup copy was saved.

Open **Settings** to save just the note or change the alert limit and mode for all sessions. The presets are 150K, 250K, 400K and 600K. Select a dimmed preset to see the current model's limit. If there's room, **History** shows the last three actions with their local times. Choose **Settings** again to close the panel.

**Manual** is the default. Use a button or command to save a note or compact the conversation.

**Auto** saves a note, checks it on disk and asks Claude Code to compact. It never runs `/clear`.

- At or above the alert limit, Stopover waits three seconds after Claude finishes an answer. If the answer already updated your section, Stopover uses it without another model turn.
- From 200K tokens up to the alert limit, Stopover waits 45 minutes after the last turn. This gives it a chance to save the note before Claude Code's idle compaction. If your computer sleeps, Claude Code may compact first.

Typing or sending a message cancels the wait, as does starting another turn. Switching to Manual, clearing or changing sessions, and a successful engine compaction also cancel it. Claude must be idle with an empty prompt box and no running tools or background shells. If blocked at the limit, Stopover checks again after the next answer. After the 45-minute wait it can retry twice, five minutes apart.

Once work starts at the limit, Stopover makes one attempt per crossing, even if it fails. If you stop it by typing or sending a message, the next answer can start it again. Compaction, a new session or a drop below the limit also lets it try again.

To keep **Settings** visible below the limit, set `meter` to `always` in `/config`.

## Commands

| Command | What it does |
| --- | --- |
| `/stopover` | Shows the context size and limit, current mode, note path and up to five recent log entries. |
| `/stopover-note` | Writes and verifies the note without compacting or clearing the conversation. |
| `/stopover-compact [focus]` | Writes the note, verifies it, then compacts. The optional focus tells Claude what to keep, for example `/stopover-compact keep the migration plan`. |
| `/stopover-handoff` | Writes the note, verifies it, then clears the session. The saved section is attached to your first message in the new session. |

## Settings

You can also change Stopover's settings in `/config` or under `/plugin`. To edit `~/.claude/settings.json` directly, use this format.

```json
{
  "pluginConfigs": {
    "stopover@stopover": {
      "options": {
        "compactAt": 250000,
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
| `compactAt` | `250000` | Token count at which the row appears. The effective threshold is the lowest of this value, 60% of the engine's compaction window, and 60,000 tokens before Claude Code's own auto-compaction. `/stopover` shows the value in use. |
| `handoffFile` | blank | Path to the note. Absolute, or starting with `~`. Blank means one note per project under `~/.claude/stopover/notes/`. |
| `language` | `auto` | `en` or `tr`. `auto` follows the `language` setting in `~/.claude/settings.json` and uses English for anything other than Turkish. |

## Using it with Obsidian

Point `handoffFile` at a note in your vault:

```json
"handoffFile": "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/MyVault/Claude/Sessions.md"
```

- Frontmatter, the title, intro text, wikilinks and callouts are kept. Each session's section is a normal `##` heading, so it shows up in the outline and in search.
- New sections go at the top, right before the first `##` heading. A session that already has a section updates it in place.
- Several sessions can write to the same note at the same time. Each one only checks its own section and accepts sections that other sessions add or update.
- iCloud vaults work. If iCloud has evicted the file (only a `.icloud` placeholder is on disk), Stopover stops with a short message instead of creating an empty note. Open the note once so iCloud downloads it.
- If your project's `CLAUDE.md` or `AGENTS.md` defines its own session card format or closing routine, Claude follows that instead of the default layout.

## What happens on disk

| Path | Contents |
| --- | --- |
| your `handoffFile` | The session note. |
| `~/.claude/stopover/notes/` | Default notes, one per project. |
| `~/.claude/stopover/snapshots/<session>/` | A Markdown snapshot of the recent conversation, taken before each compaction. Secrets in common formats are masked, but treat these files as private. |
| `~/.claude/stopover/log.jsonl` | The last 2,000 events, including the start and outcome of each attempt. |

Automatic attempts use kind `auto-compact`. The `trigger` field is `limit` for the three-second wait and `idle` for the 45-minute wait.

| Result | Meaning |
| --- | --- |
| `started` | A requested action began. This entry appears only in the log file. |
| `saved:note` | Stopover verified the note and left the conversation open. |
| `saved:fresh-card` | In 1.2.0, the last answer updated the note. Older automatic saves use kind `auto-note`. |
| `saved:engine-compacted` | Claude Code already compacted the conversation, so Stopover kept the verified note and skipped a second summary. |
| `card:reused` | Auto or handoff used the section updated during the last answer. |
| `compacted:summarizer` | Claude Code compacted with the verified note and Stopover's instructions. |
| `cleared` | Handoff finished and the session was cleared. |
| `compacted` (kind `official`) | Claude Code compacted on its own. Stopover did not change it. |
| `failed:card…` | The note could not be verified. The conversation was left as it was. |
| `skipped:…` | Stopover stood down, for example because you were typing or the session was busy. |

## Troubleshooting

- **The row never shows up.** With `meter` set to `threshold`, it appears when the context reaches the limit. Run `/stopover` to see the numbers.
- **`/stopover` is unknown.** Check `claude plugin list`. `stopover@stopover` and `stopover-relay@stopover` should both be enabled. Restart Claude Code after installing or updating.
- **`failed:card-others-changed`.** Something else changed a part of the note that does not belong to a session section during the note turn. Stopover kept your conversation. Run `/stopover-compact` again.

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
