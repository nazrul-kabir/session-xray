import type { ParsedFile } from "./parse/records.js";

// cost-state is cumulative, so the last record is the session total. Never sum.
export function sessionCost(file: ParsedFile): { totalCostUSD: number; modelCosts: Record<string, number> } | null {
  const last = file.records.filter((r) => r.kind === "cost_state").at(-1);
  return last ? { totalCostUSD: last.totalCostUSD, modelCosts: last.modelCosts } : null;
}
