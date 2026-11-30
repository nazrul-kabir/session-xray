import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile } from "../src/parse/records.js";
import { leaks } from "./leak.js";

const dir = fileURLToPath(new URL("fixtures/sessions/", import.meta.url));
const names = existsSync(dir) ? readdirSync(dir).sort() : [];
const files = names.map((name) => join(dir, name));

const requireFixtures = () => assert.ok(files.length > 0, "no fixtures under test/fixtures/sessions/");
const parseAll = () => {
  requireFixtures();
  return Promise.all(files.map(parseFile));
};

test("fixtures exist", () => {
  requireFixtures();
  // No real file or project names, and nothing but the numbered sessions.
  names.forEach((name, i) => {
    assert.ok(/^session-(0[1-9]|1[0-5])\.jsonl$/.test(name), `unexpected entry #${i} in the fixture directory`);
  });
  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0);
  assert.ok(bytes < 10 * 1024 * 1024, `fixtures are ${bytes} bytes`);
});

test("fixtures cover all 9 record kinds", async () => {
  const kinds = new Set((await parseAll()).flatMap((p) => p.records.map((r) => r.kind)));
  assert.deepEqual([...kinds].sort(), [
    "assistant",
    "compact_boundary",
    "compact_summary",
    "cost_state",
    "hook_additional_context",
    "hook_success",
    "invoked_skills",
    "skill_listing",
    "stop_hook_summary",
  ]);
});

test("fixtures exercise dedupe and the unknown counter", async () => {
  const parsed = await parseAll();
  assert.ok(parsed.some((p) => p.duplicates > 0), "no fixture has duplicates");
  assert.ok(parsed.some((p) => Object.keys(p.unknown).length > 0), "no fixture has unknown records");
  assert.ok(parsed.every((p) => p.bad === 0), "bad lines should have been dropped");
});

test("fixtures pass the leak rule", () => {
  requireFixtures();
  const problems: string[] = [];
  files.forEach((file, f) => {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (!line.trim()) return;
        let record: Record<string, unknown>;
        try {
          record = JSON.parse(line);
        } catch {
          // The parse error would quote the line, so report the position only.
          problems.push(`fixture #${f} line ${i + 1}: not JSON`);
          return;
        }
        for (const problem of leaks(record)) problems.push(`fixture #${f} line ${i + 1}: ${problem}`);
      });
  });
  assert.deepEqual(problems.slice(0, 20), [], `${problems.length} leak problems`);
});
