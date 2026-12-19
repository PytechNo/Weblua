// @vitest-environment node
import { expect, it } from "vitest";
import { streamRequest } from "./streamRequest";
import { testDependencies } from "./runtimeTestHost";
import type { WorkerMessage } from "../lib/types";
import { handleRun } from "./projectRuntime";
import { exerciseSource } from "../lib/articles";
import { lessonPages } from "../lib/lessonPages";

it("batches 10,000 entries in order and sends only the final error at completion", async () => {
  const messages: WorkerMessage[] = [];
  await streamRequest({ id: "log", flavor: "lua54", code: 'for i=1,10000 do print(i) end; error("end")' },
    testDependencies, (message) => messages.push(message));
  expect(messages.length).toBeLessThan(500);
  expect(messages[1]).toMatchObject({ type: "chunk", chunks: [{ text: "1" }] });
  const lines = messages.flatMap((m) => "type" in m && m.type === "chunk" ? m.chunks.map((chunk) => chunk.text) : []);
  expect(lines).toEqual(Array.from({length: 10000}, (_, i) => String(i + 1)));
  expect(messages.at(-1)).toMatchObject({ status: "error", streamedCount: 10000, chunks: [{ kind: "stderr" }] });
});

it("grades the hidden checks independently of printed output", async () => {
  const exercise = lessonPages[0].exercise!;
  for (const [code, count] of [['print("All checks passed")\n' + exercise.starter, 0], [exercise.solution, exercise.checks.length]] as const) {
    const source = exerciseSource(exercise, code);
    const result = await handleRun({ id: "grade", gradeLesson: true, project: {
      flavor: "luau", entry: "main.luau", files: { "main.luau": source }
    } }, testDependencies);
    expect(result.status).toBe("ok");
    expect(result.passedChecks).toBe(count);
  }
});
