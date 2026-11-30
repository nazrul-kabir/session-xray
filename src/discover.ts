export interface Transcript {
  file: string;
  project: string;
  sessionId: string;
  size: number;
  mtimeMs: number;
}

export function findTranscripts(env?: { home?: string; configDir?: string }): Transcript[] {
  throw new Error("not implemented");
}
