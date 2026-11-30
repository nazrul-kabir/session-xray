import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readJsonl } from "../src/parse/jsonl.js";

const dir = mkdtempSync(join(tmpdir(), "session-xray-"));
after(() => rmSync(dir, { recursive: true, force: true }));

async function read(name: string, text: string) {
  const file = join(dir, name);
  writeFileSync(file, text, "utf8");
  const stats = { lines: 0, bad: 0 };
  const records: Record<string, unknown>[] = [];
  for await (const record of readJsonl(file, stats)) records.push(record);
  return { records, stats };
}

test("yields objects in order", async () => {
  const { records, stats } = await read("order.jsonl", '{"n":1}\n{"n":2}\n{"n":3}\n');
  assert.deepEqual(records, [{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.deepEqual(stats, { lines: 3, bad: 0 });
});

test("skips blank lines", async () => {
  const { records, stats } = await read("blank.jsonl", '\n{"a":1}\n\n   \n\t\n{"b":2}\n\n');
  assert.deepEqual(records, [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(stats, { lines: 2, bad: 0 });
});

test("counts bad lines and keeps going", async () => {
  const lines = ['{"a":1}', "not json", "[1,2]", "42", '"text"', "null", '{"b":2}'];
  const { records, stats } = await read("bad.jsonl", lines.join("\n") + "\n");
  assert.deepEqual(records, [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(stats, { lines: 7, bad: 5 });
});

test("handles CRLF and missing trailing newline", async () => {
  const { records, stats } = await read("crlf.jsonl", '{"a":1}\r\n\r\n{"b":2}\r\n{"c":3}');
  assert.deepEqual(records, [{ a: 1 }, { b: 2 }, { c: 3 }]);
  assert.deepEqual(stats, { lines: 3, bad: 0 });
});

test("truncated last line counts as bad", async () => {
  const { records, stats } = await read("truncated.jsonl", '{"a":1}\n{"a":');
  assert.deepEqual(records, [{ a: 1 }]);
  assert.deepEqual(stats, { lines: 2, bad: 1 });
});

test("long multi-byte line survives", async () => {
  const text = "abé€😀".repeat(20_000);
  const { records, stats } = await read("long.jsonl", JSON.stringify({ text }) + "\n");
  assert.deepEqual(records, [{ text }]);
  assert.deepEqual(stats, { lines: 1, bad: 0 });
});

test("missing file rejects with ENOENT", async () => {
  const records = readJsonl(join(dir, "nope.jsonl"), { lines: 0, bad: 0 });
  await assert.rejects(records.next(), { code: "ENOENT" });
});

test("streams with createReadStream and readline", () => {
  const source = readFileSync(new URL("../src/parse/jsonl.ts", import.meta.url), "utf8");
  assert.match(source, /createReadStream/);
  assert.match(source, /["']node:readline["']/);
  assert.match(source, /crlfDelay:\s*Infinity/);
  assert.doesNotMatch(source, /\breadFile(Sync)?\b/);
});
