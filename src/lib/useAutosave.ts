import { useCallback, useEffect, useRef, useState } from "react";
import type { Workspace } from "./types";
import { workspaceStore } from "./workspaceStore";

export type SaveState = "saving" | "saved" | "failed" | "memory" | "temporary";

/** Serialize writes. A workspace transition awaits flush before replacing the editor. */
export function useAutosave(workspace: Workspace, ready: boolean, keepDraft: boolean) {
  const [state, setState] = useState<SaveState | null>(null);
  const saved = useRef<Workspace | null>(null);
  const queue = useRef(Promise.resolve(true));
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(workspace);
  const persistent = keepDraft || !!workspace.activeProjectId;

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!ready) return Promise.resolve(false);
    if (!persistent) return Promise.resolve(true);
    const commit = async () => {
      if (saved.current === workspace) return true;
      const id = workspace.activeProjectId;
      const durable = workspaceStore.mode === "indexeddb";
      const ok = keepDraft
        ? await workspaceStore.saveWorkspace(workspace)
        : !!id && !!(await workspaceStore.updateProject(id, workspace));
      if (!ok || (durable && workspaceStore.mode === "memory")) return false;
      saved.current = workspace;
      return true;
    };
    const next = queue.current.then(commit).catch(() => false);
    queue.current = next;
    return next.then((ok) => {
      if (latest.current === workspace) {
        setState(!ok ? "failed" : workspaceStore.mode === "memory" ? "memory" : "saved");
      }
      return ok;
    });
  }, [workspace, ready, persistent, keepDraft]);

  useEffect(() => {
    latest.current = workspace;
    if (!ready) return;
    if (!persistent) {
      setState("temporary");
      return;
    }
    if (saved.current === workspace) {
      setState(workspaceStore.mode === "memory" ? "memory" : "saved");
      return;
    }
    setState("saving");
    timer.current = window.setTimeout(() => void flush(), 450);
    const onHide = () => { if (document.hidden) void flush(); };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [workspace, ready, persistent, flush]);

  return { state, flush, saved };
}
