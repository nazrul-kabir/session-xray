// Allowlist leak check for anonymized records. A string or key passes only if a rule here names it.
// Problems report the location, never the offending text, so a failure cannot echo real data.

import { readdirSync, readFileSync } from "node:fs";
import { HOOK_EVENTS } from "../src/redact.js";

const FILLER = /^([0-9a-f]{0,7}|[0-9a-f]{8}x*)$/;
const WORD = /^[a-z][a-z_-]*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const MODEL = /^(claude-[a-z0-9.-]+|<synthetic>)$/;
const KEY = /^[A-Za-z_]+$/;
const FORBIDDEN = [":\\", "/Users/", "/home/", "\\Users\\", "@"];
const PREFIX = "This session is being continued";

// Usage keys that contain a digit.
const DIGIT_KEYS = new Set(["ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens"]);

const TOP_KEYS = (
  "type subtype version timestamp sessionId requestId attachment message compactMetadata " +
  "hookCount hookInfos hookErrors preventedContinuation totalCostUSD modelUsage"
).split(" ");

// The only keys each nested object may have. An object anywhere else may have none.
const NESTED_KEYS: Record<string, string[]> = {
  attachment: (
    "type command content stdout stderr hookEvent hookName exitCode durationMs " +
    "names digests skillCount isInitial skills"
  ).split(" "),
  "attachment.skills[]": ["name", "path", "content"],
  message: ["role", "content", "id", "model", "usage"],
  "message.content[]": ["type"],
  compactMetadata: ["trigger", "preTokens", "postTokens", "cumulativeDroppedTokens"],
  "hookInfos[]": ["command", "durationMs"],
};

type Obj = Record<string, unknown>;

function keyAllowed(path: string, key: string, value: unknown): boolean {
  if (path === "modelUsage") return MODEL.test(key);
  if (!KEY.test(key) && !DIGIT_KEYS.has(key)) return false;
  // Top level also keeps arbitrary booleans and numbers (flags, cost-state totals).
  if (path === "") return TOP_KEYS.includes(key) || typeof value === "boolean" || typeof value === "number";
  if (path === "modelUsage.*") return typeof value === "number";
  if (path === "message.usage" || path.startsWith("message.usage.")) return true;
  return NESTED_KEYS[path]?.includes(key) ?? false;
}

function stringAllowed(path: string, s: string, parent: Obj, record: Obj): boolean {
  if (FILLER.test(s)) return true;
  switch (path) {
    case "type":
    case "subtype":
    case "attachment.type":
    case "message.content[].type":
      return WORD.test(s);
    case "version":
      return SEMVER.test(s);
    case "timestamp":
      return ISO.test(s);
    case "attachment.hookEvent":
      return HOOK_EVENTS.has(s);
    case "attachment.hookName": {
      const event = parent.hookEvent;
      if (typeof event !== "string" || !HOOK_EVENTS.has(event)) return false;
      return s === event || ["startup", "resume", "compact", "clear"].some((suffix) => s === `${event}:${suffix}`);
    }
    case "compactMetadata.trigger":
      return s === "auto" || s === "manual";
    case "message.model":
      return MODEL.test(s);
    case "message.role":
      return s === "user" || s === "assistant";
    case "message.content":
      return record.isCompactSummary === true && s.startsWith(PREFIX) && FILLER.test(s.slice(PREFIX.length));
    default:
      return false;
  }
}

export function leaks(record: Obj): string[] {
  const problems: string[] = [];
  const forbidden = (s: string) => FORBIDDEN.some((f) => s.includes(f));
  const walk = (value: unknown, path: string, parent: Obj) => {
    if (typeof value === "string") {
      if (forbidden(value) || !stringAllowed(path, value, parent, record)) problems.push(`string at ${path}`);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, `${path}[]`, parent);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, child] of Object.entries(value)) {
        if (forbidden(key) || !keyAllowed(path, key, child)) {
          problems.push(`key under ${path || "(top level)"}`);
          continue;
        }
        const segment = path === "modelUsage" ? "*" : key;
        walk(child, path ? `${path}.${segment}` : segment, value as Obj);
      }
    }
  };
  walk(record, "", record);
  return problems;
}

// Redacted output (--redact): every string must be a hash, an allowlisted value or a fixed enum.
const HASH = /^[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENUMS = new Set([..."hook_success additional_context startup resume compact clear unknown auto manual".split(" "), "chars/4, ±25%"]);
// The timeline's own discriminator, allowed only under "type".
const TYPES = new Set(["hook", "compaction", "skill_listing"]);
// Objects whose keys come from a transcript.
const DYNAMIC_MAPS = new Set(["modelCosts", "seen"]);

const isoString = (s: string) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s;

function redactedString(s: string): boolean {
  const [event = "", ...suffix] = s.split(":");
  const isEvent = HOOK_EVENTS.has(event) && (suffix.length === 0 || /^(startup|resume|compact|clear)$/.test(suffix.join(":")));
  return HASH.test(s) || UUID.test(s) || isEvent || MODEL.test(s) || SEMVER.test(s) || ENUMS.has(s) || isoString(s);
}

export function redactedLeaks(value: unknown): string[] {
  const problems: string[] = [];
  // Transcript-derived keys go into the path as an index, so a problem never echoes them.
  const walk = (value: unknown, path: string, key: string) => {
    if (typeof value === "string") {
      if (!redactedString(value) && !(key === "type" && TYPES.has(value))) problems.push(`string at ${path}`);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`, key));
    } else if (typeof value === "object" && value !== null) {
      const dynamic = DYNAMIC_MAPS.has(key);
      Object.entries(value).forEach(([k, child], i) => {
        if (dynamic && !redactedString(k)) problems.push(`key ${i} under ${path}`);
        walk(child, `${path}.${dynamic ? i : k}`, k);
      });
    }
  };
  walk(value, "$", "");
  return problems;
}

// Every transcript string of 8+ chars in the fixtures that redacted output must not contain.
export function fixtureSecrets(): string[] {
  const secrets = new Set<string>();
  const add = (value: unknown) => {
    for (const s of Array.isArray(value) ? value : [value]) if (typeof s === "string" && s.length >= 8) secrets.add(s);
  };
  const dir = new URL("fixtures/sessions/", import.meta.url);
  for (const name of readdirSync(dir)) {
    for (const line of readFileSync(new URL(name, dir), "utf8").split("\n")) {
      if (!line.trim()) continue;
      const record = JSON.parse(line);
      const a = record.attachment ?? {};
      for (const value of [a.command, a.content, a.stdout, a.stderr, a.names]) add(value);
      for (const skill of a.skills ?? []) for (const value of [skill.name, skill.path, skill.content]) add(value);
      for (const info of record.hookInfos ?? []) add(info.command);
      if (record.isCompactSummary === true) {
        const content = record.message?.content;
        add(Array.isArray(content) ? content.map((block: Obj) => block.text) : content);
      }
    }
  }
  return [...secrets];
}
