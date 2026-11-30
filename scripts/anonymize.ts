// Turns real transcripts into public test fixtures: `npx tsx scripts/anonymize.ts [sourceDir]`.
// Allowlist only: a field reaches the output only if it is named here. The source is only ever read.
// Everything stays in memory until it has been anonymized, and the HMAC key is never printed or saved.
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readJsonl } from "../src/parse/jsonl.js";
import { decode, type Rec } from "../src/parse/records.js";

type Obj = Record<string, unknown>;

const PREFIX = "This session is being continued";
const WORD = /^[a-z][a-z_-]*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const MODEL = /^(claude-[a-z0-9.-]+|<synthetic>)$/;
const KEY = /^[A-Za-z_]+$/;
const USAGE_KEY = /^([A-Za-z_]+|ephemeral_(5m|1h)_input_tokens)$/;
// A fixed list, because "any word" would let a made-up event name through.
const HOOK_EVENTS = new Set(
  (
    "PreToolUse PostToolUse PostToolUseFailure PostToolBatch PermissionRequest PermissionDenied Notification " +
    "UserPromptSubmit UserPromptExpansion Stop StopFailure SubagentStart SubagentStop PreCompact PostCompact " +
    "SessionStart SessionEnd Setup TeammateIdle TaskCreated TaskCompleted Elicitation ElicitationResult " +
    "ConfigChange WorktreeCreate WorktreeRemove InstructionsLoaded CwdChanged FileChanged MessageDisplay"
  ).split(" "),
);

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const compact = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const match = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const list = (v: unknown, f: (item: unknown) => unknown) =>
  Array.isArray(v) ? v.map(f).filter((item) => item !== undefined) : undefined;
const entries = (v: unknown, keep: (key: string, value: unknown) => boolean) =>
  Object.entries(obj(v)).filter(([key, value]) => keep(key, value));
const numbers = (v: unknown) => Object.fromEntries(entries(v, (k, n) => KEY.test(k) && typeof n === "number"));

function usageNumbers(v: Obj): Obj {
  return Object.fromEntries(
    entries(v, (k, x) => USAGE_KEY.test(k) && (typeof x === "number" || isObj(x))).map(([k, x]) => [
      k,
      isObj(x) ? usageNumbers(x) : x,
    ]),
  );
}

export function anonymizeRecord(raw: Record<string, unknown>, key: string): Record<string, unknown> {
  const fill = (s: string) =>
    (createHmac("sha256", key).update(s).digest("hex").slice(0, 8) + "x".repeat(s.length)).slice(0, s.length);
  const text = (v: unknown) => (typeof v === "string" ? fill(v) : undefined);
  const model = (v: unknown) => match(v, MODEL) ?? text(v);
  const hook = (a: Obj): Obj => {
    const known = typeof a.hookEvent === "string" && HOOK_EVENTS.has(a.hookEvent);
    const event = known ? (a.hookEvent as string) : undefined;
    const keepName =
      event !== undefined &&
      ["", ":startup", ":resume", ":compact", ":clear"].some((suffix) => a.hookName === event + suffix);
    return { hookEvent: event ?? text(a.hookEvent), hookName: keepName ? a.hookName : text(a.hookName) };
  };

  const attachment = (a: Obj): Obj => {
    const type = match(a.type, WORD);
    switch (type) {
      case "hook_success":
        return compact({
          type,
          command: text(a.command),
          content: text(a.content),
          stdout: text(a.stdout),
          stderr: text(a.stderr),
          ...hook(a),
          exitCode: num(a.exitCode),
          durationMs: num(a.durationMs),
        });
      case "hook_additional_context":
        return compact({ type, content: list(a.content, text), ...hook(a) });
      case "skill_listing":
        return compact({
          type,
          content: text(a.content),
          names: list(a.names, text),
          digests: list(a.digests, text),
          skillCount: num(a.skillCount),
          isInitial: bool(a.isInitial),
        });
      case "invoked_skills":
        return compact({
          type,
          skills: list(a.skills, (item) => {
            const skill = obj(item);
            return compact({ name: text(skill.name), path: text(skill.path), content: text(skill.content) });
          }),
        });
      default:
        return compact({ type });
    }
  };

  const userMessage = (message: Obj, isSummary: boolean): Obj => {
    const { content } = message;
    return compact({
      role: match(message.role, /^(user|assistant)$/),
      content:
        isSummary && typeof content === "string" && content.length >= PREFIX.length
          ? PREFIX + fill(content.slice(PREFIX.length))
          : (text(content) ?? list(content, (block) => compact({ type: match(obj(block).type, WORD) }))),
    });
  };

  const out: Obj = {
    // Top-level flags (isSidechain, isCompactSummary, ...).
    ...Object.fromEntries(entries(raw, (k, v) => KEY.test(k) && typeof v === "boolean")),
    type: match(raw.type, WORD),
    subtype: match(raw.subtype, WORD),
    version: match(raw.version, SEMVER),
    timestamp: match(raw.timestamp, ISO),
    sessionId: text(raw.sessionId),
  };

  if (raw.type === "attachment" && isObj(raw.attachment)) {
    out.attachment = attachment(raw.attachment);
  } else if (raw.type === "system" && raw.subtype === "stop_hook_summary") {
    out.hookCount = num(raw.hookCount);
    out.preventedContinuation = bool(raw.preventedContinuation);
    out.hookInfos = list(raw.hookInfos, (item) => {
      const info = obj(item);
      return compact({ command: text(info.command), durationMs: num(info.durationMs) });
    });
    out.hookErrors = list(raw.hookErrors, text);
  } else if (raw.type === "system" && raw.subtype === "compact_boundary" && isObj(raw.compactMetadata)) {
    const meta = raw.compactMetadata;
    out.compactMetadata = compact({
      trigger: match(meta.trigger, /^(auto|manual)$/),
      preTokens: num(meta.preTokens),
      postTokens: num(meta.postTokens),
      cumulativeDroppedTokens: num(meta.cumulativeDroppedTokens),
    });
  } else if (raw.type === "user" && isObj(raw.message)) {
    out.message = userMessage(raw.message, raw.isCompactSummary === true);
  } else if (raw.type === "assistant") {
    out.requestId = text(raw.requestId);
    if (isObj(raw.message)) {
      const { id, model: name, usage } = raw.message;
      out.message = compact({ id: text(id), model: model(name), usage: isObj(usage) ? usageNumbers(usage) : undefined });
    }
  } else if (raw.type === "cost-state") {
    Object.assign(out, numbers(raw));
    if (isObj(raw.modelUsage)) {
      out.modelUsage = Object.fromEntries(
        entries(raw.modelUsage, (name) => MODEL.test(name)).map(([name, usage]) => [name, numbers(usage)]),
      );
    }
  }
  return compact(out);
}

