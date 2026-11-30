import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { skills } from "../src/skills.js";

const parsed = (records: Rec[], name = "s1"): ParsedFile => ({
  file: join("fake", `${name}.jsonl`),
  records,
  lines: records.length,
  bad: 0,
  duplicates: 0,
  unknown: {},
});

const listing = (chars: number, isInitial?: boolean): Rec => ({
  kind: "skill_listing",
  content: "x".repeat(chars),
  names: [],
  digests: [],
  ...(isInitial === undefined ? {} : { isInitial }),
});

const invoked = (...runs: [name: string, chars: number][]): Rec => ({
  kind: "invoked_skills",
  skills: runs.map(([name, chars]) => ({ name, path: `/fake-root/${name}/SKILL.md`, content: "x".repeat(chars) })),
});

test("skills sums listing size and re-sends", () => {
  const result = skills([parsed([listing(10, true), listing(6, false), listing(4)])]);
  assert.deepEqual(result.listings, { count: 3, chars: 20, estTokens: 5, resends: 1, resendChars: 6 });
  assert.deepEqual(result.invoked, []);
});

test("skills groups invoked skills by name", () => {
  const result = skills([
    parsed([invoked(["fake-skill", 10]), invoked(["fake-skill", 10], ["other-skill", 50])], "s1"),
    // zeta-skill comes first in the input so the name tie-break has to reorder it.
    parsed([invoked(["zeta-skill", 7], ["fake-skill", 10], ["beta-skill", 7])], "s2"),
  ]);
  assert.deepEqual(result.invoked, [
    { name: "other-skill", runs: 1, chars: 50, estTokens: 13, sessions: 1 },
    { name: "fake-skill", runs: 3, chars: 30, estTokens: 8, sessions: 2 },
    { name: "beta-skill", runs: 1, chars: 7, estTokens: 2, sessions: 1 },
    { name: "zeta-skill", runs: 1, chars: 7, estTokens: 2, sessions: 1 },
  ]);
});

test("skills never exposes paths", () => {
  const result = skills([parsed([invoked(["fake-skill", 3])])]);
  assert.equal(result.invoked.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /fake-root|SKILL\.md|"path"/);
});

test("skills on empty input", () => {
  assert.deepEqual(skills([]), {
    listings: { count: 0, chars: 0, estTokens: 0, resends: 0, resendChars: 0 },
    invoked: [],
  });
});

test("skills on fixtures", async () => {
  const files = await Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      parseFile(fileURLToPath(new URL(`fixtures/sessions/session-${String(i + 1).padStart(2, "0")}.jsonl`, import.meta.url))),
    ),
  );
  assert.deepEqual(skills(files), {
    listings: { count: 36, chars: 1024463, estTokens: 256116, resends: 3, resendChars: 35206 },
    invoked: [
      { name: "e6f17d8bxxxxx", runs: 3, chars: 6984, estTokens: 1746, sessions: 1 },
      { name: "1dd50dc2", runs: 1, chars: 3178, estTokens: 795, sessions: 1 },
    ],
  });
});
