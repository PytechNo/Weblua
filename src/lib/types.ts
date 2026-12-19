export const runtimeFlavors = ["lua51", "lua52", "lua53", "lua54", "lua55", "luau"] as const;

export type RuntimeFlavor = (typeof runtimeFlavors)[number];

export interface SnippetPayload {
  code: string;
  flavor: RuntimeFlavor;
}

/** Source-only data that can safely be put in a share link or project export. */
export interface ProjectPayload {
  flavor: RuntimeFlavor;
  /** Normalized relative POSIX path of the file to execute. */
  entry: string;
  /** Normalized relative POSIX paths mapped to source text. */
  files: Record<string, string>;
}

/** Browser-local state. Only `project` is suitable for sharing or export. */
export interface Workspace {
  project: ProjectPayload;
  activeFile: string;
  stdin: string;
  activeProjectId?: string;
}

export type OutputKind = "stdout" | "stderr" | "system";

export interface OutputChunk {
  kind: OutputKind;
  text: string;
}

export interface LegacyRunRequest extends SnippetPayload {
  id: string;
  mode?: "run" | "check";
  /** Wall-clock budget for execution. Defaults to DEFAULT_RUN_TIMEOUT_MS. */
  timeoutMs?: number;
}

export interface ProjectRunRequest {
  gradeLesson?: boolean;
  id: string;
  project: ProjectPayload;
  /** Immutable preset input captured when the run/check begins. */
  stdin?: string;
  /** File whose editor diagnostics should be surfaced first. */
  activeFile?: string;
  mode?: "run" | "check";
  /** Wall-clock budget for execution. Defaults to DEFAULT_RUN_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * The legacy shape is kept while callers migrate to project-based execution.
 * Workers should normalize either shape at their boundary.
 */
export type RunRequest = LegacyRunRequest | ProjectRunRequest;

/** "stopped" is a run the user ended; "timeout" is one the budget ended. */
export type RunStatus = "ok" | "error" | "timeout" | "stopped";

/** Default execution budget. Long-run mode trades it for the extended one. */
export const DEFAULT_RUN_TIMEOUT_MS = 5000;
export const EXTENDED_RUN_TIMEOUT_MS = 30000;

/**
 * Messages a run worker posts before its final result.
 *
 * "started" fires once the runtime is loaded and user code is about to
 * execute, so wasm boot time is not charged to the execution budget. "chunk"
 * forwards batches of output during execution. The page can keep those
 * batches even if the worker is terminated on Stop or timeout.
 *
 * Only runs emit progress; checks post a single result.
 */
export type RunProgress =
  | { type: "started"; id: string }
  | { type: "chunk"; id: string; chunks: OutputChunk[] };

export type WorkerMessage = RunProgress | RunResult | CheckResult;

export function isRunProgress(message: WorkerMessage): message is RunProgress {
  return "type" in message;
}

export interface Diagnostic {
  /** 1-based source line the compiler reported. */
  line: number;
  message: string;
  severity: "error" | "warning";
  /** Normalized project path, when the diagnostic comes from a project file. */
  file?: string;
  /** Compatibility alias for consumers that historically used this name. */
  filename?: string;
  /**
   * 1-based UTF-16 column range, when the reporter knows one. Compile errors
   * from the runtimes only name a line; the Luau analyzer names a span.
   */
  column?: number;
  endLine?: number;
  endColumn?: number;
  /** What produced it. Absent means the runtime's own compiler. */
  source?: "compile" | "type" | "lint";
  /** Analyzer error code or lint name, e.g. "1000" or "LocalUnused". */
  code?: string;
}

export interface CheckResult {
  id: string;
  flavor: RuntimeFlavor;
  durationMs: number;
  diagnostics: Diagnostic[];
  /**
   * Whether the Luau analyzer contributed. False when it was off, still
   * loading, or failed, so the diagnostics are compile errors only.
   */
  typeChecked?: boolean;
}

export interface RunResult {
  /** Emitted by the lesson's appended checks, independently of stdout. */
  passedChecks?: number;
  /** The worker already delivered this prefix through progress messages. */
  streamedCount?: number;
  id: string;
  status: RunStatus;
  flavor: RuntimeFlavor;
  durationMs: number;
  chunks: OutputChunk[];
}

/**
 * Default Luau type-checking mode for files without a `--!strict`,
 * `--!nonstrict`, or `--!nocheck` hot comment. "off" skips the analyzer
 * entirely, leaving compile errors only.
 */
export type LuauTypeMode = "strict" | "nonstrict" | "off";

/** Zero-based line and UTF-16 column, the analyzer's own convention. */
export interface SourcePosition {
  line: number;
  column: number;
}

export type LuauCompletionKind =
  | "property"
  | "binding"
  | "keyword"
  | "string"
  | "type"
  | "module"
  | "generatedFunction"
  | "requirePath"
  | "hotComment";

export interface LuauCompletionEntry {
  label: string;
  kind: LuauCompletionKind;
  /** Rendered type, when the entry has one. */
  type?: string;
  insertText?: string;
  /** Whether accepting it should add a call: "cursorInside" for `f(|)`. */
  parentheses: "none" | "cursorAfter" | "cursorInside";
  deprecated: boolean;
  /** Matches the type expected at the cursor. */
  typeMatch: boolean;
  /** Reached with `.` but meant for `:` (or the reverse). */
  wrongIndexType: boolean;
  /** A method typed after `.` that should be called with `:`. */
  replaceDotWithColon: boolean;
}

export interface LuauInspection {
  name?: string;
  type: string;
}

interface AnalysisRequestBase {
  id: string;
  project: ProjectPayload;
  mode: Exclude<LuauTypeMode, "off">;
}

export type AnalysisRequest =
  | { id: string; type: "init" }
  | (AnalysisRequestBase & { type: "check"; files: string[] })
  | (AnalysisRequestBase & { type: "complete"; file: string; position: SourcePosition })
  | (AnalysisRequestBase & { type: "inspect"; file: string; position: SourcePosition });

export interface AnalysisResults {
  init: true;
  check: Diagnostic[];
  complete: LuauCompletionEntry[];
  inspect: LuauInspection | null;
}

export type AnalysisResponse =
  | { id: string; ok: true; result: AnalysisResults[keyof AnalysisResults] }
  | { id: string; ok: false; error: string };

/** Luau's -O and -g levels. */
export type CompilerLevel = 0 | 1 | 2;

/** What the bytecode view asks the Luau compiler for. */
export interface BytecodeOptions {
  /** A `--!optimize` hot comment at the top of the file overrides this. */
  optimizationLevel: CompilerLevel;
  /** 0 keeps nothing, 1 line numbers and function names, 2 also local names. */
  debugLevel: CompilerLevel;
  /** Print each source line above the instructions compiled from it. */
  source: boolean;
}

export type BytecodeResult =
  | { ok: true; listing: string; compiler: string }
  | { ok: false; message: string };

export interface BytecodeRequest {
  id: string;
  source: string;
  options: BytecodeOptions;
}

/** `result` is null when the compiler itself failed to load. */
export interface BytecodeResponse {
  id: string;
  result: BytecodeResult | null;
}

export interface ExampleSnippet extends SnippetPayload {
  id: string;
  title: string;
  /** A lesson exercise's checks: hidden code a lesson embed appends to the file when it runs. */
  checks?: string;
}

export interface ExampleProject {
  id: string;
  title: string;
  project: ProjectPayload;
  /** Optional preset input loaded with the example. */
  stdin?: string;
}

export type PlaygroundExample = ExampleSnippet | ExampleProject;
