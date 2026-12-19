import type { LuaFactory } from "wasmoon";
import { parseCompileError } from "../lib/diagnostics";
import { buildModuleAliases, type LuaurcAliases, readLuaurcAliases } from "../lib/moduleAliases";
import { isSourcePath } from "../lib/project";
import { DEFAULT_RUN_TIMEOUT_MS } from "../lib/types";
import type {
  CheckResult,
  Diagnostic,
  OutputChunk,
  ProjectPayload,
  RunRequest,
  RunResult,
  RuntimeFlavor
} from "../lib/types";

export { buildModuleAliases, isInitModule } from "../lib/moduleAliases";

const LUA_OK = 0;
const LUA_MEMORY_LIMIT = 32 * 1024 * 1024;

/** Runtimes served by the statically compiled `lua-wasm-bindings` glue. */
export type StaticLuaFlavor = "lua51" | "lua52" | "lua53" | "lua55";

export interface NormalizedRequest {
  grade?: (count: number) => void;
  id: string;
  mode: "run" | "check";
  project: ProjectPayload;
  stdin: string;
  activeFile?: string;
  /** Wall-clock budget the host will enforce by terminating this worker. */
  timeoutMs: number;
}

export interface StaticLuaGlue {
  ready?: Promise<unknown>;
  cwrap(
    name: string,
    returnType: "number" | "string" | null,
    argTypes?: Array<"number" | "string">
  ): (...args: Array<number | string>) => unknown;
}

export interface StaticLuaRuntime {
  newState(): number;
  openLibs(state: number): void;
  loadString(state: number, source: string): number;
  pcall(state: number, nargs: number, nresults: number, errfunc: number): number;
  toString(state: number, index: number): string;
  close(state: number): void;
}

/**
 * A glue factory paired with its already-loaded WebAssembly binary. Locating
 * those bytes is the only part of execution that differs between the browser
 * worker (Vite asset URLs plus `fetch`) and any other host.
 */
export interface StaticLuaAssets {
  factory: (options: Record<string, unknown>) => StaticLuaGlue;
  wasmBinary: ArrayBuffer;
}

export interface StaticLuaIo {
  stdin?: () => number | null | undefined;
  stdout?: (byte: number) => void;
  stderr?: (byte: number) => void;
  print?: (value: unknown) => void;
  printErr?: (value: unknown) => void;
}

export type LuauModule = typeof import("../lib/luauWebAsyncify");

/** Everything execution needs from its host in order to reach a wasm build. */
export interface RuntimeDependencies {
  scheduler?: { now: () => number; sleep: (seconds: number) => Promise<void> };
  lua54Factory: LuaFactory;
  loadStaticLuaAssets(flavor: StaticLuaFlavor): Promise<StaticLuaAssets>;
  /** Defaults to the isolated Asyncify Luau bridge. */
  loadLuauModule?: () => Promise<LuauModule>;
}

export type OutputPush = (kind: OutputChunk["kind"], values: unknown[]) => void;

/**
 * Optional host hooks for a run in flight. A host that terminates a worker on
 * a deadline needs both: "executing" tells it when to start counting, and
 * "chunk" gives it output worth keeping when it does terminate.
 */
export interface RunObserver {
  /** Called once the wasm runtime is up and user code is about to execute. */
  executing?(): void;
  /** Called synchronously as output is produced, before user code resumes. */
  chunk?(chunks: OutputChunk[]): void;
}

/**
 * The engine-level budget, kept short of the host deadline so the runtime
 * raises its own error -- which names a line -- before the worker is killed.
 */
export function engineTimeout(timeoutMs: number): number {
  return Math.max(500, timeoutMs - 500);
}

/**
 * Runs or checks one request and resolves to the message a worker posts back.
 * Failures become results rather than exceptions so a request always answers.
 */
