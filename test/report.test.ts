import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { buildReport, formatSummary } from "../src/report.js";

const parsed = (records: Rec[], name = "s1"): ParsedFile => ({
  file: join("fake", `${name}.jsonl`),
  records,
  lines: records.length,
  bad: 0,
  duplicates: 0,
  unknown: {},
});

const success = (command: string, chars: number, rest: { hookEvent?: string; hookName?: string; timestamp?: string } = {}): Rec => ({
  kind: "hook_success",
  command,
  content: "x".repeat(chars),
  stderr: "",
  ...rest,
});

const cost = (totalCostUSD: number): Rec => ({ kind: "cost_state", totalCostUSD, modelCosts: { "claude-fake-1": totalCostUSD } });

const names = Array.from({ length: 15 }, (_, i) => `session-${String(i + 1).padStart(2, "0")}`);
const path = (name: string) => fileURLToPath(new URL(`fixtures/sessions/${name}.jsonl`, import.meta.url));
const fixtures = () => Promise.all(names.map((name) => parseFile(path(name))));

// Expected costs come from the raw lines, so re-scrambled fixtures keep passing.
const rawCosts = () =>
  names.flatMap((session) => {
    const last = readFileSync(path(session), "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
      .findLast((raw) => raw.type === "cost-state");
    return last ? [{ session, totalCostUSD: last.totalCostUSD as number }] : [];
  });

const rawTotal = () => rawCosts().reduce((sum, c) => sum + c.totalCostUSD, 0);

test("buildReport on fixtures", async () => {
  const report = buildReport(await fixtures());
  assert.deepEqual(Object.keys(report), ["sessions", "window", "tokenEstimate", "totals", "hooks", "stopHooks", "refires", "cost"]);
  assert.equal(report.sessions, 15);
  assert.deepEqual(report.window, { from: "2026-10-04T17:34:14.941Z", to: "2026-11-30T06:50:31.159Z" });
  assert.equal(report.tokenEstimate, "chars/4, ±25%");
  assert.deepEqual(report.totals, { runs: 90, chars: 427462, estTokens: 106866 });
  assert.equal(report.hooks.length, 4);
  assert.equal(report.stopHooks.runs, 414);
  assert.equal(report.refires[0]?.session, "session-11");
  assert.equal(report.cost.sessionsWithCost, 10);
  assert.ok(Math.abs(report.cost.totalUSD - rawTotal()) < 1e-9);
  const expected = rawCosts().sort((a, b) => b.totalCostUSD - a.totalCostUSD || (a.session < b.session ? -1 : 1));
  assert.deepEqual(
    report.cost.sessions.map(({ session, totalCostUSD }) => ({ session, totalCostUSD })),
    expected,
  );
});

test("buildReport compares timestamps as dates across files", () => {
  // As strings, ".500Z" sorts before "Z"; as dates it is later.
  const report = buildReport([
    parsed([success("echo a", 1, { timestamp: "2026-01-01T00:00:00.500Z" }), success("echo a", 1)], "s1"),
    parsed([{ kind: "compact_boundary", timestamp: "2026-01-01T00:00:00Z" }], "s2"),
  ]);
  assert.equal(Date.parse(report.window?.from ?? ""), Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(Date.parse(report.window?.to ?? ""), Date.parse("2026-01-01T00:00:00.500Z"));
});

test("buildReport rounds total tokens once and sorts cost sessions", () => {
  const report = buildReport([
    parsed([success("echo a", 1), success("echo b", 1), cost(1)], "s3"),
    parsed([cost(2)], "s2"),
    parsed([cost(1)], "s1"),
    parsed([], "s0"),
  ]);
  assert.equal(report.window, null);
  assert.deepEqual(report.totals, { runs: 2, chars: 2, estTokens: 1 });
  assert.deepEqual(report.cost, {
    totalUSD: 4,
    sessionsWithCost: 3,
    sessions: [
      { session: "s2", totalCostUSD: 2, modelCosts: { "claude-fake-1": 2 } },
      { session: "s1", totalCostUSD: 1, modelCosts: { "claude-fake-1": 1 } },
      { session: "s3", totalCostUSD: 1, modelCosts: { "claude-fake-1": 1 } },
    ],
  });
});

test("formatSummary on fixtures", async () => {
  const text = formatSummary(buildReport(await fixtures()));
  for (const pattern of [
    /15 sessions/,
    /2026-10-04 to 2026-11-30/,
    /427,462/,
    /106,866/,
    /±25%/,
    /\b90\b/,
    /session-11/,
    /\b30\b/,
    /9 compactions/,
    /3 startup, 27 compact/,
    /\b414\b/,
    /\b42\b/,
    /10 of 15/,
    /cleanupPeriodDays/,
  ]) {
    assert.match(text, pattern);
  }
  assert.ok(text.includes(`$${rawTotal().toFixed(2)}`));
  assert.ok(!text.includes("\x1b"));

  const order = ["15 sessions", "427,462", "session-11", "414", "10 of 15", "5c32faa5", "cleanupPeriodDays"].map((s) => text.indexOf(s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections out of order");

  const lines = text.split("\n");
  const top = lines.find((line) => line.includes("5c32faa5")) ?? "";
  for (const pattern of [/220,627/, /55,157/, /\b31\b/, /\b12\b/, /SessionStart/]) assert.match(top, pattern);
  const context = lines.find((line) => line.includes("(additional context) SessionStart")) ?? "";
  assert.match(context, /1,095/);
});

test("formatSummary caps the table at 10 rows", () => {
  const commands = Array.from({ length: 12 }, (_, i) => `fake-cmd-${String(i + 1).padStart(2, "0")}`);
  const text = formatSummary(buildReport([parsed(commands.map((command, i) => success(command, (i + 1) * 10)))]));
  assert.deepEqual(
    commands.filter((command) => text.includes(command)),
    commands.slice(2),
  );
  assert.ok(text.indexOf("fake-cmd-12") < text.indexOf("fake-cmd-03"));
});

test("formatSummary truncates long commands", () => {
  const long = "a".repeat(57) + "b".repeat(43);
  const exact = "c".repeat(60);
  const text = formatSummary(buildReport([parsed([success(long, 2), success(exact, 1)])]));
  assert.ok(text.includes(`${long.slice(0, 57)}...`));
  assert.ok(!text.includes(long.slice(0, 58)));
  assert.ok(text.includes(exact));
});

test("formatSummary without SessionStart runs or cost data", () => {
  const text = formatSummary(buildReport([parsed([success("echo a", 1)])]));
  assert.ok(text.includes("No SessionStart runs."));
  assert.match(text, /no cost data/i);
  assert.ok(!text.includes("$"));
});

test("formatSummary lists only non-zero causes and keeps a zero cost", () => {
  const start = success("echo a", 1, { hookEvent: "SessionStart", hookName: "SessionStart:resume" });
  const text = formatSummary(buildReport([parsed([start, cost(0)])]));
  assert.match(text, /1 resume/);
  assert.doesNotMatch(text, /\b0 (startup|compact|clear|unknown)\b/);
  assert.ok(text.includes("$0.00"));
  assert.match(text, /1 of 1/);
});

test("formatSummary on an empty report", () => {
  const report = buildReport([]);
  assert.equal(report.window, null);
  assert.deepEqual(report.refires, []);
  assert.deepEqual(report.hooks, []);
  assert.match(formatSummary(report), /no sessions/i);
});
