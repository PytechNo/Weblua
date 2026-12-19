import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Playground from "./Playground";
import { checkProject } from "./lib/checker";
import { tryBuildProjectShareUrl } from "./lib/codec";
import { createDefaultWorkspace } from "./lib/project";
import { runProject } from "./lib/runner";
import type { CheckResult, RunResult } from "./lib/types";
import { workspaceStore } from "./lib/workspaceStore";

vi.mock("./lib/codec", { spy: true });
vi.mock("./lib/checker", () => ({ checkProject: vi.fn().mockResolvedValue(null) }));
vi.mock("./lib/runner", () => ({ runProject: vi.fn() }));
vi.mock("./components/Articles", () => ({ ToolGuide: () => null }));

// jsdom has no layout engine or native dialog implementation.
Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() });
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) { this.open = true; },
  close(this: HTMLDialogElement) { this.open = false; }
});

let root: Root;
const find = <T extends Element = HTMLElement,>(selector: string) => document.querySelector<T>(selector)!;
const editor = () => EditorView.findFromDOM(find(".cm-content"))!;
const source = () => editor().state.doc.toString();

async function mount(tool?: "formatter" | "type-checker") {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    root.render(<Playground isEmbed={false} theme="light" onToggleTheme={() => {}} tool={tool} />);
  });
}

async function click(selector: string) {
  await act(async () => find(selector).click());
}

async function edit(insert: string) {
  const view = editor();
  await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } }));
  expect(source()).toBe(insert);
}

async function selectExample(value: string) {
  const select = find<HTMLSelectElement>(".toolbar select");
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function openFirstProject() {
  await click('[aria-controls="project-library"]');
  await click(".project-item");
}

async function tickAutosave() {
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  vi.useFakeTimers();
  history.replaceState(null, "", "/playground");
  localStorage.clear();
  await workspaceStore.clearDraft();
  for (const record of await workspaceStore.listProjects()) await workspaceStore.deleteProject(record.id);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the latest named edit when reopening immediately or after switching to an example", async () => {
  const project = (await workspaceStore.createProject("Main", createDefaultWorkspace("lua54", "print(1)")))!;
  await workspaceStore.saveDraft(project.workspace);
  await mount();
  await edit("print(2)");
  await openFirstProject();
  expect(source()).toBe("print(2)");
  await edit("print(3)");
  await selectExample("tables");
  expect(source()).not.toBe("print(3)");
  expect((await workspaceStore.getProject(project.id))?.workspace.project.files["main.lua"]).toBe("print(3)");
  await openFirstProject();
  expect(source()).toBe("print(3)");
});

it("queues a switch behind in-flight autosave and commits the newer edit last", async () => {
  const project = (await workspaceStore.createProject("Main", createDefaultWorkspace("lua54", "print(1)")))!;
  await workspaceStore.saveDraft(project.workspace);
  const save = workspaceStore.saveWorkspace.bind(workspaceStore);
  let release!: () => void;
  const slowWrite = new Promise<void>((resolve) => { release = resolve; });
  const persist = vi.spyOn(workspaceStore, "saveWorkspace").mockImplementationOnce(async (workspace) => {
    await slowWrite;
    return save(workspace);
  });
  await mount();
  await edit("print(2)");
  await tickAutosave();
  await edit("print(3)");
  await selectExample("tables");
  expect(persist).toHaveBeenCalledOnce();
  expect(source()).toBe("print(3)");
  await act(async () => release());
  expect(persist).toHaveBeenCalledTimes(2);
  expect(source()).not.toBe("print(3)");
  expect((await workspaceStore.getProject(project.id))?.workspace.project.files["main.lua"]).toBe("print(3)");
});

it("recovers an edited unnamed draft and refuses to switch after a failed save", async () => {
  await mount();
  await edit("print(99)");
  vi.spyOn(workspaceStore, "saveWorkspace").mockResolvedValueOnce(false);
  await selectExample("tables");
  expect(source()).toBe("print(99)");
  expect(find(".notice").textContent).toContain("Could not save");
  await selectExample("tables");
  await tickAutosave();
  expect(source()).not.toBe("print(99)");
  await openFirstProject();
  expect(source()).toBe("print(99)");
});

