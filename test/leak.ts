// Allowlist leak check for anonymized records. A string or key passes only if a rule here names it.
// Problems report the location, never the offending text, so a failure cannot echo real data.

const FILLER = /^([0-9a-f]{0,7}|[0-9a-f]{8}x*)$/;
const WORD = /^[a-z][a-z_-]*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const MODEL = /^(claude-[a-z0-9.-]+|<synthetic>)$/;
const KEY = /^[A-Za-z_]+$/;
const FORBIDDEN = [":\\", "/Users/", "/home/", "\\Users\\", "@"];
const PREFIX = "This session is being continued";

const HOOK_EVENTS = new Set(
  (
    "PreToolUse PostToolUse PostToolUseFailure PostToolBatch PermissionRequest PermissionDenied Notification " +
    "UserPromptSubmit UserPromptExpansion Stop StopFailure SubagentStart SubagentStop PreCompact PostCompact " +
    "SessionStart SessionEnd Setup TeammateIdle TaskCreated TaskCompleted Elicitation ElicitationResult " +
    "ConfigChange WorktreeCreate WorktreeRemove InstructionsLoaded CwdChanged FileChanged MessageDisplay"
  ).split(" "),
);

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
