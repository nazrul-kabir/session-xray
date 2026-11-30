import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export interface JsonlStats {
  lines: number;
  bad: number;
}

export async function* readJsonl(file: string, stats: JsonlStats): AsyncGenerator<Record<string, unknown>> {
  const input = createReadStream(file, "utf8");
  // readline does not reliably forward stream errors to its iterator on all supported Node versions.
  let failure: Error | undefined;
  const lines = createInterface({ input, crlfDelay: Infinity });
  input.once("error", (error) => {
    failure = error;
    lines.close();
  });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      stats.lines++;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        // value stays undefined, counted as bad below
      }
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        yield value as Record<string, unknown>;
      } else {
        stats.bad++;
      }
    }
    if (failure) throw failure;
  } finally {
    input.destroy();
  }
}