export function processRequest(
  request: RunRequest,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<RunResult | CheckResult> {
  return request.mode === "check" ? handleCheck(request, deps) : handleRun(request, deps, observer);
}

export async function handleCheck(
  request: RunRequest,
  deps: RuntimeDependencies
): Promise<CheckResult> {
  const startedAt = performance.now();
  const fallbackFlavor = requestFlavor(request);
  let flavor = fallbackFlavor;
  let diagnostics: Diagnostic[] = [];

  try {
    const normalized = normalizeRequest(request);
    flavor = normalized.project.flavor;
    diagnostics = await checkProject(normalized.project, deps);
  } catch (error) {
    diagnostics = [diagnosticFromError(normalizeError(error))];
  }

  return {
    id: request.id,
    flavor,
    durationMs: performance.now() - startedAt,
    diagnostics
  };
}

export async function handleRun(
  request: RunRequest,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<RunResult> {
  const startedAt = performance.now();
  const chunks: OutputChunk[] = [];
  let flavor = requestFlavor(request);
  let project: ProjectPayload | undefined;

  const push: OutputPush = (kind, values) => {
    const chunk = { kind, text: values.map(formatValue).join("\t") };
    chunks.push(chunk);
    // A timer in this worker cannot fire during a synchronous Lua loop.
    // Transfer output before returning to user code; the host batches renders.
    observer?.chunk?.([chunk]);
  };

  try {
    const normalized = normalizeRequest(request);
    project = normalized.project;
    flavor = project.flavor;
    let passedChecks: number | undefined;
    if ("project" in request && request.gradeLesson) normalized.grade = (count) => { passedChecks = count; };
    await runProject(normalized, push, deps, observer);

    return {
      id: request.id,
      flavor,
      status: "ok",
      ...(passedChecks === undefined ? {} : { passedChecks }),
      durationMs: performance.now() - startedAt,
      chunks: chunks.length ? chunks : [{ kind: "system", text: "Finished with no output." }]
    };
  } catch (error) {
    const rawError = project ? normalizeProjectError(normalizeError(error), project) : normalizeError(error);
    return {
      id: request.id,
      flavor,
      status: "error",
      durationMs: performance.now() - startedAt,
      chunks: [
        ...chunks,
        {
          kind: "stderr",
          text: rawError
        }
      ]
    };
  }
}

export function normalizeRequest(request: RunRequest): NormalizedRequest {
  const timeoutMs = normalizeTimeout(request.timeoutMs);

  if ("project" in request) {
    return {
      id: request.id,
      mode: request.mode ?? "run",
      project: validateProject(request.project),
      stdin: typeof request.stdin === "string" ? request.stdin : "",
      activeFile: request.activeFile,
      timeoutMs
    };
  }

  const flavor = request.flavor;
  const entry = flavor === "luau" ? "main.luau" : "main.lua";
  return {
    id: request.id,
    mode: request.mode ?? "run",
    project: {
      flavor,
      entry,
      files: { [entry]: request.code }
    },
    stdin: "",
    timeoutMs
  };
}

/** A missing or nonsensical budget falls back to the default rather than
 * leaving a runtime with no engine-level timeout at all. */
function normalizeTimeout(timeoutMs: unknown): number {
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_RUN_TIMEOUT_MS;
}

export function requestFlavor(request: RunRequest): RuntimeFlavor {
  return "project" in request ? request.project.flavor : request.flavor;
}

export function validateProject(project: ProjectPayload): ProjectPayload {
  if (!isRuntimeFlavor(project.flavor)) {
    throw new Error("Unsupported Lua runtime.");
  }

  if (!project.files || typeof project.files !== "object" || Array.isArray(project.files)) {
    throw new Error("Project files must be a path-to-source map.");
  }

  if (!isProjectPath(project.entry)) {
    throw new Error("The project entry must be a normalized relative POSIX path.");
  }

  const files: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [path, source] of Object.entries(project.files).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isProjectPath(path)) {
      throw new Error(`Invalid project path: ${String(path)}`);
    }
    if (seen.has(path)) {
      throw new Error(`Duplicate project path: ${path}`);
    }
    if (typeof source !== "string") {
      throw new Error(`Project file ${path} must contain text source.`);
    }
    if (source.includes("\0")) {
      throw new Error(`Project file ${path} contains a null byte.`);
    }

    seen.add(path);
    files[path] = source;
  }

  if (!Object.hasOwn(files, project.entry)) {
    throw new Error(`The entry file ${project.entry} does not exist.`);
  }
  if (!isSourcePath(project.entry)) {
    throw new Error(`The entry file ${project.entry} is not a .lua or .luau file.`);
  }

  return {
    flavor: project.flavor,
    entry: project.entry,
    files
  };
}

export function isRuntimeFlavor(flavor: unknown): flavor is RuntimeFlavor {
  return (
    flavor === "lua51" ||
    flavor === "lua52" ||
    flavor === "lua53" ||
    flavor === "lua54" ||
    flavor === "lua55" ||
    flavor === "luau"
  );
}

export function isStaticLuaFlavor(flavor: unknown): flavor is StaticLuaFlavor {
  return flavor === "lua51" || flavor === "lua52" || flavor === "lua53" || flavor === "lua55";
}

export function isProjectPath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }

  return path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

export async function checkProject(
  project: ProjectPayload,
  deps: RuntimeDependencies
): Promise<Diagnostic[]> {
  switch (project.flavor) {
    case "lua54":
      return checkLua54(project, deps);
    case "luau":
      return checkLuau(project, deps);
    case "lua51":
    case "lua52":
    case "lua53":
    case "lua55":
      return checkStaticLua(project, deps);
  }
}

