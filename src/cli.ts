#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync } from "node:fs";

const version = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;
  } catch {
    return "dev";
  }
})();

new Command()
  .name("session-xray")
  .description("X-ray your Claude Code session transcripts. Read-only.")
  .version(version)
  .parse();
