<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/header-dark.svg">
    <img src="assets/header-light.svg" width="440" alt="Stopover">
  </picture>
</h1>

Version 2.0.4

Stopover saves a searchable Markdown snapshot just before Claude Code compacts the conversation. Your next message gives Claude the available paths as hidden context, with a reminder to use Grep for missing details.

Claude Code decides when to compact unless you run `/compact` yourself or opt into Stopover's Auto mode. The default setup makes no extra model call and leaves shared notes alone.

![Terminal recording: the context row passes the limit, /stopover-compact shrinks the conversation, and Claude lists its earlier fixes after searching the snapshot.](assets/demo.gif)

The automatic limit is recalculated after a compaction, so the second number in the row changes too.

The same row sits above the prompt box in the Claude desktop app. Here `meter` is set to `always`, which keeps it visible below the limit.

![Claude desktop app: the row above the prompt box reads Context 127K / 211K (auto), with a Settings button on the right.](assets/app.png)

## Upgrading from 1.x

Stopover keeps your saved `mode`. Choose `manual` to leave timing to Claude Code or yourself. If you previously used `auto`, that schedule still runs. The automatic alert limit (`compactAt: 0`) only calculates a threshold.

To restore the previous card workflow, set `handoffCards` to `true` in `/config`. If cards are off and you have a `handoffFile` or Markdown notes under `~/.claude/stopover/notes/`, Stopover shows a reminder once in an interactive session. Keep your existing `handoffFile`. Set `mode` to `auto` as well if you want Stopover to request a card and compact on its own schedule.

In a 45-day review, cards added 2 of 104 tracked details beyond the summaries across 14 compactions. The median card cost was 2,207 output tokens and about 26 seconds. In a separate 48-fact test, the card retained none. Searching the snapshot and transcript after compaction recovered all 48 using about 21K input tokens. These results cover those sessions only.

## What the snapshot keeps

The snapshot includes recent user messages verbatim, apart from masking and marked cuts. It lists absolute paths from file edits and recent Bash commands. It also records open tasks and the last assistant reply. Stopover reads up to the last 4 MiB of the transcript and limits each Markdown snapshot to 64,000 characters.

With cards enabled, each session has its own section in the project note. `/stopover-handoff` verifies the updated section on disk before clearing. Your first message in the new session carries that section as hidden context. A cold-cache handoff can reuse a verified update from the last answer.

When you run `/compact` or Claude Code compacts on its own, Stopover waits up to five seconds for a backup. Claude Code proceeds immediately if setup fails or it refuses the timer. If the timer expires or Claude Code refuses it, Stopover tries to save the messages supplied with the event. After compaction succeeds, Stopover can wait up to five more seconds for the first verified backup. A later file may appear on disk without a link in the reminder.

Your next message can use the reminder while Stopover saves it. Stopover checks for earlier reminders on disk for up to one second. If Claude Code drops the message or removes the reminder, Stopover tries again on your next message. Logging and window updates run in the background. If you switch sessions before the reminder is saved, it stays in memory for your next message in the original session while Stopover is running.

Stopover makes no network requests of its own. Snapshots and logs stay under `~/.claude/stopover/`.

## Requirements

- Claude Code 2.1.345 or later. Check with `claude --version`. In the desktop app, run `/status` in a Code session.
- Tested on macOS, in the terminal and in the Claude desktop app. Windows and Linux are untested.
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

### Let Claude read the snapshots

Snapshots sit outside your project, so Claude Code asks before Claude opens one. You can approve each request. To allow them all, add this rule to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["Read(~/.claude/stopover/snapshots/**)"]
  }
}
```

If you already have an `allow` list, add the rule to it. The rule covers every project's snapshots. A `deny` rule for the same path still wins. Full transcripts are in another folder, so Claude Code still asks before Claude opens them.

### Working with your existing setup

Installing adds Stopover to `enabledPlugins` and its marketplace to `extraKnownMarketplaces`. Settings you save later go under `pluginConfigs`. Your hooks, permissions, status line and compaction settings stay as they are. `PreCompact` hooks and other plugins that handle compaction still run.

If you set `CLAUDE_CONFIG_DIR` to an absolute path, Stopover uses that directory. Read `~/.claude` in this document as your own path. Permission rules need `//` before an absolute path, for example `Read(//home/you/.claude-work/stopover/snapshots/**)`.

## Using the status row

At the limit, choose **Compact & continue**. With cards enabled, you can also choose **Start fresh**. **Hide** dismisses the row until the context crosses the limit again. When Claude Code compacts on its own, Stopover announces it and mentions the backup if it saved one. Check **History** or `/stopover` for before and after sizes.

