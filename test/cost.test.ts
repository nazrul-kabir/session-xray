import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { sessionCost } from "../src/cost.js";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";

const parsed = (records: Rec[]): ParsedFile => ({
  file: join("fake", "s1.jsonl"),
  records,
  lines: records.length,
  bad: 0,
  duplicates: 0,
  unknown: {},
});

const cost = (totalCostUSD: number, modelCosts: Record<string, number> = {}): Rec => ({ kind: "cost_state", totalCostUSD, modelCosts });

const other: Rec = { kind: "compact_boundary" };

test("sessionCost takes the last cost-state line", () => {
  const file = parsed([cost(1, { "claude-fake-1": 1 }), cost(2.5), cost(4, { "claude-fake-1": 3, "claude-fake-2": 1 }), other]);
  assert.deepEqual(sessionCost(file), { totalCostUSD: 4, modelCosts: { "claude-fake-1": 3, "claude-fake-2": 1 } });
});

test("sessionCost takes file order, not the largest value", () => {
  assert.deepEqual(sessionCost(parsed([cost(4), cost(1)])), { totalCostUSD: 1, modelCosts: {} });
});

test("sessionCost returns null without cost-state", () => {
  assert.equal(sessionCost(parsed([])), null);
  assert.equal(sessionCost(parsed([other])), null);
});

test("sessionCost keeps a zero cost", () => {
  assert.deepEqual(sessionCost(parsed([cost(2), cost(0)])), { totalCostUSD: 0, modelCosts: {} });
});

test("sessionCost on fixtures", async () => {
  let withCost = 0;
  for (let i = 1; i <= 15; i++) {
    const name = `session-${String(i).padStart(2, "0")}`;
    const path = fileURLToPath(new URL(`fixtures/sessions/${name}.jsonl`, import.meta.url));
    // Expected value comes from the raw lines, so re-scrambled fixtures keep passing.
    const last = readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
      .findLast((raw) => raw.type === "cost-state");
    const expected = last
      ? {
          totalCostUSD: last.totalCostUSD,
          modelCosts: Object.fromEntries(Object.entries<{ costUSD: number }>(last.modelUsage ?? {}).map(([model, u]) => [model, u.costUSD])),
        }
      : null;
    const actual = sessionCost(await parseFile(path));
    assert.deepEqual(actual, expected, name);
    if (name === "session-01") assert.equal(actual, null);
    if (actual !== null) withCost++;
  }
  assert.equal(withCost, 10);
});
