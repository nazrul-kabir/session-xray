interface Base {
  timestamp?: string;
  version?: string;
  sessionId?: string;
}

export type Rec = Base &
  (
    | {
        kind: "hook_success";
        command: string;
        hookEvent?: string;
        hookName?: string;
        content: string;
        stderr: string;
        exitCode?: number;
        durationMs?: number;
      }
    | { kind: "hook_additional_context"; content: string[]; hookName?: string; hookEvent?: string }
    | { kind: "stop_hook_summary"; hookCount: number; commands: string[]; hookErrors: unknown[]; preventedContinuation: boolean }
    | { kind: "compact_boundary"; trigger?: string; preTokens?: number; postTokens?: number; cumulativeDroppedTokens?: number }
    | { kind: "compact_summary"; text: string }
    | { kind: "skill_listing"; content: string; skillCount?: number; isInitial?: boolean; names: string[]; digests: unknown[] }
    | { kind: "invoked_skills"; skills: { name: string; path: string; content: string }[] }
    | { kind: "assistant"; messageId: string; requestId?: string; model?: string; usage?: Record<string, unknown> }
    | { kind: "cost_state"; totalCostUSD: number; modelCosts: Record<string, number> }
  );

export interface ParsedFile {
  file: string;
  records: Rec[];
  lines: number;
  bad: number;
  unknown: Record<string, Record<string, number>>;
}

export function decode(raw: Record<string, unknown>): Rec | null {
  throw new Error("not implemented");
}

export async function parseFile(file: string): Promise<ParsedFile> {
  throw new Error("not implemented");
}
