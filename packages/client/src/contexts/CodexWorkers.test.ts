// @vitest-environment jsdom
import { expect, it } from "vitest";
import { matchWorkerCalls } from "./CodexWorkers";
const time = (n: number) => new Date(n * 1000).toISOString();
const call = (id: string, cwd: string, n: number) => ({
  timestamp: time(n),
  content: [
    {
      type: "tool_use" as const,
      id,
      name: "Bash",
      input: {
        command: "/skills/codex-worker/scripts/run.py --cwd '" + cwd + "'",
      },
    },
  ],
});
it("matches parallel jobs by checkout and preserves each resume", () => {
  const workers = ["a", "b"].map((id) => ({
    parentId: "parent",
    id,
    projectId: "p",
    title: id,
    updatedAt: time(80),
    launches: (id === "a" ? [80, 3] : [4]).map((n) => ({
      status: "completed" as const,
      startedAt: time(n),
      root: "/" + id,
    })),
  }));
  const calls = matchWorkerCalls(
    [
      call("b1", "/b", 1),
      call("a1", "/a", 1),
      call("other", "/ab", 79),
      call("resume", "/a/sub", 78),
    ],
    workers,
  );
  expect([...calls].map(([id, v]) => [id, v.worker.id])).toEqual([
    ["a1", "a"],
    ["b1", "b"],
    ["resume", "a"],
  ]);
});

it("binds YA jobs by tool id even without timestamps or loaded messages", () => {
  const worker = {
    parentId: "parent",
    id: "ya",
    projectId: "p",
    title: "check",
    updatedAt: time(80),
    launches: [
      {
        managed: true,
        toolUseId: "exact",
        startedAt: time(80),
        status: "running" as const,
      },
    ],
  };
  expect([
    ...matchWorkerCalls([call("wrong", "/x", 80)], [worker]).keys(),
  ]).toEqual(["exact"]);
});