it("keeps Undo history with the file and discards it on a workspace change", async () => {
  await mount();
  await selectExample("capability-tour");
  const original = source();
  await edit('print("only in main")');
  await click('.file-item[title="lib/format.lua"]');
  expect(undo(editor())).toBe(false);
  expect(source()).toContain("local format");
  await click('.file-item[title="main.lua"]');
  await act(async () => { expect(undo(editor())).toBe(true); });
  expect(source()).toBe(original);
  await edit("print(5)");
  await selectExample("tables");
  expect(undo(editor())).toBe(false);
});

it("offers a selectable link when copying fails and leaves subsequent edits in the draft", async () => {
  const url = location.origin + "/playground#c=2example";
  vi.mocked(tryBuildProjectShareUrl).mockResolvedValueOnce(url);
  await mount();
  const copy = Array.from(document.querySelectorAll<HTMLButtonElement>(".toolbar button"))
    .find((button) => button.textContent.includes("Copy link"))!;
  await act(async () => copy.click());
  expect(find<HTMLInputElement>('[aria-label="Share link"]').value).toBe(url);
  expect(location.hash).toBe("");
  await edit("print(44)");
  await tickAutosave();
  expect((await workspaceStore.getDraft())?.project.files["main.lua"]).toBe("print(44)");
});

it("keeps a linked example separate from the local draft until explicitly saved", async () => {
  const local = createDefaultWorkspace("lua54", "print(1)");
  await workspaceStore.saveDraft(local);
  history.replaceState(null, "", "/playground#example=tables");
  await mount();
  await edit("print(2)");
  await tickAutosave();
  expect(await workspaceStore.getDraft()).toEqual(local);
  await click(".linked-actions button:last-child");
  expect(source()).toBe("print(1)");
  expect(location.hash).toBe("");
});

it("autosaves edits to a named project on the formatter without replacing the playground draft", async () => {
  const local = createDefaultWorkspace("lua54", "print(1)");
  await workspaceStore.saveDraft(local);
  const named = (await workspaceStore.createProject("Other", createDefaultWorkspace("lua54", "print(2)")))!;
  await mount("formatter");
  await openFirstProject();
  await edit("print(3)");
  await tickAutosave();
  expect((await workspaceStore.getProject(named.id))?.workspace.project.files["main.lua"]).toBe("print(3)");
  expect(await workspaceStore.getDraft()).toEqual(local);
});

it("discards late results from both comparison workers after a workspace switch", async () => {
  history.replaceState(null, "", "/playground#compare=lua51");
  let finish!: (result: RunResult) => void;
  const stop = vi.fn();
  vi.mocked(runProject).mockReturnValueOnce({ id: "old", result: new Promise((resolve) => { finish = resolve; }), stop });
  const otherStop = vi.fn();
  vi.mocked(runProject).mockReturnValueOnce({
    id: "other", stop: otherStop,
    result: Promise.resolve({ id: "other", flavor: "lua51", status: "ok", durationMs: 0, chunks: [] })
  });
  await mount();
  await click('.toolbar button[title^="Run the project"]');
  await selectExample("tables");
  expect(stop).toHaveBeenCalledOnce();
  expect(otherStop).toHaveBeenCalledOnce();
  await act(async () => finish({
    id: "old", flavor: "lua54", status: "ok", durationMs: 1, chunks: [{ kind: "stdout", text: "late answer" }]
  }));
  expect(find(".compare-output")).toBeNull();
  expect(find(".empty-output")).toBeTruthy();
  expect(find(".output-pane").textContent).not.toContain("late answer");
});

it("ignores a check that finishes after a different project opens", async () => {
  let finish!: (result: CheckResult) => void;
  await mount();
  vi.mocked(checkProject).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await click('.toolbar button[title*="without running"]');
  await selectExample("tables");
  await act(async () => finish({ id: "old", flavor: "lua54", durationMs: 0, diagnostics: [] }));
  expect(find(".output-meta").textContent).toBe("Ready");
  expect(find(".output-pane").textContent).not.toContain("Check passed");
});

it("distinguishes a saved analyzer-off preference from a full type check and flags stale results", async () => {
  localStorage.setItem("weblua:luau-type-mode", "off");
  await mount("type-checker");
  vi.mocked(checkProject).mockResolvedValueOnce({
    id: "syntax", flavor: "luau", durationMs: 0, diagnostics: [], typeChecked: false
  });
  await click('.toolbar button[title*="without running"]');
  expect(find(".result-note").textContent).toContain("type checking off");
  expect(find(".output-stream").textContent).not.toContain("Check passed");
  expect(find(".result-note button").textContent).toBe("Enable strict");
  await edit("local result = true");
  expect(find(".result-note").textContent).toContain("Out of date");
});
