import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { buildReport, formatSummary } from "../src/report.js";
import { timeline } from "../src/show.js";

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
  assert.deepEqual(Object.keys(report), ["sessions", "window", "tokenEstimate", "totals", "hooks", "stopHooks", "refires", "cost", "skills", "versions", "subagents"]);
  assert.equal((report as { subagents?: number }).subagents, 0);
  assert.equal(report.sessions, 15);
  assert.deepEqual(report.window, { from: "2026-10-04T17:34:14.941Z", to: "2026-11-30T06:50:31.159Z" });
  assert.equal(report.tokenEstimate, "chars/4, ±25%");
  assert.deepEqual(report.totals, { runs: 90, chars: 427462, estTokens: 106866 });
  assert.equal(report.hooks.length, 4);
  assert.equal(report.stopHooks.runs, 414);
  assert.equal(report.refires[0]?.session, "session-11");
  assert.equal(report.cost.sessionsWithCost, 10);
  assert.equal(report.skills?.listings.count, 36);
  assert.equal(report.skills?.invoked[0]?.name, "e6f17d8bxxxxx");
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
    /36 sent/,
    /1,024,463/,
    /3 re-sends/,
    /e6f17d8bxxxxx/,
    /cleanupPeriodDays/,
  ]) {
    assert.match(text, pattern);
  }
  assert.ok(text.includes(`$${rawTotal().toFixed(2)}`));
  assert.ok(!text.includes("\x1b"));

  const order = ["15 sessions", "427,462", "session-11", "414", "10 of 15", "Skill listings:", "5c32faa5", "Invoked skills by chars", "e6f17d8bxxxxx", "1dd50dc2", "cleanupPeriodDays"].map((s) => text.indexOf(s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections out of order");

  const lines = text.split("\n");
  const top = lines.find((line) => line.includes("5c32faa5")) ?? "";
  for (const pattern of [/220,627/, /55,157/, /\b31\b/, /\b12\b/, /SessionStart/]) assert.match(top, pattern);
  const context = lines.find((line) => line.includes("(additional context) SessionStart")) ?? "";
  assert.match(context, /1,095/);

  const cost = lines.findIndex((line) => line.startsWith("Cost:"));
  assert.equal(lines[cost + 1], "Skill listings: 36 sent, 1,024,463 chars, est. 256,116 tokens (±25%), 3 re-sends (35,206 chars)");
  assert.ok(lines.includes("Invoked skills by chars (est. tokens ±25%):"));
  const invoked = lines.find((line) => line.includes("e6f17d8bxxxxx")) ?? "";
  assert.match(invoked, /6,984\D+1,746\D+\b3\b\D+\b1\b.*e6f17d8bxxxxx/);
  assert.match(lines.at(-1) ?? "", /cleanupPeriodDays/);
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

const invokedSkills = (...skills: [name: string, chars: number][]): Rec => ({
  kind: "invoked_skills",
  skills: skills.map(([name, chars]) => ({ name, path: "fake-path", content: "x".repeat(chars) })),
});

test("formatSummary without skills", () => {
  const lines = formatSummary(buildReport([parsed([success("echo a", 1)])])).split("\n");
  assert.ok(lines.includes("Skill listings: none."));
  assert.ok(lines.includes("No invoked skills."));
  assert.ok(!lines.some((line) => line.startsWith("Invoked skills by chars")));
  assert.match(lines.at(-1) ?? "", /cleanupPeriodDays/);
});

test("formatSummary caps invoked skills at 10 rows", () => {
  const all = Array.from({ length: 12 }, (_, i) => `fake-skill-${String(i + 1).padStart(2, "0")}`);
  const text = formatSummary(buildReport([parsed([invokedSkills(...all.map((name, i): [string, number] => [name, (i + 1) * 10]))])]));
  assert.deepEqual(
    all.filter((name) => text.includes(name)),
    all.slice(2),
  );
  assert.ok(text.indexOf("fake-skill-12") < text.indexOf("fake-skill-03"));
});

test("formatSummary strips control chars from skill names and truncates them", () => {
  const long = "a".repeat(57) + "b".repeat(43);
  const text = formatSummary(buildReport([parsed([invokedSkills(["fake\x1b[31m\r\n\x9bskill", 2], [long, 1])])]));
  assert.ok(text.includes("fake [31m skill"));
  assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  assert.ok(text.includes(`${long.slice(0, 57)}...`));
  assert.ok(!text.includes(long.slice(0, 58)));
  assert.ok(!text.includes("fake-path"));
});

test("formatSummary strips control chars from events and session names", () => {
  const out = formatSummary(
    buildReport([
      parsed(
        [
          success("echo a", 10, { hookEvent: "SessionStart", hookName: "SessionStart:startup" }),
          success("echo b", 5, { hookEvent: "Pre\x1bTool\nUse" }),
        ],
        "s\x1b[31m1",
      ),
    ]),
  );
  assert.ok(!out.includes("\x1b"), "escape char in the output");
  assert.match(out, /^Worst re-fire: s \[31m1, 1 SessionStart runs,/m);
  assert.match(out, /Pre Tool Use +echo b$/m);
});

test("window is normalized ISO", () => {
  const report = buildReport([parsed([success("echo a", 1, { timestamp: "2026-01-01T00:00:00+02:00" })])]);
  assert.deepEqual(report.window, { from: "2025-12-31T22:00:00.000Z", to: "2025-12-31T22:00:00.000Z" });
});

test("window never carries raw timestamp text", () => {
  // Date.parse is lenient: both of these parse despite the free text.
  const from = "CANARY-TS 2026-01-01";
  const to = "CANARY-TS 2026-02-01";
  const report = buildReport([parsed([success("echo a", 1, { timestamp: from }), success("echo a", 1, { timestamp: to })])]);
  assert.deepEqual(report.window, { from: new Date(from).toISOString(), to: new Date(to).toISOString() });
});

test("formatSummary prints the capped line after Hook context", () => {
  const capped = (command: string, outputSize?: number): Rec => ({
    kind: "hook_success",
    command,
    content: "preview",
    stderr: "",
    outputPath: "CANARY-OUTPUT-PATH",
    ...(outputSize === undefined ? {} : { outputSize }),
  });
  const files = [parsed([capped("echo a", 12_345), success("echo b", 10_000), success("echo c", 9_999)])];
  const report = buildReport(files);
  const lines = formatSummary(report).split("\n");
  assert.match(lines[1]!, /^Hook context: 20,006 chars/);
  assert.equal(lines[2], "Capped hook output: 2 runs hit the 10,000-char cap; 12,345 bytes in referenced files (chars count only what reached context)");
  assert.equal(lines.filter((line) => line.startsWith("Capped")).length, 1);
  // The path stays inside the parser.
  for (const out of [JSON.stringify(report), lines.join("\n"), JSON.stringify(timeline(files[0]!))]) {
    assert.ok(!out.includes("CANARY-OUTPUT-PATH"), "outputPath leaked");
  }

  const unsized = formatSummary(buildReport([parsed([capped("echo a")])]));
  assert.ok(unsized.includes("Capped hook output: 1 runs hit the 10,000-char cap; 0 bytes in referenced files"));
});

test("formatSummary prints no capped line without capped runs", async () => {
  for (const files of [await fixtures(), [parsed([success("echo a", 9_999)])]]) {
    const report = buildReport(files);
    assert.ok(!formatSummary(report).includes("Capped"));
    assert.ok(report.hooks.every((row) => row.capped === 0 && row.cappedBytes === 0));
  }
});

test("subagent files join their parent session", () => {
  const listing: Rec = { kind: "skill_listing", content: "x".repeat(40), names: [], digests: [] };
  const invoked: Rec = { kind: "invoked_skills", skills: [{ name: "fake-skill", path: "fake", content: "body" }] };
  const start = (command: string) => success(command, 10, { hookEvent: "SessionStart", hookName: "SessionStart:startup" });
  const parent: ParsedFile = parsed(
    [{ ...start("echo parent"), version: "2.1.300", timestamp: "2026-01-02T00:00:00.000Z" }, invoked, cost(1)],
    "s1",
  );
  const subagent = (name: string, records: Rec[]) => ({ ...parsed(records, name), parent: parent.file });
  const worker = { hookEvent: "SubagentStart", hookName: "SubagentStart" };
  const first = subagent("agent-a1", [
    { ...success("echo sub", 100, worker), version: "2.1.280", timestamp: "2026-01-01T00:00:00.000Z" },
    { ...start("echo parent"), version: "2.1.300", timestamp: "2026-01-03T00:00:00.000Z" },
    { kind: "compact_boundary", trigger: "auto" },
    listing,
    invoked,
    cost(5),
  ]);
  const second = subagent("agent-b2", [{ ...success("echo sub", 7, worker), version: "2.1.280" }]);
  const report = buildReport([parent, first, second]);

  assert.equal(report.sessions, 1);
  assert.equal((report as { subagents?: number }).subagents, 2);
  assert.equal(Object.keys(report).at(-1), "subagents");
  const row = (command: string) => report.hooks.find((r) => r.key === command)!;
  assert.deepEqual([row("echo sub").runs, row("echo sub").sessions], [2, 1]);
  assert.deepEqual([row("echo parent").runs, row("echo parent").sessions], [2, 1]);
  assert.equal(report.totals.chars, 127);
  assert.deepEqual(report.window, { from: "2026-01-01T00:00:00.000Z", to: "2026-01-03T00:00:00.000Z" });
  assert.equal(report.skills.listings.chars, 40);
  assert.deepEqual([report.skills.invoked[0]!.runs, report.skills.invoked[0]!.sessions], [2, 1]);
  assert.equal(report.cost.totalUSD, 1);
  assert.equal(report.cost.sessionsWithCost, 1);
  assert.deepEqual(report.cost.sessions.map((s) => s.session), ["s1"]);
  assert.deepEqual(report.refires.map((r) => [r.session, r.runs, r.compactions]), [["s1", 1, 0]]);
  assert.deepEqual(report.versions.seen, { "2.1.280": 1, "2.1.300": 1 });
  assert.equal(report.versions.outsideSessions, 1);
  assert.match(formatSummary(report), /^session-xray: 1 sessions \(\+2 subagent transcripts\), 2026-01-01 to 2026-01-03$/m);

  // A subagent cost never stands in for a missing parent cost.
  const noCost = buildReport([parsed([start("echo parent")], "s1"), first]);
  assert.deepEqual(noCost.cost, { totalUSD: 0, sessionsWithCost: 0, sessions: [] });
});

test("formatSummary mentions subagents only when there are some", async () => {
  const text = formatSummary(buildReport(await fixtures()));
  assert.match(text, /^session-xray: 15 sessions, /);
  assert.ok(!text.includes("subagent transcripts"));
});