interface Session {
  body: string;
  bytes: number;
  kinds: Set<Rec["kind"]>;
}

const FILES = 15;
const KINDS = 9;
// Under the 10 MB cap, with room for a checkout that turns LF into CRLF.
const MAX_BYTES = 9 * 1024 * 1024;

const covered = (sessions: Session[]) => new Set(sessions.flatMap((s) => [...s.kinds])).size;

/** Top-level transcripts, newest first. */
function sources(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((project) => project.isDirectory())
    .flatMap((project) =>
      readdirSync(join(root, project.name), { withFileTypes: true })
        .filter((f) => f.isFile() && f.name.endsWith(".jsonl") && !/\.(orphaned|superseded)-/.test(f.name))
        .map((f) => join(root, project.name, f.name)),
    )
    .map((file) => ({ file, mtime: statSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .map(({ file }) => file);
}

async function load(file: string, key: string): Promise<Session> {
  const lines: string[] = [];
  const kinds = new Set<Rec["kind"]>();
  // Bad lines are counted by the reader and never yielded, so they are dropped here.
  for await (const raw of readJsonl(file, { lines: 0, bad: 0 })) {
    const record = anonymizeRecord(raw, key);
    const kind = decode(record)?.kind;
    if (kind) kinds.add(kind);
    lines.push(JSON.stringify(record) + "\n");
  }
  const body = lines.join("");
  return { body, bytes: Buffer.byteLength(body), kinds };
}

async function main(): Promise<void> {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const root = process.argv[2] ?? join(config, "projects");
  const key = randomBytes(32).toString("hex");

  const picked: Session[] = [];
  for (const file of sources(root)) {
    if (picked.length >= FILES && covered(picked) === KINDS) break;
    const session = await load(file, key);
    if (!session.body) continue;
    if (picked.length < FILES) {
      picked.push(session);
      continue;
    }
    // Swap in a file with a missing shape, in place of the oldest one that loses no coverage.
    if (covered([...picked, session]) === covered(picked)) continue;
    for (let i = picked.length - 1; i >= 0; i--) {
      const swapped = [...picked.slice(0, i), ...picked.slice(i + 1), session];
      if (covered(swapped) > covered(picked)) {
        picked.splice(0, picked.length, ...swapped);
        break;
      }
    }
  }

  // Over the cap: drop the largest files that are not needed for coverage.
  while (picked.reduce((sum, s) => sum + s.bytes, 0) > MAX_BYTES) {
    const spare = picked
      .filter((s) => covered(picked.filter((other) => other !== s)) === covered(picked))
      .sort((a, b) => b.bytes - a.bytes)[0];
    if (!spare) throw new Error("fixtures cannot fit the size cap without losing a record shape");
    picked.splice(picked.indexOf(spare), 1);
  }

  const dir = fileURLToPath(new URL("../test/fixtures/sessions/", import.meta.url));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  picked.forEach((s, i) => writeFileSync(join(dir, `session-${String(i + 1).padStart(2, "0")}.jsonl`), s.body));

  const bytes = picked.reduce((sum, s) => sum + s.bytes, 0);
  console.log(`wrote ${picked.length} fixtures, ${bytes} bytes, ${covered(picked)}/${KINDS} record shapes`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
