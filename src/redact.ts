import type { Report } from "./report.js";
import type { TimelineEvent } from "./show.js";

export const HOOK_EVENTS = new Set(
  (
    "PreToolUse PostToolUse PostToolUseFailure PostToolBatch PermissionRequest PermissionDenied Notification " +
    "UserPromptSubmit UserPromptExpansion Stop StopFailure SubagentStart SubagentStop PreCompact PostCompact " +
    "SessionStart SessionEnd Setup TeammateIdle TaskCreated TaskCompleted Elicitation ElicitationResult " +
    "ConfigChange WorktreeCreate WorktreeRemove InstructionsLoaded CwdChanged FileChanged MessageDisplay"
  ).split(" "),
);

const todo = (): never => {
  throw new Error("not implemented");
};

export function hash(text: string): string {
  return todo();
}

export function redactSession(id: string): string {
  return todo();
}

export function redactEvent(name: string): string {
  return todo();
}

export function redactModel(model: string): string {
  return todo();
}

export function redactTrigger(trigger: string): string {
  return todo();
}

export function redactReport(report: Report): Report {
  return todo();
}

export function redactTimeline(events: TimelineEvent[]): TimelineEvent[] {
  return todo();
}
