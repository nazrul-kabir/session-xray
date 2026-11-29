# Roadmap autopilot (project-scoped)

Everything lives in this repo's `.claude/`. Nothing in `~/.claude`.

```
.claude/
  commands/roadmap-run.md     master orchestrator (/roadmap-run)
  agents/roadmap-planner.md   opus    stages -> TDD chunks
  agents/roadmap-test-writer  sonnet  RED   (test(...) commit)
  agents/roadmap-implementer  sonnet  GREEN/REFACTOR/fix (feat/refactor/fix commits)
  agents/roadmap-verifier     opus    independent cross-model review, read-only
  agents/roadmap-integrator   haiku   merge --no-ff into base, test, tag
  hooks/roadmap-hooks.mjs     Stop = keep going, SubagentStop = commit gate + handoff log
  settings.json               permissions + hook wiring
  roadmap/roadmap-loop.mjs    optional terminal runner for unattended multi-day runs
  roadmap/run/                runtime state (gitignored)
```

## Flow per stage
`pending → plan (opus) → branch roadmap/NN-slug → per chunk: RED (sonnet) → GREEN (sonnet) → master re-runs tests → verify stage (opus) → fix loop ≤3 → merge+tag (haiku) → next stage`

## Setup
1. Copy `.claude/` into the project root (merge with an existing `.claude/settings.json` if you have one).
2. Add to `.gitignore`: `.claude/roadmap/run/`
3. Commit the kit on your base branch so the working tree is clean.
4. Usage-limit auto-continue: run `/config` once and turn on auto-continue at usage limit
   (`autoContinueAtUsageLimit`). This one setting is user-scope only; project settings can't set it.
5. Start a Claude Code session in the project, permission mode **Auto** (or Accept edits), master model **Sonnet** (cheap context for a long-running orchestrator) or Opus.

## Run
```
/roadmap-run ROADMAP.md     start / continue
/roadmap-run status         stage table + recent events
/roadmap-run pause          stop after the current step (or: create .claude/roadmap/run/PAUSE)
/roadmap-run resume         continue after pause/blocked
```

## Safety rails
- Stop hook only binds to the session that ran `/roadmap-run`; other sessions in the repo are unaffected.
- No-progress guard: if state + HEAD don't change across 3 forced continuations, the session is allowed to stop.
- Subagents can't finish with a dirty tree or half-done merge.
- Denied: push, reset --hard, clean, rebase, branch -D, restore, rm -rf. Nothing leaves your machine.
- 3 failed attempts on a chunk, or 3 failed verify rounds on a stage → status `blocked`, run stops with a reason.

## Swap models
Edit the `model:` line in each agent file (`opus` / `sonnet` / `haiku` / `fable` / full model id).
Keep the verifier on a different model than the implementer.
