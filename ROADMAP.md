# session-xray — Dev Roadmap

Nov 29, 2026 · @N Kabir

## Goal

One command tells a Claude Code user which hooks and skills keep quietly filling their context, and what their sessions cost. The headline is hooks that re-inject the same text after every compaction.

**In scope for v1.0**

- Read-only and local: it never writes settings or transcripts, and it makes no network calls
- `npx session-xray`, Node 20+, `--json`, `--redact`, the same shape as hook-xray
- Claude Code transcripts only

**Out of scope for v1.0**

- Live monitoring, dashboards, uploading data
- Tool-call histograms and token totals by day, which `/insights` and ccusage already cover
- Computing prices: session cost is read from Claude Code's own `cost-state` records
- Codex and Gemini adapters (a post-1.0 candidate)

## Verified format facts

The parser is built on 9 record shapes checked in 15 of your real sessions (Claude Code 2.1.286 to 2.1.332, Windows, checked 29 Nov 2026). The format is undocumented, so the parser has to count unknown types instead of failing on them. Those sessions contained 25 line types.

| Record | Fields that matter | Used for |
| --- | --- | --- |
| `attachment` · `hook_success` | `command`, `hookEvent`, `content` (= stdout), `stderr`, `exitCode`, `durationMs` | Hook cost; identify each hook by `command` |
| `attachment` · `hook_additional_context` | `content[]`, `hookName`, `hookEvent` | Hook cost (only 1 sample so far) |
| `system` · `stop_hook_summary` | `hookCount`, `hookInfos[].command`, `hookErrors`, `preventedContinuation` | Stop hooks: runs, errors, blocks |
| `system` · `compact_boundary` | `compactMetadata.trigger` (auto/manual), `preTokens`, `postTokens`, `cumulativeDroppedTokens` | Compaction timeline; explaining SessionStart re-fires |
| `user` with `isCompactSummary` | Text starts with "This session is being continued" | Compaction or resume marker |
| `attachment` · `skill_listing` | `content`, `skillCount`, `isInitial`, `names`, `digests` | Listing size (up to \~30k chars); re-sends where `isInitial` is false |
| `attachment` · `invoked_skills` | `skills[]` with `name`, `path`, `content` | Skill invocations |
| `assistant` | `message.id`, `message.usage`, `requestId` | Token header; dedupe on `message.id` (957 lines were 483 responses, up to 12 lines each) |
| `cost-state` | `totalCostUSD`, `modelUsage.<model>.costUSD` | Session $ header (in 12 of 15 files) |

**Findings that shape the build**

- One session injected SessionStart output 30 times across 9 compactions, and identical hook text repeated up to 10 times within a single file. That is the v0.1 headline.
- `turn_duration` appeared in only 2 of 15 files, so turns are counted from user prompts.
- `/compact` ran 3 times and produced 3 manual boundaries, plus 14 auto boundaries. No boundary was missing.
- Not seen yet: hook output over the 10k cap (the largest was 7,117 chars) and subagent transcripts (0 sidechain lines).

## Milestones

&#91;embedded content: session-xray milestones · 4 phases, 4 gates\]

Each gate below the bands must pass before the next phase starts. v0.1 is already publishable on its own if time runs short.

## Week-by-week plan

This is about 21 commits over roughly 6 part-time weeks. The week counts are estimates. Each step is one commit, feature work goes on a branch with a PR, and you decide when to push.

**Week 1: v0.0 Parser**

1. `chore: scaffold`: copy the hook-xray CLI scaffold (Node 20+, TypeScript, `node:test`)
2. `feat(parse): streaming JSONL reader`: read line by line; bad lines are counted, never fatal
3. `feat(parse): record decoders`: the 9 shapes in the format table; unknown types are counted with their `version`
4. `feat(parse): dedupe by message.id`
5. `test: anonymized fixtures`: keep the shapes of your 15 sessions; replace all text with same-length filler
6. `feat(discover): find transcripts`: `~/.claude/projects` and `CLAUDE_CONFIG_DIR`; skip `*.orphaned-*` and `*.superseded-*` (per the research report, not yet seen in your files)

