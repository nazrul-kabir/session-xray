import type { ParsedFile } from "./parse/records.js";

export function sessionCost(file: ParsedFile): { totalCostUSD: number; modelCosts: Record<string, number> } | null {
  throw new Error("not implemented");
}
