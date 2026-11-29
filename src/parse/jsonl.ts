export interface JsonlStats {
  lines: number;
  bad: number;
}

export async function* readJsonl(file: string, stats: JsonlStats): AsyncGenerator<Record<string, unknown>> {
  throw new Error("not implemented");
}
