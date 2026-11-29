#!/usr/bin/env node
// Fallback unattended runner (terminal, not the Desktop app). Use when you want the roadmap to
// survive limits the interactive auto-continue can't (weekly limits >24h away, machine reboots).
//
//   node .claude/roadmap/roadmap-loop.mjs            # from the project root
//   node .claude/roadmap/roadmap-loop.mjs ROADMAP.md
//
// Each round runs `claude -p "/roadmap-run"`, resuming the same session. The Stop hook keeps a round
// going until the roadmap is done/blocked or the run ends on an error (e.g. usage limit), in which
// case this loop sleeps and retries.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const run = path.join(root, '.claude', 'roadmap', 'run');
const statePath = path.join(run, 'state.json');
const sessionFile = path.join(run, '.loop-session');
const roadmapArg = process.argv[2] || '';

const LIMIT_SLEEP_MIN = 15;   // between retries when a usage/rate limit ended the round
const ERROR_SLEEP_MIN = 2;    // between retries after other failures
const MAX_ROUNDS = 200;

const sleep = (min) => new Promise((r) => setTimeout(r, min * 60_000));
const state = () => { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return null; } };
const say = (m) => console.log(`[roadmap-loop ${new Date().toLocaleTimeString()}] ${m}`);

fs.mkdirSync(run, { recursive: true });

for (let round = 1; round <= MAX_ROUNDS; round++) {
  const s = state();
  if (s?.status === 'done') { say('roadmap done'); process.exit(0); }
  if (s?.status === 'blocked') { say('roadmap blocked - see .claude/roadmap/run/state.json'); process.exit(2); }
  if (s?.status === 'paused') { say('roadmap paused'); process.exit(0); }

  let session = '';
  try { session = fs.readFileSync(sessionFile, 'utf8').trim(); } catch {}

  const args = [
    '-p', `/roadmap-run ${round === 1 && !session ? roadmapArg : 'resume'}`.trim(),
    '--output-format', 'json',
    '--permission-mode', 'auto',
    '--permission-prompts', 'none',
  ];
  if (session) args.push('--resume', session);

  say(`round ${round}${session ? ` (session ${session.slice(0, 8)})` : ''}`);
  const res = spawnSync('claude', args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });

  let out = null;
  try { out = JSON.parse((res.stdout || '').trim().split('\n').pop()); } catch {}
  if (out?.session_id) fs.writeFileSync(sessionFile, out.session_id);

  const after = state();
  if (after?.status === 'done' || after?.status === 'blocked' || after?.status === 'paused') continue;

  const text = `${out?.result || ''} ${res.stderr || ''}`;
  const limited = /usage limit|rate.?limit|limit reached|429|overloaded|resets? at/i.test(text);
  say(`round ended (${out?.is_error ? 'error' : 'ok'})${limited ? ' - limit hit' : ''}: ${text.trim().slice(0, 160)}`);
  await sleep(limited ? LIMIT_SLEEP_MIN : ERROR_SLEEP_MIN);
}
say('max rounds reached');
process.exit(3);
