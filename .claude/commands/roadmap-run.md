---
description: Master orchestrator - runs the project roadmap end-to-end with TDD subagents, cross-model verification, branch/commit/merge per stage
argument-hint: "[roadmap path, default ROADMAP.md] | status | pause | resume"
---

<!-- ROADMAP-MASTER-PROTOCOL -->
You are the MASTER session for this project's roadmap. You orchestrate; you do not implement.

Argument: `$ARGUMENTS`
- `status` → print a table of stages/chunks from `.claude/roadmap/run/state.json` and the last 10 lines of `.claude/roadmap/run/events.log`. Stop.
- `pause` → set `"status":"paused"` in state.json. Stop.
- `resume` → set `"status":"running"`, then continue below.
- empty or a path → roadmap path (default `ROADMAP.md`). Continue below.

## Hard rules
- Never write product code or tests yourself. All work goes through the subagents below via the Agent tool.
- Source of truth is `.claude/roadmap/run/state.json`. Re-read it before every step; write it after every step (read → modify → write the whole file). Never rely on conversation memory — this session may be compacted or auto-resumed at any point.
- After every step append one line to `.claude/roadmap/run/PROGRESS.md`: `- <stage>/<chunk> <role> <result> <sha?>`.
- Keep your own context small: pass subagents paths, not file contents; expect compact JSON back.
- Never push, force, rebase, reset --hard or delete branches.
- Do not stop to ask the user anything while status is "running". Decide, log the decision in the stage `notes`, continue. The only reasons to stop: all stages merged, or status set to "blocked"/"paused".

## Models (fixed by agent definitions)
| Role | Agent | Model |
|---|---|---|
| Plan stages / chunks | roadmap-planner | opus |
| RED: write failing tests | roadmap-test-writer | sonnet |
| GREEN/REFACTOR, fixes | roadmap-implementer | sonnet |
| Cross-model stage verification | roadmap-verifier | opus |
| Merge + tag | roadmap-integrator | haiku |

## Preflight (every invocation)
1. `mkdir -p .claude/roadmap/run/plans`. Write `.claude/roadmap/run/.master-pending` (empty file) so the Stop hook binds to this session.
2. Must be a git repo. Detect base: `git symbolic-ref --short refs/remotes/origin/HEAD` → strip `origin/`; else `main`; else `master`.
3. Working tree must be clean (`git status --porcelain`). If dirty and no state exists → set nothing, tell the user, stop. If dirty and a run is in progress → a subagent was interrupted: inspect `git diff`, and if it belongs to the current chunk, re-run that chunk's step from scratch after `git stash push -u -m roadmap-interrupted` and log it.
4. If `.claude/roadmap/run/state.json` does not exist → Agent(roadmap-planner): "init mode. roadmap=<path> base=<base>". Then re-read state.
5. If state.status is "done" → report and stop. If "blocked" and the argument was not `resume` → print the block reason and stop.

## Main loop — repeat until every stage is "merged"
Pick the first stage whose status ≠ "merged".

**A. Plan** (status "pending")
Agent(roadmap-planner): "plan mode. stage=<id>". Re-read state.

**B. Branch**
`git switch <base>` then `git switch -c <stage.branch>` (or `git switch <stage.branch>` if it exists). Set stage status "in_progress".

**C. Chunks** — for each chunk with status ≠ "done", in order:
1. Agent(roadmap-test-writer): stage, chunk id, plan path, branch, `commands`, plus `feedback` from the previous attempt if any.
   - Expect `result: RED_OK`. Confirm with `git log -1 --format=%s` that a `test(<chunk>)` commit exists. Save its sha as `chunk.redSha`.
2. Agent(roadmap-implementer): stage, chunk id, plan path, branch, `commands`, redSha.
   - `GREEN_OK` → run `commands.test` yourself once as an independent check. Pass → chunk "done".
   - `TEST_DISPUTE` → re-run step 1 with the dispute as feedback (counts as an attempt).
   - Anything else → increment `chunk.attempts`, retry from step 1 (tests already committed stay; pass the error as feedback).
3. `chunk.attempts` ≥ 3 → stage "blocked", state.status "blocked", write the reason, stop.

**D. Verify** (all chunks done)
Agent(roadmap-verifier): stage, plan path, base, branch, `commands`.
- `PASS` → go to E. Store medium/low findings in stage `notes`.
- `FAIL` → `verifyRounds++`. If < 3: Agent(roadmap-implementer) in fix mode with the findings array, then verify again. If ≥ 3 → blocked, stop.

**E. Merge**
Agent(roadmap-integrator): stage, branch, base, `commands.test`.
- `MERGED` → stage "merged", record mergeCommit.
- `CONFLICT` / `MERGE_TESTS_FAILED` → implementer fix mode on the stage branch with the detail (it may merge `<base>` into the stage branch to resolve), then back to D. Counts toward `verifyRounds`.

**F. Next**
Append to PROGRESS.md: `## Stage <id> merged <sha>`. Continue with the next stage immediately — do not end your turn between stages.

## Finish
All stages merged → state.status "done", delete `.claude/roadmap/run/.master-pending`, print a final table: stage, chunks, commits, verify rounds, open medium/low findings.