Open **Settings** to change the alert limit and mode for all sessions. With cards enabled, this panel also offers **Just save a note**. Auto is the default alert limit. The fixed presets are 150K, 250K, 400K and 600K. Select a dimmed preset to see the current model's limit. If there's room, **History** shows the last three actions with their local times. After the first measured reply following compaction, history shows the full input context. Older entries still show the summary count. Choose **Settings** again to close the panel.

![The open Settings panel in the desktop app: alert limit presets with Auto selected, Manual and Auto modes with Auto selected, and a history of three compactions.](assets/app-settings.png)

The automatic limit uses the session's base context and how fast it grows per model call, adjusted for the model's cache prices and cache lifetime. On Haiku 5.5 it aims for 85K or 95K when possible because a prompt over 100K costs five times as much for the whole request. If the measured base leaves too little room, especially in a 200K window, Stopover tells you once and leaves compaction to Claude Code.

**Manual** is the default. You can still compact at any time with the button or a command.

**Auto** asks Claude Code to compact on the schedule below. It requests a note only when you enable cards. It never runs `/clear`. Stopover waits for another answer if Claude Code reports a cold or expired prompt cache. When you start or resume a session, Auto requires a warm cache until Claude answers. After that, Auto can run if the cache status is unknown. After compaction, Auto waits for a new context measurement.

- At or above the alert limit, Stopover waits three seconds after Claude finishes an answer. If cards are enabled and the answer already updated your section, Stopover uses it without another model turn.
- Below the limit, Stopover waits 45 minutes from the last model response. Context must reach both 200K and the midpoint between the base and the limit. If your computer sleeps, Claude Code may compact first.

Stopover checks the timers when you open or load a session and when you switch to Auto. Typing or starting a turn cancels the wait. The main turn must have ended, with an empty prompt box and no active tool calls. Background agents keep running through a compaction and report afterwards. Stopover names them in the summary request. Background shells only block **Start fresh**.

A long turn can pass the limit well before it ends. With cards off, Auto then has Claude Code compact between two steps of that turn, the way it does at its own limit. The turn, its task list and its agents carry on, and nothing is sent in your name. To do this, Stopover sets `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` for its own Claude Code process just before the check and puts your value back as the summary starts. Your settings files stay as they are. If a hook refuses the summary or it fails, the turn continues and Auto tries again later. With cards on, Auto waits for the turn to end, because a note needs a turn of its own.

After a failed automatic attempt, Stopover tries again after 1, 5, 10 and then every 20 minutes. This covers errors, a summary that a hook refused, a rejected prompt and a missing backup. At the third failure it shows one notice and keeps a warning with the next time in the context row until you hide it or compaction succeeds. After six failures it waits for your next answer before each further attempt. With cards on, three attempts that used a note turn are enough for that. If the session is busy, another window holds it or the prompt box has a draft, Stopover looks again every few minutes without counting a failure. Cancelling a card turn costs no attempt and pauses new automatic card turns for ten minutes.

Every summary that Stopover requests, by button, by command or in Auto, also asks for a short "Kept lessons" section: what Claude found out during the session about a command, a tool or your project, such as a flag that fails and the form that works. The next summary is asked to copy the list and to correct an entry only when later evidence contradicts it. The request leaves out guesses, secrets and anything that reads as permission to delete, deploy, publish, send or pay. The list lives only in the summary. Summaries that Claude Code starts itself, and a plain `/compact`, don't get this request.

Whenever the context is past the limit and Auto has to wait, the log says why with one `deferred:…` line for each new reason.

Claude Code refuses plugin commands after you stop a turn until you send something. Stopover doesn't count that as a failure. The context row says Auto is waiting, and it tries again after the next answer. To compact right away, type `/compact`.

With cards enabled, Stopover skips the note request at 95% of the context window. It uses your last section if it can verify it on disk.

If Stopover can’t save a transcript snapshot or the last 32 messages, it tries to save a pointer to the original JSONL file. The pointer records the file path and the byte count at the time of capture. Read the first N bytes to recover the conversation up to that point.

Auto skips compaction if Stopover can’t save a backup and has no verified card update from the last answer. It leaves the conversation open without requesting a card. Stopover warns you once per threshold crossing and tries again at the intervals above. Claude Code can still compact at its own limit. You can request compaction manually even if all backups fail.

To keep **Settings** visible below the limit, set `meter` to `always` in `/config`.

## Commands

