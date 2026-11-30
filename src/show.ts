import { hookEntry, type HookRow } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";
import { clean, int } from "./report.js";

export type TimelineEvent = { timestamp?: string } & (
  | { type: "hook"; source: HookRow["source"]; key: string; event?: string; name?: string; chars: number }
  | { type: "compaction"; index: number; trigger?: string; preTokens?: number; postTokens?: number }
  | { type: "skill_listing"; chars: number; skillCount?: number; isInitial?: boolean }
);

// File order, never timestamp order: transcript timestamps can run backwards.
export function timeline({ records }: ParsedFile): TimelineEvent[] {
  let compactions = 0;
  return records.flatMap((r): TimelineEvent[] => {
    const { timestamp } = r;
    switch (r.kind) {
      case "hook_success":
      case "hook_additional_context":
        return [{ type: "hook", timestamp, ...hookEntry(r), event: r.hookEvent, name: r.hookName }];
      case "compact_boundary": {
        const { trigger, preTokens, postTokens } = r;
        return [{ type: "compaction", timestamp, index: ++compactions, trigger, preTokens, postTokens }];
      }
      case "skill_listing":
        return [{ type: "skill_listing", timestamp, chars: r.content.length, skillCount: r.skillCount, isInitial: r.isInitial }];
      default:
        return [];
    }
  });
}

// UTC "YYYY-MM-DD HH:MM:SS", or "-" at the same width.
function time(timestamp?: string): string {
  const date = new Date(timestamp ?? NaN);
  return Number.isNaN(date.getTime()) ? "-".padEnd(19) : date.toISOString().slice(0, 19).replace("T", " ");
}

function describe(e: TimelineEvent): string {
  switch (e.type) {
    case "hook": {
      const kind = e.source === "hook_success" ? "hook" : "context";
      return `${kind.padEnd(7)}  ${clean(e.name ?? e.event ?? "-")}  ${int(e.chars)} chars  ${clean(e.key)}`;
    }
    case "compaction": {
      const tokens = (n?: number) => (n === undefined ? "?" : int(n));
      return `compact #${e.index} ${clean(e.trigger ?? "?")} ${tokens(e.preTokens)} -> ${tokens(e.postTokens)} tokens`;
    }
    case "skill_listing": {
      const count = e.skillCount === undefined ? "" : `  ${int(e.skillCount)} skills`;
      const send = e.isInitial === undefined ? "" : e.isInitial ? "  initial" : "  re-send";
      return `skills   ${int(e.chars)} chars${count}${send}`;
    }
  }
}

export function formatTimeline(session: string, events: TimelineEvent[]): string {
  const total = (type: TimelineEvent["type"]) => int(events.filter((e) => e.type === type).length);
  return [
    `${clean(session)}: ${total("hook")} hook runs, ${total("compaction")} compactions, ${total("skill_listing")} skill listings`,
    ...(events.length ? events.map((e) => `${time(e.timestamp)}  ${describe(e)}`) : ["No events."]),
  ].join("\n");
}
