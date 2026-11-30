# session-xray

X-ray your Claude Code session transcripts: how much context your hooks and skills put into your sessions, and what sessions cost.

- Hooks: characters and estimated tokens per hook, `SessionStart` re-fires after compactions, Stop hook errors and blocks.
- Skills: skill listings sent (including re-sends) and the size of invoked skills.
- Cost: taken from the `cost-state` records in transcripts. Sessions without one are not counted.

It is read-only and runs locally: it reads the transcripts under `~/.claude/projects` (and `$CLAUDE_CONFIG_DIR/projects` if set), writes no files and makes no network calls.

Default output shows your hook command strings, and so do `show` and `--json`. Commands can contain local paths, names or secrets. Use [`--redact`](#redaction) before sharing any output.

## Usage

Requires Node.js 20 or newer.

The package is not published to npm yet. Once it is, the command will be:

```sh
npx session-xray
```

Until then, run it from a clone of this repository:

```sh
npm install
npm run build
node dist/cli.js
```

In the examples below, `session-xray` stands for either form.

```sh
session-xray                        # summary of all sessions
session-xray --since 2026-11-01     # only transcripts modified on or after this date
session-xray --project my-app       # only projects whose directory name contains this text
session-xray --json                 # the report as JSON (schemaVersion 1)
session-xray show <session>         # one session's timeline (session id or unique prefix)
session-xray --json --redact        # the report with names hashed, for sharing
```

`--since`, `--project` and `--json` apply to the summary, not to `show`. `--redact` applies to both.

## Redaction

`--redact` works with the summary, `--json` and `show`.

- Hashed, as the first 12 hex characters of SHA-256: commands and skill names, session ids that are not a UUID, and unknown hook event, model and compaction trigger names.
- Kept: numbers, timestamps, Claude Code hook event names, model ids (names starting with `claude-`) and versions.
- Errors and warnings do not repeat what you typed or what a transcript holds. `--help` and `--version` are not affected.

The hashes are not salted: a short or common command can be recovered by hashing guesses. Skim the output before you share it.

## Notes

- Token counts are estimates: chars / 4, `±25%`.
- Subagent transcripts are included as part of their session: in the summary (hooks and skills, not cost or re-fires), and in `show`, which prints each subagent's timeline after the session's own.
- Tested with transcripts written by Claude Code 2.1.286 to 2.1.332. If a session was written by a version outside that range, the summary and `show` print a warning to stderr; stdout is not changed by it.
- Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30), so the report only covers what is still on disk.

## Sample output

Both samples come from running the CLI with a temporary `CLAUDE_CONFIG_DIR` holding copies of the 15 anonymized fixtures in `test/fixtures/sessions`; some rows of the timeline are omitted.

`session-xray`:

```text
session-xray: 15 sessions, 2026-10-04 to 2026-11-30
Hook context: 427,462 chars, est. 106,866 tokens (±25%), 90 runs
Worst re-fire: session-11, 30 SessionStart runs, 9 compactions (3 startup, 27 compact)
Stop hooks: 414 runs, 42 errors, 0 blocked
Cost: $36.95 across 10 of 15 sessions
Skill listings: 36 sent, 1,024,463 chars, est. 256,116 tokens (±25%), 3 re-sends (35,206 chars)

Top hooks by chars (est. tokens ±25%):
  chars  est. tokens  runs  sessions  events        command or key
220,627       55,157    31        12  SessionStart  5c32faa5xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
177,752       44,438    34        15  SessionStart  eadc6f2cxxxxxxxxxxxxxxxx
 27,988        6,997    24         7  SessionStart  79337748xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx...
  1,095          274     1         1  SessionStart  (additional context) SessionStart

Invoked skills by chars (est. tokens ±25%):
chars  est. tokens  runs  sessions  skill
6,984        1,746     3         1  e6f17d8bxxxxx
3,178          795     1         1  1dd50dc2

Note: Claude Code deletes transcripts older than cleanupPeriodDays (default 30).
```

`session-xray show session-08`:

```text
session-08: 15 hook runs, 4 compactions, 6 skill listings
2026-11-09 16:56:11  hook     SessionStart:startup  5,228 chars  eadc6f2cxxxxxxxxxxxxxxxx
2026-11-09 16:56:11  hook     SessionStart:startup  7,117 chars  5c32faa5xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
2026-11-09 16:56:11  hook     SessionStart:startup  1,156 chars  79337748xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx...
2026-11-09 16:56:13  skills   29,979 chars  116 skills  initial
2026-11-09 16:58:31  skills   942 chars  1 skills  re-send
2026-11-09 16:58:41  compact #1 auto 391,337 -> 15,663 tokens
2026-11-09 16:58:41  skills   29,979 chars  116 skills  re-send
2026-11-09 16:58:41  hook     SessionStart:compact  1,156 chars  79337748xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx...
2026-11-09 16:58:41  hook     SessionStart:compact  5,228 chars  eadc6f2cxxxxxxxxxxxxxxxx
2026-11-09 16:58:41  hook     SessionStart:compact  7,117 chars  5c32faa5xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
2026-11-09 16:59:00  compact #2 auto 391,523 -> 16,196 tokens
```

## License

MIT. See [LICENSE](LICENSE).