export async function runProject(
  request: NormalizedRequest,
  push: OutputPush,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<void> {
  switch (request.project.flavor) {
    case "lua54":
      return runLua54(request, push, deps, observer);
    case "luau":
      return runLuau(request, push, deps, observer);
    case "lua51":
    case "lua52":
    case "lua53":
    case "lua55":
      return runStaticLua(request, push, deps, observer);
  }
}

async function checkLua54(project: ProjectPayload, deps: RuntimeDependencies): Promise<Diagnostic[]> {
  const engine = await deps.lua54Factory.createEngine();
  const diagnostics: Diagnostic[] = [];

  try {
    for (const [path, source] of sourceEntries(project)) {
      try {
        engine.global.loadString(source, path);
      } catch (error) {
        diagnostics.push(diagnosticFromError(normalizeProjectError(normalizeError(error), project), path, project));
      }
    }
    return diagnostics;
  } finally {
    engine.global.close();
  }
}

async function runLua54(
  request: NormalizedRequest,
  push: OutputPush,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<void> {
  const engine = await deps.lua54Factory.createEngine({
    functionTimeout: engineTimeout(request.timeoutMs),
    traceAllocations: true
  });
  const reader = createStdinReader(request.stdin);
  const stdout = createTextSink("stdout", push);
  const stderr = createTextSink("stderr", push);
  const root = `/weblua/${safeVirtualDirectory(request.id)}`;

  try {
    engine.global.setMemoryMax(LUA_MEMORY_LIMIT);
    engine.global.set("warn", (...args: unknown[]) => {
      stderr.write(`${args.map(formatValue).join("\t")}\n`);
    });
    engine.global.set("__weblua_read", (format?: unknown) => reader.read(format));
    engine.global.set("__weblua_write_stdout", (value: unknown) => {
      stdout.write(formatValue(value));
    });
    engine.global.set("__weblua_write_stderr", (value: unknown) => {
      stderr.write(formatValue(value));
    });
    engine.global.set("__weblua_flush_stdout", stdout.flush);
    engine.global.set("__weblua_flush_stderr", stderr.flush);

    // The mounted root is unique to this request. A run worker is normally
    // short-lived, and this additionally keeps a reused worker from observing
    // source files mounted by an earlier run.
    for (const [path, source] of projectEntries(request.project)) {
      await deps.lua54Factory.mountFile(`${root}/${path}`, source);
    }
    // Run from the project folder, as `lua main.lua` would: chunk names, and so
    // error messages and tracebacks, name project paths, never the mount root.
    (await deps.lua54Factory.getLuaModule()).module.FS.chdir(root);

    observer?.executing?.();
    await engine.doString(buildLua54Bootstrap());
    await engine.doFile(request.project.entry);
  } finally {
    stdout.flush();
    stderr.flush();
    engine.global.close();
  }
}

export function buildLua54Bootstrap(): string {
  return `
    -- Relative to the project folder, which runLua54 makes the working directory.
    package.path = "?.lua;?/init.lua;" .. package.path
    io.read = function(format)
      return __weblua_read(format)
    end

    -- Wasmoon leaves the real Lua stdout/stderr handles connected to the
    -- worker's Emscripten console instead of the result stream. Patch the
    -- shared file methods while retaining the userdata themselves, so
    -- io.type, equality, return values, and writes to ordinary files keep
    -- their native behavior.
    local __weblua_stdout = io.stdout
    local __weblua_stderr = io.stderr
    local __weblua_file_methods = getmetatable(__weblua_stdout).__index
    local __weblua_original_write = __weblua_file_methods.write
    local __weblua_original_flush = __weblua_file_methods.flush
    local __weblua_io_type = io.type
    local __weblua_error = error
    local __weblua_select = select
    local __weblua_type = type
    local __weblua_tostring = tostring
    local __weblua_concat = table.concat

    -- Stringify in Lua, as the real print does: values crossing to JavaScript
    -- become JS values, which loses 1.0 vs 1, -0.0, inf, and table addresses.
    print = function(...)
      local parts = {}
      for index = 1, __weblua_select("#", ...) do
        parts[index] = __weblua_tostring((__weblua_select(index, ...)))
      end
      __weblua_write_stdout(__weblua_concat(parts, "\\t") .. "\\n")
    end

    __weblua_file_methods.write = function(file, ...)
      local sink
      if file == __weblua_stdout and __weblua_io_type(file) == "file" then
        sink = __weblua_write_stdout
      elseif file == __weblua_stderr and __weblua_io_type(file) == "file" then
        sink = __weblua_write_stderr
      else
        return __weblua_original_write(file, ...)
      end

      for index = 1, __weblua_select("#", ...) do
        local value = __weblua_select(index, ...)
        local valueType = __weblua_type(value)
        if valueType ~= "string" and valueType ~= "number" then
          __weblua_error(
            "bad argument #" .. index .. " to 'write' (string expected, got " .. valueType .. ")",
            2
          )
        end
        sink(__weblua_tostring(value))
      end

      return file
    end

    __weblua_file_methods.flush = function(file)
      if file == __weblua_stdout and __weblua_io_type(file) == "file" then
        __weblua_flush_stdout()
        return true
      elseif file == __weblua_stderr and __weblua_io_type(file) == "file" then
        __weblua_flush_stderr()
        return true
      end
      return __weblua_original_flush(file)
    end

    io.write = function(...)
      return io.output():write(...)
    end

    io.flush = function()
      return io.output():flush()
    end

  `;
}

async function checkStaticLua(
  project: ProjectPayload,
  deps: RuntimeDependencies
): Promise<Diagnostic[]> {
  const runtime = await createStaticLuaRuntime(project.flavor, deps);
  const diagnostics: Diagnostic[] = [];

  try {
    for (const [path, source] of sourceEntries(project)) {
      const error = executeStaticLua(runtime, buildStaticCompileScript(source, path));
      if (error) {
        diagnostics.push(diagnosticFromError(normalizeProjectError(error, project), path, project));
      }
    }
  } finally {
    // Static glue owns no long-lived state outside the Lua states that
    // executeStaticLua closes. Let the worker and module GC reclaim it.
  }

  return diagnostics;
}

async function runStaticLua(
  request: NormalizedRequest,
  push: OutputPush,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<void> {
  const reader = createByteReader(request.stdin);
  const stdout = createByteSink("stdout", push);
  const stderr = createByteSink("stderr", push);
  const runtime = await createStaticLuaRuntime(request.project.flavor, deps, {
    stdin: reader.read,
    stdout: stdout.write,
    stderr: stderr.write,
    print: (value) => push("stdout", [value]),
    printErr: (value) => push("stderr", [value])
  });

  try {
    observer?.executing?.();
    const error = executeStaticLua(runtime, buildStaticProjectBootstrap(request.project));
    if (error) {
      throw new Error(normalizeProjectError(error, request.project));
    }
  } finally {
    stdout.flush();
    stderr.flush();
  }
}

export function buildStaticCompileScript(source: string, filename: string): string {
  const sourceLiteral = luaLongString(source);
  const filenameLiteral = luaLongString(filename);
  return `
    local __weblua_source = ${sourceLiteral}
    local __weblua_filename = ${filenameLiteral}
    local __weblua_chunk, __weblua_error
    if _VERSION == "Lua 5.1" then
      __weblua_chunk, __weblua_error = loadstring(__weblua_source, "@" .. __weblua_filename)
    else
      __weblua_chunk, __weblua_error = load(__weblua_source, "@" .. __weblua_filename, "t", _G)
    end
    if not __weblua_chunk then error(__weblua_error, 0) end
  `;
}

export function buildStaticProjectBootstrap(project: ProjectPayload): string {
  const sourceDefinitions = sourceEntries(project)
    .map(([path, source]) => `__weblua_sources[ ${luaLongString(path)} ] = ${luaLongString(source)}`)
    .join("\n");
  const preloadDefinitions = Object.entries(buildModuleAliases(project.files))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([alias, path]) =>
        `package.preload[ ${luaLongString(alias)} ] = __weblua_make_loader(${luaLongString(path)})`
    )
    .join("\n");

  return `
    local __weblua_sources = {}
    ${sourceDefinitions}

    package.path = "?.lua;?/init.lua;" .. package.path

    local function __weblua_compile(source, filename)
      local chunk, compileError
      if _VERSION == "Lua 5.1" then
        chunk, compileError = loadstring(source, "@" .. filename)
      else
        chunk, compileError = load(source, "@" .. filename, "t", _G)
      end
      if not chunk then error(compileError, 0) end
      return chunk
    end

    local function __weblua_make_loader(filename)
      return function(...)
        local chunk = __weblua_compile(__weblua_sources[filename], filename)
        return chunk(...)
      end
    end

    ${preloadDefinitions}

    local __weblua_entry = __weblua_compile(
      __weblua_sources[ ${luaLongString(project.entry)} ],
      ${luaLongString(project.entry)}
    )
    return __weblua_entry()
  `;
}

export async function createStaticLuaRuntime(
  flavor: RuntimeFlavor,
  deps: RuntimeDependencies,
  io: StaticLuaIo = {}
): Promise<StaticLuaRuntime> {
  if (!isStaticLuaFlavor(flavor)) {
    throw new Error(`${flavor} is not a statically compiled Lua runtime.`);
  }

  const { factory, wasmBinary } = await deps.loadStaticLuaAssets(flavor);
  const glue = factory({
    wasmBinary,
    stdin: io.stdin,
    stdout: io.stdout,
    stderr: io.stderr,
    print: io.print,
    printErr: io.printErr
  });
  await glue.ready;

  const wrap = (
    name: string,
    returnType: "number" | "string" | null,
    argTypes: Array<"number" | "string">
  ) => glue.cwrap(name, returnType, argTypes);
  const isLua51 = flavor === "lua51";
  const call = isLua51
    ? (wrap("lua_pcall", "number", ["number", "number", "number", "number"]) as StaticLuaRuntime["pcall"])
    : (wrap("lua_pcallk", "number", ["number", "number", "number", "number", "number", "number"]) as (...args: number[]) => number);

  // Lua 5.5 replaced `luaL_openlibs` with `luaL_openselectedlibs(L, load, preload)`
  // and no longer exports the old name. `~0` is the mask its headers use for
  // "load every standard library", which is what the earlier call did.
  const openLibs = openLibsFor(flavor, wrap);

  return {
    newState: wrap("luaL_newstate", "number", []) as StaticLuaRuntime["newState"],
    openLibs,
    loadString: wrap("luaL_loadstring", "number", ["number", "string"]) as StaticLuaRuntime["loadString"],
    pcall: isLua51
      ? call
      : (state, nargs, nresults, errfunc) =>
          call(state, nargs, nresults, errfunc, 0, 0) as unknown as number,
    toString: wrap("lua_tolstring", "string", ["number", "number", "number"]) as StaticLuaRuntime["toString"],
    close: wrap("lua_close", null, ["number"]) as StaticLuaRuntime["close"]
  };
}

/** Every standard library, as the mask `luaL_openlibs` used before 5.5 split it up. */
const LUA55_ALL_LIBS = ~0;

type CWrap = (
  name: string,
  returnType: "number" | "string" | null,
  argTypes: Array<"number" | "string">
) => (...args: Array<number | string>) => unknown;

function openLibsFor(flavor: StaticLuaFlavor, wrap: CWrap): StaticLuaRuntime["openLibs"] {
  if (flavor !== "lua55") {
    return wrap("luaL_openlibs", null, ["number"]) as StaticLuaRuntime["openLibs"];
  }

  const openSelected = wrap("luaL_openselectedlibs", null, ["number", "number", "number"]);
  return (state) => {
    openSelected(state, LUA55_ALL_LIBS, 0);
  };
}

/**
 * Normalizes a glue module's default/namespace export into a callable factory.
 * Hosts differ in whether the CommonJS interop wrapper is applied.
 */
export function asStaticLuaGlueFactory(
  module: unknown,
  flavor: StaticLuaFlavor
): (options: Record<string, unknown>) => StaticLuaGlue {
  const candidate =
    typeof module === "object" && module && "default" in module
      ? (module as { default: unknown }).default
      : module;
  if (typeof candidate !== "function") {
    throw new Error(`The ${flavor} WebAssembly loader is unavailable.`);
  }

  return candidate as (options: Record<string, unknown>) => StaticLuaGlue;
}

export function executeStaticLua(runtime: StaticLuaRuntime, source: string): string | null {
  const state = runtime.newState();
  if (!state) {
    throw new Error("The Lua runtime could not allocate a state.");
  }

  try {
    runtime.openLibs(state);
    let status = runtime.loadString(state, source);
    if (status === LUA_OK) {
      status = runtime.pcall(state, 0, 0, 0);
    }

    return status === LUA_OK ? null : runtime.toString(state, -1) || "Unknown Lua error.";
  } finally {
    runtime.close(state);
  }
}

async function checkLuau(project: ProjectPayload, deps: RuntimeDependencies): Promise<Diagnostic[]> {
  const { LuauState } = await resolveLuauModule(deps);
  const state = await LuauState.createAsync({});
  const diagnostics: Diagnostic[] = [];

  try {
    for (const [path, source] of sourceEntries(project)) {
      const loaded = state.loadstring(source, path, false);
      if (typeof loaded === "string") {
        diagnostics.push(diagnosticFromError(loaded, path, project));
      }
    }
    for (const { file, message } of readLuaurcAliases(project.files).errors) {
      diagnostics.push({ file, filename: file, line: 1, severity: "error", message: `${file} ${message}` });
    }
    return diagnostics;
  } finally {
    state.destroy();
  }
}

function resolveLuauModule(deps: RuntimeDependencies): Promise<LuauModule> {
  return (deps.loadLuauModule ?? loadLuauModule)();
}

export async function loadLuauModule(): Promise<LuauModule> {
  const globalRef = globalThis as Record<string, unknown>;

  if (typeof globalRef.window === "undefined") {
    globalRef.window = globalRef;
  }

  try {
    Object.defineProperty(globalRef, "WorkerGlobalScope", {
      configurable: true,
      value: undefined
    });
  } catch {
    // luau-web currently ships a browser build. If the shim is blocked, report a runtime error.
  }

  return import("../lib/luauWebAsyncify");
}

async function runLuau(
  request: NormalizedRequest,
  push: OutputPush,
  deps: RuntimeDependencies,
  observer?: RunObserver
): Promise<void> {
  const { LuauState } = await resolveLuauModule(deps);
  const state = await LuauState.createAsync({});
  const reader = createStdinReader(request.stdin);

  try {
    observer?.executing?.();
    const print = (...args: unknown[]) => push("stdout", args);
    const warn = (...args: unknown[]) => push("stderr", args);

    state.setOutputHandlers(print, warn, warn);
    // LUAU_PRINT_BOOTSTRAP defines print and warn over these.
    if (request.grade) state.env.set("__weblua_grade", request.grade, true);
    state.env.set("__weblua_print", print, true);
    state.env.set("__weblua_warn", warn, true);
    state.env.set("read", (format?: unknown) => reader.read(format), true);
    // Before any project file compiles: Luau resolves builtins like print when
    // a chunk loads, so a later override would not reach them.
    const printing = state.loadstring(LUAU_PRINT_BOOTSTRAP, "__weblua_print", true);
    await printing();

    // Compile every source file before executing the entry. The require
    // bootstrap below only talks to these Luau functions and Lua tables, not
    // to a JavaScript resolver on each module load.
    const luaurc = readLuaurcAliases(request.project.files);
    if (luaurc.errors.length > 0) {
      throw new Error(luaurc.errors.map(({ file, message }) => `${file} ${message}`).join("\n"));
    }
    const modules: Record<string, unknown> = {};
    for (const [path, source] of sourceEntries(request.project)) {
      // "@path" reads as "path:3:" in messages, as the Luau CLI prints them.
      // Only the lesson entry includes the hidden checks that define passed.
      const script = request.grade && path === request.project.entry ? source + "\n__weblua_grade(passed)" : source;
      const compiled = state.loadstring(script, `@${path}`, false);
      if (typeof compiled === "string") {
        throw new Error(compiled);
      }
      modules[path] = compiled;
    }

    state.env.set("__weblua_modules", modules, true);
    const aliasTables = state.loadstring(buildLuauAliasTables(request.project, luaurc.aliases), "__weblua_aliases", true);
    await aliasTables();
    // The task scheduler's only links to the host: a clock, and a sleep that
    // luau-web's Asyncify bridge awaits, so output keeps streaming while a
    // task waits.
    state.env.set("__weblua_clock", deps.scheduler?.now ?? (() => performance.now() / 1000), true);
    state.env.set("__weblua_sleep", deps.scheduler?.sleep ?? sleepSeconds, true);

    const bootstrap = state.loadstring(LUAU_REQUIRE_BOOTSTRAP, "__weblua_require", true);
    await bootstrap();
    const scheduler = state.loadstring(LUAU_TASK_BOOTSTRAP, "__weblua_task", true);
    await scheduler();

    // Executing the entry through require gives it the same cache and cycle
    // semantics as all other modules. The only JS-to-Luau call is this single
    // project start; nested module resolution remains inside the VM. The
    // scheduler runs the entry as its main thread, so top-level code can
    // task.wait, and returns once no task is left waiting.
    const entry = state.loadstring(
      `return __weblua_run(function() return require(${luaLongString(request.project.entry)}) end)`,
      request.project.entry,
      true
    );
    await entry();
  } finally {
    state.destroy();
  }
}

function sleepSeconds(seconds: unknown): Promise<void> {
  const milliseconds = Math.max(0, Number(seconds) || 0) * 1000;
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Luau's task library: spawn, defer, delay, wait, and cancel over coroutines.
 * Asyncify only lets Luau block on a promise, so the scheduling itself lives
 * here, in the VM. Waits are real time and last at least one 60 Hz frame, as
 * on Roblox, so `while true do task.wait() ... end` streams instead of flooding.
 * An error in the main thread fails the run; one in any other task is printed
 * and the rest keep running.
 */
export const LUAU_TASK_BOOTSTRAP = `
  local clock = __weblua_clock
  local sleep = __weblua_sleep
  local reportError = warn
  local coCreate = coroutine.create
  local coResume = coroutine.resume
  local coStatus = coroutine.status
  local coRunning = coroutine.running
  local coYield = coroutine.yield
  local coClose = coroutine.close
  local coIsYieldable = coroutine.isyieldable
  local typeOf = type
  local toNumber = tonumber
  local toString = tostring
  local raise = error
  local pack = table.pack
  local unpack = table.unpack
  local mathMax = math.max

  local FRAME = 1 / 60

  local deferred = {}
  local deferredHead = 1
  local deferredTail = 0
  local timers = {}
  local order = 0
  local mainThread = nil

  local function before(a, b)
    if a.wake ~= b.wake then return a.wake < b.wake end
    return a.order < b.order
  end

  local function pushTimer(item)
    local index = #timers + 1
    timers[index] = item
    while index > 1 do
      local parent = index // 2
      if not before(timers[index], timers[parent]) then break end
      timers[index], timers[parent] = timers[parent], timers[index]
      index = parent
    end
  end

  local function popTimer()
    local top = timers[1]
    local count = #timers
    timers[1] = timers[count]
    timers[count] = nil
    count -= 1
    local index = 1
    while true do
      local smallest = index
      local left = index * 2
      local right = left + 1
      if left <= count and before(timers[left], timers[smallest]) then smallest = left end
      if right <= count and before(timers[right], timers[smallest]) then smallest = right end
      if smallest == index then break end
      timers[index], timers[smallest] = timers[smallest], timers[index]
      index = smallest
    end
    return top
  end

  local function schedule(thread, seconds, args)
    order += 1
    pushTimer({ wake = clock() + mathMax(toNumber(seconds) or 0, FRAME), order = order, thread = thread, args = args })
  end

  -- A thread that finished or was cancelled since it was queued is skipped.
  local function resume(thread, args)
    if coStatus(thread) ~= "suspended" then return end
    local ok, err
    if args then
      ok, err = coResume(thread, unpack(args, 1, args.n))
    else
      ok, err = coResume(thread)
    end
    if not ok then
      if thread == mainThread then raise(err, 0) end
      reportError(toString(err))
    end
  end

  local function toThread(f, name)
    local kind = typeOf(f)
    if kind == "function" then return coCreate(f) end
    if kind == "thread" then return f end
    raise("task." .. name .. " expects a function or thread, got " .. kind, 3)
  end

  task = {}

  function task.spawn(f, ...)
    local thread = toThread(f, "spawn")
    resume(thread, pack(...))
    return thread
  end

  function task.defer(f, ...)
    local thread = toThread(f, "defer")
    deferredTail += 1
    deferred[deferredTail] = { thread = thread, args = pack(...) }
    return thread
  end

  function task.delay(seconds, f, ...)
    local thread = toThread(f, "delay")
    schedule(thread, seconds, pack(...))
    return thread
  end

  function task.wait(seconds)
    if not coIsYieldable() then
      raise("task.wait cannot yield here (inside a metamethod or C call)", 2)
    end
    local started = clock()
    schedule(coRunning(), seconds, nil)
    coYield()
    return clock() - started
  end

  function task.cancel(thread)
    if typeOf(thread) ~= "thread" then
      raise("task.cancel expects a thread, got " .. typeOf(thread), 2)
    end
    if thread == coRunning() then
      raise("task.cancel cannot cancel the running thread", 2)
    end
    if coStatus(thread) == "suspended" then coClose(thread) end
  end

  function __weblua_run(main)
    mainThread = coCreate(main)
    resume(mainThread, nil)
    while true do
      while deferredHead <= deferredTail do
        local item = deferred[deferredHead]
        deferred[deferredHead] = nil
        deferredHead += 1
        resume(item.thread, item.args)
      end
      if #timers == 0 then return end

      -- Host timers can fire a little early, so sleep again until the timer is due.
      local remaining = timers[1].wake - clock()
      while remaining > 0 do
        sleep(remaining)
        remaining = timers[1].wake - clock()
      end
      local due = popTimer()
      resume(due.thread, due.args)
    end
  end
`;

/**
 * print and warn stringify in Luau, as the real ones do: values crossing to
 * JavaScript become JS values, which loses -0, inf, and table addresses.
 */
export const LUAU_PRINT_BOOTSTRAP = `
  local hostPrint = __weblua_print
  local hostWarn = __weblua_warn
  local toString = tostring
  local select = select
  local tableConcat = table.concat

  local function joined(...)
    local parts = {}
    for index = 1, select("#", ...) do
      parts[index] = toString((select(index, ...)))
    end
    return tableConcat(parts, "\\t")
  end

  function print(...)
    hostPrint(joined(...))
  end

  function warn(...)
    hostWarn(joined(...))
  end
`;

export const LUAU_REQUIRE_BOOTSTRAP = `
  local moduleFunctions = __weblua_modules
  local moduleAliases = __weblua_module_aliases
  local luaurcAliases = __weblua_luaurc_aliases
  local moduleCache = {}
  local moduleLoading = {}
  local debugInfo = debug.info
  local typeOf = type
  local stringMatch = string.match
  local stringSub = string.sub
  local stringGsub = string.gsub
  local stringGmatch = string.gmatch
  local stringLower = string.lower
  local tableConcat = table.concat

  -- Every project file is compiled with "@" .. its path as the chunk name, which
  -- debug.info reports as the path. The nearest project frame on the stack
  -- is the module that called require, even through pcall or a local helper.
  local function requiringModule()
    for level = 3, 200 do
      local source = debugInfo(level, "s")
      if source == nil then return nil end
      local path = stringMatch(source, '^%[string "(.*)"%]$') or source
      if typeOf(moduleFunctions[path]) == "function" then return path end
    end
    return nil
  end

  -- Where a module sits in the require-by-string tree: its path without the
  -- extension, and for an init file, the folder it stands for.
  local function moduleLocation(path)
    local location = stringGsub(path, "%.luau?$", "")
    return (stringGsub(location, "/?init$", ""))
  end

  local function splitPath(path)
    local parts = {}
    for part in stringGmatch(path, "[^/]+") do parts[#parts + 1] = part end
    return parts
  end

  -- Follows rest's parts from the folder parts in base. Errors point at the
  -- require call, three frames above the resolver that calls this.
  local function walkPath(base, rest, name)
    for part in stringGmatch(rest, "[^/]+") do
      if part == ".." then
        if #base == 0 then
          error("module '" .. name .. "' reaches above the project root", 5)
        end
        base[#base] = nil
      elseif part ~= "." then
        base[#base + 1] = part
      end
    end
    return tableConcat(base, "/")
  end

  -- Resolves ./, ../, and @self requires against the calling module, per
  -- Luau's require-by-string rules: ./ is the caller's own folder (for an
  -- init file, the folder that contains its folder) and @self is the caller.
  local function resolveRelative(name, from)
    if from == nil then
      error("relative require of '" .. name .. "' must be called from a project module", 4)
    end

    local base = splitPath(moduleLocation(from))
    local rest
    if stringSub(name, 1, 6) == "@self/" then
      rest = stringSub(name, 7)
    else
      base[#base] = nil
      rest = name
    end
    return walkPath(base, rest, name)
  end

  local function folderOf(path)
    return stringMatch(path, "^(.*)/[^/]*$") or ""
  end

  -- Any other @alias comes from the nearest .luaurc in the caller's folder or
  -- above it, as in Luau's own resolver; the alias's path is already resolved.
  local function resolveAlias(name, from)
    local alias, rest = stringMatch(name, "^@([^/]+)/?(.*)$")
    local key = alias and stringLower(alias)
    local folder = from and folderOf(from) or ""
    while key do
      local defined = luaurcAliases[folder]
      local base = defined and defined[key]
      if base then return walkPath(splitPath(base), rest, name) end
      if folder == "" then break end
      folder = folderOf(folder)
    end
    error("unknown require alias '" .. (alias and "@" .. alias or name) .. "'; define it in a .luaurc file, or use ./, ../, or @self paths", 4)
  end

  -- Relative paths name files, not dotted modules, so only real paths match.
  local moduleSuffixes = { "", ".luau", ".lua", "/init.luau", "/init.lua" }
  local function findModuleFile(target)
    for index = 1, #moduleSuffixes do
      local candidate = target .. moduleSuffixes[index]
      if typeOf(moduleFunctions[candidate]) == "function" then return candidate end
    end
    return nil
  end

  -- resolveLuauRequire in src/lib/moduleAliases.ts mirrors this for the type
  -- checker, so change both together.
  local function resolveModule(name)
    if stringSub(name, 1, 2) == "./" or stringSub(name, 1, 3) == "../" or stringSub(name, 1, 6) == "@self/" then
      local target = resolveRelative(name, requiringModule())
      return findModuleFile(target), target
    end

    if stringSub(name, 1, 1) == "@" then
      local target = resolveAlias(name, requiringModule())
      return findModuleFile(target), target
    end

    local direct = moduleAliases[name]
    if direct then return direct end

    local dotted = stringGsub(name, "%.", "/")
    return moduleAliases[dotted]
  end

  local function loadModule(path)
    local cached = moduleCache[path]
    if cached ~= nil then return cached end
    if moduleLoading[path] then
      error("cyclic require detected for '" .. path .. "'", 3)
    end

    local moduleFunction = moduleFunctions[path]
    if type(moduleFunction) ~= "function" then
      error("module source is unavailable for '" .. path .. "'", 3)
    end

    moduleLoading[path] = true
    local ok, value = pcall(moduleFunction)
    moduleLoading[path] = nil
    -- Unchanged, as a real require propagates it: level 3 stacked the caller's position on top.
    if not ok then error(value, 0) end

    if value == nil then value = true end
    moduleCache[path] = value
    return value
  end

  function require(name)
    if type(name) ~= "string" then
      error("require expects a module path string", 2)
    end

    local path, target = resolveModule(name)
    if not path then
      if target then
        error("module '" .. name .. "' not found (looked for '" .. target .. "')", 2)
      end
      error("module '" .. name .. "' not found", 2)
    end
    return loadModule(path)
  end
`;

export function projectEntries(project: ProjectPayload): Array<[string, string]> {
  return Object.entries(project.files).sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Sets the require bootstrap's lookup tables as real Luau tables. luau-web
 * exposes a JS object as a proxy whose missing keys read as tables, not nil,
 * so a lookup miss looked like a hit: require("missing") failed with
 * "attempt to concatenate table with string" instead of "not found".
 */
export function buildLuauAliasTables(project: ProjectPayload, luaurc: LuaurcAliases): string {
  const table = (map: Record<string, string>) =>
    `{ ${Object.entries(map).map(([key, value]) => `[ ${luaLongString(key)} ] = ${luaLongString(value)}`).join(", ")} }`;
  const folders = Object.entries(luaurc).map(([folder, aliases]) => `[ ${luaLongString(folder)} ] = ${table(aliases)}`);
  return `__weblua_module_aliases = ${table(buildModuleAliases(project.files))}
__weblua_luaurc_aliases = { ${folders.join(", ")} }`;
}

/** The files a run or check compiles: everything but project data such as data.json or .luaurc. */
export function sourceEntries(project: ProjectPayload): Array<[string, string]> {
  return projectEntries(project).filter(([path]) => isSourcePath(path));
}

export function safeVirtualDirectory(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_") || "run";
}

export function luaLongString(value: string): string {
  for (let level = 0; ; level += 1) {
    const equals = "=".repeat(level);
    const close = `]${equals}]`;
    if (!value.includes(close)) {
      return `[${equals}[${value}]${equals}]`;
    }
  }

}

export function createStdinReader(input: string): { read(format?: unknown): string | undefined } {
  let offset = 0;

  return {
    read(format?: unknown): string | undefined {
      const mode = format === undefined || format === null ? "*l" : format;
      if (mode !== "*l" && mode !== "*L" && mode !== "*a") {
        throw new Error("stdin supports only *l, *L, and *a reads.");
      }

      if (mode === "*a") {
        const remaining = input.slice(offset);
        offset = input.length;
        return remaining;
      }

      if (offset >= input.length) {
        return undefined;
      }

      const newline = input.indexOf("\n", offset);
      if (newline === -1) {
        const line = input.slice(offset);
        offset = input.length;
        return line;
      }

      const end = mode === "*L" ? newline + 1 : newline;
      const line = input.slice(offset, end);
      offset = newline + 1;
      return line;
    }
  };
}

export function createByteReader(input: string): { read: () => number | null } {
  const bytes = new TextEncoder().encode(input);
  let offset = 0;

  return {
    read: () => (offset < bytes.length ? bytes[offset++] : null)
  };
}

export function createByteSink(
  kind: OutputChunk["kind"],
  push: (kind: OutputChunk["kind"], values: unknown[]) => void
): { write: (byte: number) => void; flush: () => void } {
  let bytes: number[] = [];

  const emit = () => {
    if (bytes.length === 0) {
      push(kind, [""]);
      return;
    }
    push(kind, [new TextDecoder().decode(new Uint8Array(bytes))]);
    bytes = [];
  };

  return {
    write(byte: number) {
      if (!Number.isInteger(byte)) return;
      if (byte === 10) {
        if (bytes[bytes.length - 1] === 13) bytes.pop();
        emit();
        return;
      }
      bytes.push(byte);
    },
    flush() {
      if (bytes.length > 0) emit();
    }
  };
}

export function createTextSink(
  kind: OutputChunk["kind"],
  push: (kind: OutputChunk["kind"], values: unknown[]) => void
): { write: (value: string) => void; flush: () => void } {
  let buffer = "";

  const emitCompleteLines = () => {
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      let line = buffer.slice(0, newline);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      push(kind, [line]);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  };

  return {
    write(value) {
      buffer += value;
      emitCompleteLines();
    },
    flush() {
      if (!buffer) return;
      push(kind, [buffer]);
      buffer = "";
    }
  };
}

export function normalizeProjectError(raw: string, project: ProjectPayload): string {
  // Wasmoon reports its mounted absolute path. Output and diagnostics should
  // always use the portable project-relative source paths.
  const rootMatch = raw.match(/\/weblua\/[^/\\:\s]+\//g);
  let normalized = raw;
  for (const root of rootMatch ?? []) {
    normalized = normalized.replaceAll(root, "");
  }

  // Do not leak an implementation chunk name if a runtime places one around
  // an otherwise valid project file name.
  for (const path of Object.keys(project.files)) {
    normalized = normalized.replaceAll(`@${path}:`, `${path}:`);
  }
  return normalized;
}

export function diagnosticFromError(raw: string, fallbackFile?: string, project?: ProjectPayload): Diagnostic {
  const diagnostic = parseCompileError(raw);
  const file = project ? findDiagnosticFile(raw, project) ?? fallbackFile : fallbackFile;
  if (!file) return diagnostic;

  return {
    ...diagnostic,
    file,
    filename: file
  };
}

export function findDiagnosticFile(raw: string, project: ProjectPayload): string | undefined {
  const paths = Object.keys(project.files).sort((a, b) => b.length - a.length);
  return paths.find((path) => raw.includes(`${path}:`) || raw.includes(`\"${path}\"`));
}

export function formatValue(value: unknown): string {
  if (value === null) return "nil";
  if (value === undefined) return "nil";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }

  try {
    return JSON.stringify(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }

  return String(error);
}
