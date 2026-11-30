import { createHash } from "node:crypto";
import type { Report } from "./report.js";
import type { TimelineEvent } from "./show.js";

// The --redact security boundary: a transcript string is kept only if a rule here names it, otherwise hashed.
export const HOOK_EVENTS = new Set(
  (
    "PreToolUse PostToolUse PostToolUseFailure PostToolBatch PermissionRequest PermissionDenied Notification " +
    "UserPromptSubmit UserPromptExpansion Stop StopFailure SubagentStart SubagentStop PreCompact PostCompact " +
    "SessionStart SessionEnd Setup TeammateIdle TaskCreated TaskCompleted Elicitation ElicitationResult " +
    "ConfigChange WorktreeCreate WorktreeRemove InstructionsLoaded CwdChanged FileChanged MessageDisplay"
  ).split(" "),
);

export const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const keep = (allowed: (text: string) => boolean) => (text: string) => (allowed(text) ? text : hash(text));

export const redactSession = keep((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
export const redactEvent = keep((name) => HOOK_EVENTS.has(name.replace(/:(startup|resume|compact|clear)$/, "")));
export const redactModel = keep((model) => /^(claude-[a-z0-9.-]+|<synthetic>)$/.test(model));
export const redactTrigger = keep((trigger) => trigger === "auto" || trigger === "manual");
export const redactVersion = keep((version) => /^\d+\.\d+\.\d+$/.test(version));

// An absent value stays absent.
const optional = (redact: (text: string) => string, text?: string) => (text === undefined ? undefined : redact(text));

export function redactReport(report: Report): Report {
  const { hooks, stopHooks, refires, cost, skills, versions } = report;
  return {
    ...report,
    hooks: hooks.map((row) => ({
      ...row,
      key: row.source === "hook_success" ? hash(row.key) : redactEvent(row.key),
      events: row.events.map(redactEvent),
    })),
    stopHooks: { ...stopHooks, commands: stopHooks.commands.map((c) => ({ ...c, command: hash(c.command) })) },
    refires: refires.map((refire) => ({
      ...refire,
      session: redactSession(refire.session),
      events: refire.events.map(({ cause, boundary }) => ({
        cause,
        boundary: boundary && { ...boundary, trigger: optional(redactTrigger, boundary.trigger) },
      })),
    })),
    cost: {
      ...cost,
      sessions: cost.sessions.map((s) => ({
        ...s,
        session: redactSession(s.session),
        modelCosts: Object.fromEntries(Object.entries(s.modelCosts).map(([model, usd]) => [redactModel(model), usd])),
      })),
    },
    skills: { ...skills, invoked: skills.invoked.map((row) => ({ ...row, name: hash(row.name) })) },
    versions: { ...versions, seen: Object.fromEntries(Object.entries(versions.seen).map(([v, n]) => [redactVersion(v), n])) },
  };
}

// Date.parse is lenient, so a raw timestamp can hold free text: re-print it, or drop it.
const isoTime = (timestamp?: string) => {
  const time = Date.parse(timestamp ?? "");
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
};

export function redactTimeline(events: TimelineEvent[]): TimelineEvent[] {
  return events.map((e): TimelineEvent => {
    const timestamp = isoTime(e.timestamp);
    switch (e.type) {
      case "hook":
        return {
          ...e,
          timestamp,
          key: e.source === "hook_success" ? hash(e.key) : redactEvent(e.key),
          event: optional(redactEvent, e.event),
          name: optional(redactEvent, e.name),
        };
      case "compaction":
        return { ...e, timestamp, trigger: optional(redactTrigger, e.trigger) };
      case "skill_listing":
        return { ...e, timestamp };
    }
  });
}
