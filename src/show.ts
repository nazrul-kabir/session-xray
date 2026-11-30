import { hookEntry, type HookRow } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";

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

export function formatTimeline(session: string, events: TimelineEvent[]): string {
  throw new Error("not implemented");
}
