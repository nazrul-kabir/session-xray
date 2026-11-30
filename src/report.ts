import type { HookRow, Refire, StopHooks } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";

export interface Report {
  sessions: number;
  window: { from: string; to: string } | null;
  tokenEstimate: string;
  totals: { runs: number; chars: number; estTokens: number };
  hooks: HookRow[];
  stopHooks: StopHooks;
  refires: Refire[];
  cost: {
    totalUSD: number;
    sessionsWithCost: number;
    sessions: { session: string; totalCostUSD: number; modelCosts: Record<string, number> }[];
  };
}

export function buildReport(files: ParsedFile[]): Report {
  throw new Error("not implemented");
}

export function formatSummary(report: Report): string {
  throw new Error("not implemented");
}
