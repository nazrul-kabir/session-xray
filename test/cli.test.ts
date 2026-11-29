import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkgPath = join(root, "package.json");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: root, encoding: "utf8" });

test("package.json has the required shape", () => {
  assert.equal(existsSync(pkgPath), true);
  const pkg = readJson(pkgPath);

  assert.equal(pkg.name, "session-xray");
  assert.equal(pkg.version, "0.0.0");
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.bin, { "session-xray": "dist/cli.js" });
  assert.deepEqual(pkg.files, ["dist", "README.md", "LICENSE"]);
  assert.equal(pkg.engines?.node, ">=20");
  assert.equal(pkg.license, "MIT");

  assert.equal(pkg.scripts?.build, "tsc -p .");
  assert.equal(pkg.scripts?.typecheck, "tsc -p . --noEmit");
  assert.equal(pkg.scripts?.test, 'node --import tsx --test "test/**/*.test.ts"');
  assert.equal(pkg.scripts?.dev, "tsx src/cli.ts");

  assert.deepEqual(pkg.dependencies, { commander: "^15.0.0" });
  assert.equal(pkg.devDependencies?.typescript, "^7.0.2");
  assert.equal(pkg.devDependencies?.tsx, "^4.23.15");
  assert.equal(pkg.devDependencies?.["@types/node"], "^26.6.6");
  assert.doesNotMatch(JSON.stringify(pkg), /vitest|yaml|zod|picocolors/);
});

test("tsconfig.json matches the hook-xray scaffold", () => {
  const path = join(root, "tsconfig.json");
  assert.equal(existsSync(path), true);
  assert.deepEqual(readJson(path), {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      outDir: "dist",
      rootDir: "src",
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      types: ["node"],
      declaration: false,
      sourceMap: false,
    },
    include: ["src"],
  });
});

test("package-lock.json exists", () => {
  assert.equal(existsSync(join(root, "package-lock.json")), true);
});

test("--version prints the package.json version", () => {
  const res = cli("--version");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), readJson(pkgPath).version);
});

test("--help mentions session-xray", () => {
  const res = cli("--help");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /session-xray/);
});
