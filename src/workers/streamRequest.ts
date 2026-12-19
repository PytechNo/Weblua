import type { OutputChunk, RunRequest, WorkerMessage } from "../lib/types";
import { processRequest, type RuntimeDependencies } from "./projectRuntime";

/** Post the first few lines immediately. A synchronous Lua loop blocks worker timers,
 * so flush by size and elapsed time as well as on yields and completion. */
export async function streamRequest(request: RunRequest, deps: RuntimeDependencies, post: (message: WorkerMessage) => void) {
  if (request.mode === "check") {
    post(await processRequest(request, deps));
    return;
  }
  let batch: OutputChunk[] = [];
  let streamedCount = 0;
  let length = 0;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!batch.length) return;
    post({ type: "chunk", id: request.id, chunks: batch });
    streamedCount += batch.length;
    batch = [];
    length = 0;
    last = performance.now();
  };
  const result = await processRequest(request, deps, {
    executing: () => post({ type: "started", id: request.id }),
    chunk(chunks) {
      for (const chunk of chunks) {
        length += chunk.text.length;
        batch.push(chunk);
      }
      if (streamedCount < 8 || batch.length >= 64 || length >= 16384 || performance.now() - last >= 16) flush();
      else timer ??= setTimeout(flush, 16);
    }
  });
  flush();
  // The only unsent entries are final errors or the no-output notice.
  if ("status" in result) post({ ...result, streamedCount, chunks: result.chunks.slice(streamedCount) });
}