**Weeks 2–3: v0.1 Context tax**

7. `feat(hooks): aggregate by command`: combine `hook_success` and `hook_additional_context` into runs, chars, and est. tokens (chars/4, labelled ±25%)
8. `feat(hooks): stop hooks`: runs, errors, and blocked continuations from `stop_hook_summary`
9. `feat(hooks): re-fire detection`: SessionStart runs per session, each tied to the preceding `compact_boundary` or marked start/resume
10. `feat(cost): session $ from cost-state`: last line per file (cumulative)
11. `feat(report): default summary`: headline plus top 10 hooks; `--since`, `--project`
12. `feat(cli): --json`: stable output with `schemaVersion: 1`

**Week 4: v0.2 Drill-down**

13. `feat(show): session timeline`: hook runs, compactions (pre to post tokens), and skill listings in order
14. `feat(skills): listing size and re-sends`: invoked skills by name
15. `docs: README with real sample output`

**Weeks 5–6: v1.0 Launch**

16. `feat(redact)`: drop prompts, paths, and hook text; hash commands
17. `feat(version): tested range 2.1.286–2.1.332`: warn outside it
18. `feat(hooks): output-cap fallback`: over 10k chars, read the referenced file's size only, realpath inside the session directory
19. `feat(subagents)`: include `<session>/subagents/` when present
20. `ci: Windows, macOS, Linux matrix`
21. Release: `npm publish` plus a blog post on blog.nazrulkabir.com using your own numbers

## Risks

The biggest risk is format churn: the transcript format is undocumented and already holds 25 line types.

| Risk | Likelihood | Mitigation |
| --- | --- | --- |
| Transcript format changes between Claude Code versions | High | Tolerant decoder, unknown-type counter, per-version fixtures, version histogram in output |
| Hook re-fires attributed to the wrong cause (records have no `source` field) | Medium | Infer from the adjacent `compact_boundary`; print "unknown" rather than guess |
| Anthropic ships hook cost natively (OTel already has `additional_context_chars`) | Medium | Stay retroactive and zero-setup; later, join with hook-xray's view of where each hook is configured |
| Token estimate is off (chars/4) | Medium | Rank by chars; label tokens as estimates |
| Shared output leaks prompts or secrets | Low with `--redact` | Add a leak test that fails if any fixture text appears in redacted output |
| History is capped by the 30-day retention | Certain | Print the covered window; mention `cleanupPeriodDays` |

## Open questions

The first two are settled. The rest need one more transcript sample each.

- [x] Name: keep `session-xray`. "context-xray" now refers to the separate instruction-file idea
- [x] `cost-state`: cumulative, so take the last line per session and never sum. Checked 29 Nov 2026 on 104 of 118 transcripts: 100 consecutive line pairs, no decreases; `totalCostUSD` matched the per-model sum within $0.01. One machine only, so keep a fixture test
- [ ] Of the 30 SessionStart runs in one session, how many came from resumes rather than compactions?
- [ ] Output-cap fallback: what is the path field when hook output exceeds 10k chars? (no sample yet)
- [ ] Subagent transcripts: copy one `subagents/` folder to confirm their shape
- [ ] `hook_additional_context`: does it count toward delivered context the same way as `hook_success`? (1 sample)

## Autopilot run notes (29 Nov 2026)

These override anything above that conflicts with them.

- Step 1 scaffold source: `D:\Work\Personal Projects\hook-xray` (read-only; never modify it). It uses vitest; this project uses `node:test` as written above.
- No PRs and no pushes. Stage branches merge locally into `main`.
- Step 21 (`npm publish`, blog post) is done by the owner. The run ends after step 20.
- Step 5 may read real transcripts under `~/.claude/projects` (read-only). Commit only anonymized fixtures: no real prompts, paths, hook text, command strings or names.
- The milestone chart and its four gates did not export into this file. Follow the week-by-week plan only.
