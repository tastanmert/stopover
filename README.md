# Stopover 1.0.5

<img src=".claude-plugin/icon.png" width="88" alt="">

Stopover is a Claude Code plugin for long sessions. Before a conversation gets compacted or cleared, it has Claude write a short session note to a Markdown file. It checks that note on disk, and only after that does it compact or start a new session. The note can be any file you like, for example a note in your Obsidian vault.

Without it, a long session ends in one of two ways. Claude Code's automatic compaction kicks in at a moment you didn't choose, or you run `/clear` and lose the thread. Stopover makes that moment predictable and leaves a record you can read later.

![Stopover in a terminal session: the row above the prompt passes the threshold, /stopover-compact writes the session note, checks it and compacts the conversation](assets/demo.gif)

## What you get

- Each session keeps one section in the note: what was done, what is still open, the next step, approaches that were ruled out, and the last command that worked. Sessions sharing a note keep separate sections, newest first, and Stopover leaves the other sections as they are.
- In auto mode Stopover writes the note and compacts while the prompt cache is still warm, so the next message stays cheap. If the session keeps working past the threshold, it pauses new tool calls once and compacts before Claude Code's own auto-compaction would.
- `/stopover-handoff` saves the note and clears the session. Your first message in the new session gets the saved section as hidden context, so Claude picks up where you left off.
- At the limit, the row above the prompt shows context size and whether auto compact is on. In chat, Stopover shows one short line in English or Turkish. Claude receives the detailed instructions as hidden context.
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

Stopover starts in manual mode: it shows the status row and responds to its commands, and does nothing on its own. To let it compact for you, run `/stopover auto` in a session or set `mode` to `auto` (see Settings).

## Using the status row

At the limit, use **Save and compact** to save the note and compact the conversation, **Save, new session** to save the note and start a new session, or **Hide** to hide the row. Open **Settings** to turn **Auto compact** on or off and set the **Limit** for all sessions. The presets are 150K, 250K, 400K and 600K. Choose a dimmed preset to see the limit for the current model. Choose **Settings** again to close the panel.

**Pause in this session** stops automatic compaction and the tool gate until you choose **Resume auto compact**. You can still compact or start a new session manually. **Save note only** updates the note and leaves the conversation open.

The row shows when Stopover plans to compact or what it's waiting for. If there's room, **Recent** shows up to three actions with their local times. To keep **Settings** visible below the limit, set `meter` to `always` in `/config`.

## Commands

| Command | What it does |
| --- | --- |
| `/stopover` | Shows context size, limit, cache time, auto compact status, note path and the last five log entries. |
| `/stopover auto` or `/stopover manual` | Switches the mode for this session only. |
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
        "mode": "auto",
        "compactAt": 250000,
        "handoffFile": "~/Documents/Notes/Claude sessions.md",
        "language": "auto"
      }
    }
  }
}
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `mode` | `manual` | `auto` lets Stopover write the note and compact on its own. `manual` only shows the row and runs commands. |
| `meter` | `threshold` | `always` keeps a dim context row with a Settings button below the threshold and after dismissal. |
| `compactAt` | `250000` | Token count at which Stopover starts. The effective threshold is the lowest of this value, 60% of the engine's compaction window, and 60,000 tokens before Claude Code's own auto-compaction. `/stopover` shows the value in use. |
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

## How auto mode decides when to act

Stopover reads the engine's real compaction window. On a model with a 1M context window, Claude Code may still compact at about 367K tokens, and Stopover sizes its thresholds from that figure.

1. Once the context passes the threshold, Stopover waits for a quiet moment: at least two idle minutes, within the last ten minutes of the prompt cache. With the one-hour cache that is about 50 minutes after your last message. With the five-minute cache it is right after Claude finishes.
2. The tool gate opens 40,000 tokens before Claude Code's own auto-compaction. If that point is unknown, it opens at 140% of the threshold or 85% of the window, whichever comes first. The gate blocks one tool call and asks Claude to wrap up. Then Stopover writes the note and compacts. Background shells and agents delay the gate until they finish or Claude Code is within 25,000 tokens of auto-compaction.
3. Stopover runs at most two automatic rounds before you send another message. If you start typing or choose **Hide**, Stopover cancels the scheduled run.

When Claude Code compacts on its own, Stopover leaves that summary alone. Afterwards it adds the snapshot path to your next message so Claude can recover details.

## What happens on disk

| Path | Contents |
| --- | --- |
| your `handoffFile` | The session note. |
| `~/.claude/stopover/notes/` | Default notes, one per project. |
| `~/.claude/stopover/snapshots/<session>/` | A Markdown snapshot of the recent conversation, taken before each compaction. Secrets in common formats are masked, but treat these files as private. |
| `~/.claude/stopover/log.jsonl` | One line per attempt, the last 2,000 kept. |

Results you may see in the log:

| Result | Meaning |
| --- | --- |
| `saved:note` | Stopover verified the note and left the conversation open. |
| `compacted:direct` | Note verified. The relay handed the note and snapshot to the engine directly. |
| `compacted:summarizer` | Note verified. Claude Code's summarizer compacted with Stopover's instructions. The desktop app takes this path. |
| `cleared` | Handoff finished and the session was cleared. |
| `compacted` (kind `official`) | Claude Code compacted on its own. Stopover did not change it. |
| `failed:card…` | The note could not be verified. The conversation was left as it was. |
| `skipped:…` | Stopover stood down, for example because you were typing or the session was busy. |

## Troubleshooting

- **The row never shows up.** With `meter` set to `threshold`, it appears at the threshold, or when the cache is cold and the context is at least 150,000 tokens. Run `/stopover` to see the numbers.
- **`/stopover` is unknown.** Check `claude plugin list`. `stopover@stopover` and `stopover-relay@stopover` should both be enabled. Restart Claude Code after installing or updating.
- **`failed:card-others-changed`.** Something else changed a part of the note that does not belong to a session section during the note turn. Stopover kept your conversation. Run `/stopover-compact` again.
- **I want Claude Code's normal behaviour back for a session.** Run `/stopover manual`.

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
claude plugin test .
claude plugin test relay
node --test tests/
```

`docs/design.md` has the full design, including the threshold formulas and result codes.

## Credits

Parts of the cache handling are adapted from [cache-maxxing](https://github.com/5m0k3/cache-maxxing) by 5m0k3 (MIT).

## License

MIT. See [LICENSE](LICENSE).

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
