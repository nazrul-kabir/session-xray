#!/usr/bin/env node
// Project-scoped hooks for /roadmap-run. One file, dispatched on hook_event_name.
//   Stop          -> keeps the master session going until the roadmap is done (with a no-progress guard)
//   SubagentStop  -> refuses to let RED/GREEN/integrator agents finish with uncommitted work; logs every handoff
//   Notification / StopFailure -> logs limit pauses, auto-resumes and API failures for the master to see
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const MAX_NO_PROGRESS_BLOCKS = 3; // Stop is allowed after this many forced continuations with zero progress

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }

const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const run = path.join(root, '.claude', 'roadmap', 'run');
const statePath = path.join(run, 'state.json');
const masterFile = path.join(run, '.master-session');
const pendingFile = path.join(run, '.master-pending');
const guardFile = path.join(run, '.guard.json');
const logFile = path.join(run, 'events.log');

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const sh = (cmd) => { try { return execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const log = (msg) => {
  if (!exists(run)) return;
  try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg.replace(/\s+/g, ' ').slice(0, 300)}\n`); } catch {}
};
const block = (reason) => { process.stdout.write(JSON.stringify({ decision: 'block', reason })); process.exit(0); };

const event = input.hook_event_name;

if (event === 'Stop') {
  const state = readJson(statePath);
  if (!state) process.exit(0);

  // Bind to the session that ran /roadmap-run; never hijack other sessions in this project.
  let master = (read(masterFile) || '').trim();
  if (exists(pendingFile) && input.session_id && master !== input.session_id) {
    fs.writeFileSync(masterFile, input.session_id);
    try { fs.unlinkSync(pendingFile); } catch {}
    master = input.session_id;
    log(`master bound session=${master}`);
  }
  if (!master || master !== input.session_id) process.exit(0);

  if (state.status !== 'running' || exists(path.join(run, 'PAUSE'))) process.exit(0);
  const remaining = (state.stages || []).filter((s) => s.status !== 'merged' && s.status !== 'skipped');
  if (remaining.length === 0) process.exit(0);

  // No-progress guard: fingerprint = state.json + HEAD + branch. Unchanged N times in a row -> let it stop.
  const fp = crypto.createHash('sha1')
    .update(read(statePath) || '')
    .update(sh('git rev-parse HEAD'))
    .update(sh('git rev-parse --abbrev-ref HEAD'))
    .digest('hex');
  const guard = readJson(guardFile) || { fp: '', count: 0 };
  guard.count = guard.fp === fp ? guard.count + 1 : 1;
  guard.fp = fp;
  fs.writeFileSync(guardFile, JSON.stringify(guard));
  if (guard.count > MAX_NO_PROGRESS_BLOCKS) {
    log(`guard: no progress after ${MAX_NO_PROGRESS_BLOCKS} forced continuations, allowing stop`);
    process.exit(0);
  }

  const next = remaining[0];
  const chunk = (next.chunks || []).find((c) => c.status !== 'done');
  log(`continue -> stage ${next.id} (${next.status})${chunk ? ` chunk ${chunk.id}` : ''}`);
  block(
    `Roadmap not finished. Re-read .claude/roadmap/run/state.json and continue the /roadmap-run protocol ` +
    `from stage ${next.id} "${next.title}" (status: ${next.status}${chunk ? `, next chunk ${chunk.id}` : ''}). ` +
    `Do not ask the user; only stop when all stages are merged or you set status to "blocked".` +
    (guard.count > 1 ? ` WARNING: no progress detected on the last ${guard.count - 1} continuation(s). If you are stuck, set status "blocked" with a reason.` : '')
  );
}

if (event === 'SubagentStop') {
  const type = input.agent_type || '';
  if (!type.startsWith('roadmap-')) process.exit(0);
  const msg = (input.last_assistant_message || '').trim();
  log(`handoff ${type}: ${msg.slice(0, 220)}`);

  const mustCommit = ['roadmap-test-writer', 'roadmap-implementer', 'roadmap-integrator'];
  if (mustCommit.includes(type) && !input.stop_hook_active) {
    const dirty = sh('git status --porcelain');
    const mergeInProgress = exists(path.join(root, '.git', 'MERGE_HEAD'));
    if (dirty || mergeInProgress) {
      log(`gate: ${type} tried to finish with uncommitted changes`);
      block(
        `You have ${mergeInProgress ? 'an unfinished merge' : 'uncommitted changes'}:\n${dirty.slice(0, 800)}\n` +
        `Finish your protocol: commit (or abort the merge) so the working tree is clean, then return your JSON.`
      );
    }
  }
  process.exit(0);
}

if (event === 'Notification') {
  const t = input.notification_type || input.matcher || '';
  log(`notification ${t}: ${(input.message || '').slice(0, 200)}`);
  process.exit(0);
}

if (event === 'StopFailure') {
  log(`stop-failure ${input.error || input.reason || ''}: ${(input.message || input.last_assistant_message || '').slice(0, 200)}`);
  process.exit(0);
}

process.exit(0);