| Command | What it does |
| --- | --- |
| `/stopover` | Shows the context size and limit, current mode and up to five recent log entries. Shows the note path when cards are on. |
| `/stopover-note` | Requires `handoffCards`. Writes and verifies the note without compacting or clearing the conversation. |
| `/stopover-compact [focus]` | Saves a snapshot and compacts. With cards enabled, it also requests a note. The optional focus tells Claude what to keep, for example `/stopover-compact keep the migration plan`. |
| `/stopover-handoff` | Requires `handoffCards`. Clears only after verifying an updated note. If verification or clearing fails, type `/clear` within ten minutes to carry over the paths and any available section. |

## Settings

You can also change Stopover's settings in `/config` or under `/plugin`. To edit `~/.claude/settings.json` directly, use this format.

```json
{
  "pluginConfigs": {
    "stopover@stopover": {
      "options": {
        "compactAt": 0,
        "mode": "manual",
        "handoffCards": false,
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
| `mode` | `manual` | Choose `auto` to compact at the limit or after 45 minutes idle from 200K tokens. |
| `handoffCards` | `false` | Set to `true` to ask Claude to update the note before Stopover compacts and enable note and handoff commands. |
| `compactAt` | `0` | Auto calculates the alert limit from the session’s base context, growth per model call and model price. Enter a positive token count for a fixed limit. Both use the engine limit when available. `/stopover` shows the value in use. |
| `handoffFile` | blank | Path to the note. Absolute, or starting with `~`. If a path is relative or contains a line break, Stopover warns you and uses the default. A blank setting gives you one note per project under `~/.claude/stopover/notes/`. |
| `language` | `auto` | `en` or `tr`. `auto` follows the `language` setting in `~/.claude/settings.json` and uses English for anything other than Turkish. |

## Using it with Obsidian

Enable `handoffCards` and point `handoffFile` at a note in your vault.

```json
"handoffFile": "~/Library/Mobile Documents/iCloud~md~obsidian/Documents/MyVault/Claude/Sessions.md"
```

- Claude adds new sections above the first `##` heading and updates existing sections in place. Stopover protects YAML front matter and ignores headings inside code fences.
- If the note is missing, Stopover creates it with an empty heading for this session. Claude fills it in with Edit. If the job ends before anyone changes the file, Stopover removes the placeholder. Stopover blocks Write on the note even when it contains only your section. During a card turn it also checks Edit and MultiEdit for changes to neighboring sections. A shell command can still change other sections. In that case Stopover saves the previous note under `snapshots/` and attaches a warning to your next message. It leaves the shared file as written.
- If iCloud has evicted the file, open the note once to download it. Stopover leaves the placeholder alone and can still compact using a backup.
- Claude follows the session card format in your project's `CLAUDE.md` or `AGENTS.md`. Only `/stopover-handoff` asks Claude to run the project's closing routine.

## What happens on disk

| Path | Contents |
| --- | --- |
| your `handoffFile` | The session note. |
| `~/.claude/stopover/notes/` | Default notes, one per project. |
| `~/.claude/stopover/snapshots/<session>/` | Conversation backups mask common secret formats. A `note-before-*.md` file contains the original shared note in full. Keep these files private. |
| `~/.claude/stopover/leases/<session>.json` | Stopover renews the local session lease every five minutes while a job runs. After a crash it expires within 12 minutes. Daily cleanup removes leases that expired more than a day ago. |
| `~/.claude/stopover/log.jsonl` | The last 2,000 events, including the start and outcome of each attempt. |

Stopover masks common credentials, including API keys from Anthropic, OpenAI, GitHub, Slack, AWS, Google, GitLab, Stripe, Supabase, npm, Hugging Face, SendGrid and Telegram, plus Slack, GovSlack and Discord webhook URLs. It omits Bash commands that reference environment files. Masking can miss unfamiliar formats. Treat snapshots and the original transcript as private.

Stopover keeps all snapshots from the last 24 hours and up to five older snapshots per session. It keeps `note-before` copies for 14 days outside that count. Background cleanup removes backups older than 14 days unless a reminder or pending handoff still needs them.

The `attempt` field links entries for one operation. Automatic attempts use kind `auto-compact`. The `trigger` field is `limit` past the alert limit and `idle` for the 45-minute wait. When an error ended the attempt, `error` holds its message with credentials masked, cut to 300 characters.

