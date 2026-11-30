import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile } from "../src/parse/records.js";
import { formatVersionWarning, inTestedRange, TESTED, versions, type Versions } from "../src/version.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const parsed = (name: string, recordVersions: (string | undefined)[], unknown: ParsedFile["unknown"] = {}): ParsedFile => ({
  file: join("fake", `${name}.jsonl`),
  records: recordVersions.map((version) => ({ kind: "compact_summary", text: "fake", version })),
  lines: recordVersions.length,
  bad: 0,
  duplicates: 0,
  unknown,
});

const names = Array.from({ length: 15 }, (_, i) => `session-${String(i + 1).padStart(2, "0")}`);
const fixtures = () => Promise.all(names.map((name) => parseFile(fileURLToPath(new URL(`fixtures/sessions/${name}.jsonl`, import.meta.url)))));

const warning = (n: number, m: number, list: string) =>
  `warning: ${n} of ${m} sessions were written by Claude Code versions outside the tested range 2.1.286–2.1.332 (${list}); results may be incomplete.`;

test("inTestedRange edges", () => {
  assert.deepEqual(TESTED, { min: "2.1.286", max: "2.1.332" });
  for (const v of ["2.1.286", "2.1.287", "2.1.300", "2.1.332"]) assert.equal(inTestedRange(v), true, v);
  for (const v of ["2.1.285", "2.1.333", "2.1.99", "2.1.1000", "2.2.0", "2.0.300", "1.1.300", "3.1.300"]) assert.equal(inTestedRange(v), false, v);
  for (const v of ["garbage", "", "none", "2.1", "2.1.300.1", "v2.1.300", "2.1.300-beta", "2.1.300 CANARY", "2.1.300\n"]) {
    assert.equal(inTestedRange(v), false, JSON.stringify(v));
  }
});

test("versions counts sessions per version", () => {
  const v = versions([
    // 2.1.300 twice in records and once in unknown: still one session.
    parsed("s1", ["2.1.300", "2.1.300"], { "fake-type": { "2.1.280": 3, "2.1.300": 1, none: 2 } }),
    parsed("s2", [undefined], { "fake-type": { none: 1 } }),
  ]);
  assert.deepEqual(v.tested, { min: "2.1.286", max: "2.1.332" });
  assert.deepEqual(v.seen, { "2.1.280": 1, "2.1.300": 1 });
  assert.equal(v.outsideSessions, 1);
});

test("versions counts an outside session once and sorts numerically, non-semver last", () => {
  const v = versions([
    parsed("s1", ["zeta", "2.1.1000", "2.1.99", "__proto__"]),
    parsed("s2", ["2.1.286", "constructor", "Alpha", "2.1.99"]),
    parsed("s3", ["2.1.332"]),
  ]);
  // Code-unit order for the non-semver strings.
  assert.deepEqual(Object.keys(v.seen), ["2.1.99", "2.1.286", "2.1.332", "2.1.1000", "Alpha", "__proto__", "constructor", "zeta"]);
  assert.deepEqual(Object.values(v.seen), [2, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(v.outsideSessions, 2);
});

test("versions on fixtures", async () => {
  const v = versions(await fixtures());
  assert.equal(v.outsideSessions, 0);
  assert.equal(v.seen["2.1.317"], 6);
  assert.equal(v.seen["2.1.330"], 3);
});

const result = (seen: string[], outsideSessions: number): Versions => ({
  tested: { min: "2.1.286", max: "2.1.332" },
  seen: Object.fromEntries(seen.map((v) => [v, 1])),
  outsideSessions,
});

test("formatVersionWarning", () => {
  assert.equal(formatVersionWarning(result([], 0), false, 0), null);
  assert.equal(formatVersionWarning(result(["2.1.286", "2.1.332"], 0), false, 2), null);
  // Only the outside versions are listed.
  assert.equal(formatVersionWarning(result(["2.1.280", "2.1.300"], 1), false, 16), warning(1, 16, "2.1.280"));
  assert.equal(formatVersionWarning(result(["2.1.280", "2.1.300"], 1), true, 16), warning(1, 16, "2.1.280"));

  const many = ["2.1.1", "2.1.2", "2.1.300", "2.1.400", "2.1.401", "2.1.402", "2.1.403", "2.1.404"];
  assert.equal(formatVersionWarning(result(many, 7), false, 8), warning(7, 8, "2.1.1, 2.1.2, 2.1.400, 2.1.401, 2.1.402"));
});

test("formatVersionWarning cleans free text and hashes it under redact", () => {
  assert.equal(formatVersionWarning(result(["CANARY-V"], 1), false, 1), warning(1, 1, "CANARY-V"));
  assert.equal(formatVersionWarning(result(["CANARY-V"], 1), true, 1), warning(1, 1, sha("CANARY-V")));

  const hostile = ["2.1.280 CANARY", "CANARY\x1b[31m\nV", `CANARY-${"x".repeat(80)}`];
  assert.equal(formatVersionWarning(result(hostile, 1), true, 1), warning(1, 1, hostile.map(sha).join(", ")));
  const plain = formatVersionWarning(result(hostile, 1), false, 1)!;
  assert.doesNotMatch(plain, /[\x00-\x1f]/);
  assert.ok(!plain.includes("x".repeat(60)), "long version is not truncated");
});
