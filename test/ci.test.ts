import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

// The workflow is checked as text: no YAML dependency.
const file = new URL("../.github/workflows/ci.yml", import.meta.url);

function workflow(): string {
  assert.ok(existsSync(file), ".github/workflows/ci.yml is missing");
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

/** The `test` and `node20` job texts, split on the `node20` job key (`node20` comes last). */
function jobs(): { main: string; node20: string } {
  const parts = workflow().split(/^  node20:[ \t]*$/m);
  assert.equal(parts.length, 2, "expected exactly one node20 job");
  const [head = "", node20 = ""] = parts;
  const main = head.split(/^  test:[ \t]*$/m)[1];
  assert.ok(main, "expected a test job before the node20 job");
  return { main, node20 };
}

const runs = (job: string, command: string) =>
  assert.match(job, new RegExp(`^[ \\t]*(- )?(run:[ \\t]*)?${command.replaceAll(".", "\\.")}[ \\t]*$`, "m"), command);

test("ci workflow runs on push and pull_request, never pull_request_target", () => {
  const text = workflow();
  const on = text.match(/^on:.*\n(?:(?:[ \t].*)?\n)*/m)?.[0] ?? "";
  assert.match(on, /\bpush\b/);
  assert.match(on, /\bpull_request\b/);
  assert.doesNotMatch(text, /pull_request_target|workflow_run/);
});

test("ci workflow has read-only permissions, no secrets and no publish step", () => {
  const text = workflow();
  assert.match(text, /^permissions:\n  contents: read$/m);
  assert.equal(text.match(/permissions:/g)?.length, 1, "no job-level permission overrides");
  assert.doesNotMatch(text, /:[ \t]*write\b|write-all/);
  assert.doesNotMatch(text, /\bsecrets\b|github\.token|GITHUB_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|id-token/);
  assert.doesNotMatch(text, /\b(npm|pnpm|yarn) publish\b|gh release/);
});

test("ci workflow runs both jobs on all three OSes with fail-fast off", () => {
  for (const job of Object.values(jobs())) {
    for (const os of ["windows-latest", "macos-latest", "ubuntu-latest"]) assert.ok(job.includes(os), os);
    assert.match(job, /runs-on:[ \t]*\$\{\{[ \t]*matrix\.os[ \t]*\}\}/);
    assert.match(job, /fail-fast:[ \t]*false/);
  }
});

test("ci workflow pins checkout and setup-node to a major version, with npm cache", () => {
  for (const job of Object.values(jobs())) {
    assert.match(job, /uses:[ \t]*actions\/checkout@v\d+[ \t]*$/m);
    assert.match(job, /uses:[ \t]*actions\/setup-node@v\d+[ \t]*$/m);
  }
  for (const [, action] of workflow().matchAll(/uses:[ \t]*(\S+)/g)) {
    assert.match(action ?? "", /^actions\/(checkout|setup-node)@v\d+$/);
  }
  assert.match(jobs().main, /cache:[ \t]*['"]?npm\b/);
});

test("ci test job typechecks and tests on Node 22", () => {
  const { main } = jobs();
  assert.match(main, /node-version:[ \t]*['"]?22\b/);
  for (const command of ["npm ci", "npm run typecheck", "npm test"]) runs(main, command);
});

test("ci node20 job builds and smoke-runs the CLI on Node 20 without npm test", () => {
  const { node20 } = jobs();
  assert.match(node20, /node-version:[ \t]*['"]?20\b/);
  for (const command of ["npm ci", "npm run build", "node dist/cli.js --help", "node dist/cli.js --version"]) {
    runs(node20, command);
  }
  assert.ok(!node20.includes("npm test"), "node20 job must not run npm test");
});