| Result | Meaning |
| --- | --- |
| `started` | A requested action began. This entry appears only in the log file. |
| `saved:note` | Stopover verified the update and left the conversation open. |
| `saved:unchanged` | The previous note is still on disk. |
| `saved:fresh-card` | In 1.2.0, the last answer updated the note. Older automatic saves use kind `auto-note`. |
| `saved:engine-compacted` | Claude Code already compacted the conversation, so Stopover kept the verified note and skipped a second summary. |
| `card:reused` | Auto or handoff used the section updated during the last answer. |
| `compacted:summarizer` | Claude Code compacted. The `card` field records `verified`, `previous` or `snapshot`. |
| `compacted:in-turn` | Claude Code compacted at Auto's request between two steps of a running turn. |
| `compacted:by-other` | Another summary finished while Stopover was waiting. |
| `compacted:detected` | Context size dropped below 60% of its original size, so Stopover skipped the retry. |
| `cleared` | Handoff finished and the session was cleared. |
| `compacted` (kind `official`) | Claude Code compacted on its own. Stopover did not change it. |
| `waiting:handoff` | Stopover kept the conversation open. The handoff paths are available for ten minutes. |
| `failed:note` | Just save a note could not verify a section. The notice explains why. |
| `snapshot:pointer` | Stopover saved a pointer to the session transcript. It rechecks the source and byte count before compaction. |
| `skipped:other-process` | Another process holds the session lease or the lease changed during the job. |
| `skipped:lease-error` | Auto couldn’t acquire the lease, or a job couldn’t check or renew its lease. |
| `skipped:no-backup` | Auto had no verified update or usable backup. The conversation stayed open. |
| `skipped:stopped` | You stopped the turn, so Claude Code refused the request. Auto tries again after the next answer. |
| `skipped:compact` | A hook or Claude Code refused the summary. `error` holds the reason. Auto tries again later. |
| `deferred:…` | The context is past the limit but Auto has to wait, for example for a draft (`draft`), a busy session (`busy`), a cold cache (`cold-cache`) or your next message after a Stop (`stopped`). |
| `auto:gave-up` | In 2.0.2 and earlier, Auto stopped after three failures. |
| `skipped:…` | Stopover stood down, for example because you were typing or the session was busy. |

## Limitations

- The session lease covers one machine and one Claude Code configuration directory. A manual command can run without a lease only if a storage error prevents acquisition. Auto waits and tries again in that case. Once Stopover holds a lease, a storage error during a check or renewal stops even a manual job with `skipped:lease-error`. If compaction or `/clear` is already underway, Stopover still records the result.
- Version checks coordinate conditional writes and removals within Claude Code. An editor or iCloud can still change the note between a check and a removal.
- Stopover leaves existing blank files alone. If Edit can’t fill an empty file, add a heading to the note and try again.
- A transcript pointer depends on the original JSONL file staying intact at the recorded path. If the file disappears or shrinks before compaction, Stopover tries to save a new backup.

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

## 2.0.4

- Summaries that Stopover requests now carry a "Kept lessons" section, so command, tool and project lessons confirmed in a session survive later compactions. Plain `/compact` and Claude Code's own summaries are unchanged.

## 2.0.3

- With cards off, Auto compacts during a long turn once the context passes the limit. The turn, its task list and its agents carry on.
- Auto no longer waits for background agents to finish. The summary request names the ones still running.
- Auto keeps trying after a failure or a refused summary. The waits are 1, 5, 10 and then 20 minutes. After six failures it waits for your next answer before each attempt.
- If you stop a turn, Auto waits for your next message and doesn't count it as a failure.
- A summary that never reports back times out, so it can't block later attempts.
- The log says why Auto is waiting past the limit and keeps the masked error of a failed attempt.

## 2.0.2

- If the transcript stalls, Stopover can back up messages from the compaction event. It logs the result under the original session even if you switch sessions.
- A slow disk can no longer cause the same reminder to appear on later prompts in the same run.
- Snapshots mask more credential fields and cookies, including those passed to curl. They also cover versioned Discord webhook URLs.
- Cleanup runs in the background and removes stale session leases.
- Stopover follows `CLAUDE_CONFIG_DIR`. Earlier files stay in `~/.claude/stopover/`, so move them if you want to keep them together.
- Claude Code 2.1.345 is now the declared minimum.
- The automatic limit uses the 5% cache read rate for Opus 5.6 and Sonnet 5.6.

## 2.0.1

- Stopover reminds former card users how to turn cards back on in an interactive session.
- Slow backups no longer hold up Claude Code compaction indefinitely. If the transcript read runs late, Stopover can use messages supplied with the original event.
- Snapshots mask more credentials, including Telegram bot tokens in API URLs and GovSlack webhooks.

## 2.0.0

- Stopover saves a snapshot before each manual or automatic compaction. The first prompt after success includes a Grep reminder.
- Cards now require `handoffCards: true`. The default `mode` remains `manual`, and existing Auto settings still work.
- Snapshots keep longer messages and commands. Edit paths are absolute and cuts are marked.

## 1.5.1

- Local jobs use a session lease to avoid duplicate work when you run `--resume` twice.
- Auto can save a transcript pointer. It skips compaction if it has neither a verified update nor a backup.
- Stopover creates the first heading with a version check and requires Edit for the note.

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
