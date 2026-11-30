import { basename, dirname, join } from "node:path";
import { findSubagents, referencedSize, type Transcript } from "../discover.js";
import { readJsonl } from "./jsonl.js";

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
        outputPath?: string;
        outputSize?: number;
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
  // Set on a subagent transcript: the file of the session it belongs to.
  parent?: string;
  records: Rec[];
  lines: number;
  bad: number;
  duplicates: number;
  unknown: Record<string, Record<string, number>>;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown) => arr(v).filter((s) => typeof s === "string");

export function decode(raw: Record<string, unknown>): Rec | null {
  const base: Base = { timestamp: str(raw.timestamp), version: str(raw.version), sessionId: str(raw.sessionId) };
  const message = obj(raw.message);

  switch (raw.type) {
    case "attachment":
      return decodeAttachment(obj(raw.attachment), base);
    case "system":
      if (raw.subtype === "stop_hook_summary") {
        const hookCount = num(raw.hookCount);
        if (hookCount === undefined) return null;
        return {
          ...base,
          kind: "stop_hook_summary",
          hookCount,
          commands: strs(arr(raw.hookInfos).map((info) => obj(info).command)),
          hookErrors: arr(raw.hookErrors),
          preventedContinuation: raw.preventedContinuation === true,
        };
      }
      if (raw.subtype === "compact_boundary") {
        const meta = raw.compactMetadata;
        if (!isObj(meta)) return null;
        return {
          ...base,
          kind: "compact_boundary",
          trigger: str(meta.trigger),
          preTokens: num(meta.preTokens),
          postTokens: num(meta.postTokens),
          cumulativeDroppedTokens: num(meta.cumulativeDroppedTokens),
        };
      }
      return null;
    case "user": {
      if (raw.isCompactSummary !== true) return null;
      const blocks = arr(message.content).map(obj).filter((block) => block.type === "text");
      const text = str(message.content) ?? strs(blocks.map((block) => block.text)).join("\n");
      return { ...base, kind: "compact_summary", text };
    }
    case "assistant": {
      const messageId = str(message.id);
      if (messageId === undefined) return null;
      return {
        ...base,
        kind: "assistant",
        messageId,
        requestId: str(raw.requestId),
        model: str(message.model),
        usage: isObj(message.usage) ? message.usage : undefined,
      };
    }
    case "cost-state": {
      const totalCostUSD = num(raw.totalCostUSD);
      if (totalCostUSD === undefined) return null;
      const costs = Object.entries(obj(raw.modelUsage)).flatMap(([model, usage]) => {
        const cost = num(obj(usage).costUSD);
        return cost === undefined ? [] : [[model, cost] as const];
      });
      return { ...base, kind: "cost_state", totalCostUSD, modelCosts: Object.fromEntries(costs) };
    }
    default:
      return null;
  }
}

function decodeAttachment(a: Obj, base: Base): Rec | null {
  switch (a.type) {
    case "hook_success": {
      const command = str(a.command);
      if (command === undefined) return null;
      return {
        ...base,
        kind: "hook_success",
        command,
        hookEvent: str(a.hookEvent),
        hookName: str(a.hookName),
        content: str(a.content) ?? str(a.stdout) ?? "",
        stderr: str(a.stderr) ?? "",
        exitCode: num(a.exitCode),
        durationMs: num(a.durationMs),
        // Unverified for hooks: the name is borrowed from toolUseResult.persistedOutputPath (no capped hook sample).
        outputPath: str(a.persistedOutputPath),
      };
    }
    case "hook_additional_context":
      if (!Array.isArray(a.content)) return null;
      return {
        ...base,
        kind: "hook_additional_context",
        content: strs(a.content),
        hookName: str(a.hookName),
        hookEvent: str(a.hookEvent),
      };
    case "skill_listing": {
      const content = str(a.content);
      if (content === undefined) return null;
      return {
        ...base,
        kind: "skill_listing",
        content,
        skillCount: num(a.skillCount),
        isInitial: bool(a.isInitial),
        names: strs(a.names),
        digests: arr(a.digests),
      };
    }
    case "invoked_skills":
      if (!Array.isArray(a.skills)) return null;
      return {
        ...base,
        kind: "invoked_skills",
        skills: a.skills.map(obj).flatMap((skill) => {
          const name = str(skill.name);
          const path = str(skill.path);
          const content = str(skill.content);
          return name === undefined || path === undefined || content === undefined ? [] : [{ name, path, content }];
        }),
      };
    default:
      return null;
  }
}

export function dedupeAssistant(records: Rec[]): { records: Rec[]; duplicates: number } {
  const seen = new Set<string>();
  const kept = records.filter((r) => r.kind !== "assistant" || (!seen.has(r.messageId) && seen.add(r.messageId)));
  return { records: kept, duplicates: records.length - kept.length };
}

function unknownKey(raw: Obj): string {
  const type = str(raw.type) ?? "?";
  const sub = str(type === "attachment" ? obj(raw.attachment).type : raw.subtype);
  return sub === undefined ? type : `${type}:${sub}`;
}

export async function parseFile(file: string, sessionDir = join(dirname(file), basename(file, ".jsonl"))): Promise<ParsedFile> {
  const stats = { lines: 0, bad: 0 };
  const records: Rec[] = [];
  // Maps, because the keys come from the file and could be "__proto__" or "constructor".
  const unknown = new Map<string, Map<string, number>>();
  for await (const raw of readJsonl(file, stats)) {
    const record = decode(raw);
    if (record) {
      if (record.kind === "hook_success" && record.outputPath !== undefined) {
        record.outputSize = referencedSize(sessionDir, record.outputPath);
      }
      records.push(record);
      continue;
    }
    const key = unknownKey(raw);
    const version = str(raw.version) ?? "none";
    const versions = unknown.get(key) ?? new Map<string, number>();
    unknown.set(key, versions.set(version, (versions.get(version) ?? 0) + 1));
  }
  return {
    file,
    ...dedupeAssistant(records),
    ...stats,
    unknown: Object.fromEntries([...unknown].map(([key, versions]) => [key, Object.fromEntries(versions)])),
  };
}

// Each parent is followed by its subagents. For an unreadable subagent, t is the parent.
export async function parseTranscripts(list: Transcript[], onSkip: (t: Transcript, code: string, subagent: boolean) => void): Promise<ParsedFile[]> {
  const parsed: ParsedFile[] = [];
  const skip = (t: Transcript, error: unknown, subagent: boolean) => {
    // Only a plain code goes on: the message holds the file path.
    const code = (error as NodeJS.ErrnoException).code;
    onSkip(t, code !== undefined && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "error", subagent);
  };
  // One at a time, so a large history does not open every file at once.
  for (const t of list) {
    try {
      parsed.push(await parseFile(t.file));
    } catch (error) {
      skip(t, error, false);
      continue;
    }
    for (const file of findSubagents(t)) {
      try {
        // A subagent's referenced output files are in its parent's session dir.
        parsed.push({ ...(await parseFile(file, join(dirname(t.file), t.sessionId))), parent: t.file });
      } catch (error) {
        skip(t, error, true);
      }
    }
  }
  return parsed;
}
