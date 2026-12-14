import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import {
  WorkerTurn,
  claimWorker,
  withWorker,
} from "../../../src/sdk/providers/codex-worker-turn.js";
import type { QueuedSDKUserMessage } from "../../../src/sdk/messageQueue.js";
import type { CodexTurnContext } from "../../../src/sdk/providers/codex-turn-consumer.js";
import type { TurnStartParams } from "../../../src/sdk/providers/codex-protocol/index.js";

const folders: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const path of folders.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "ya-worker-test-"));
  folders.push(dir);
  const request = vi.fn().mockResolvedValue({});
  const context = {
    appServer: { request },
    options: { cwd: dir },
    sessionId: "thread",
  } as unknown as CodexTurnContext;
  const worker = new WorkerTurn(
    dir,
    {
      pid: process.pid,
      cwd: dir,
      research: true,
      model: "test",
      effort: "low",
      schema: { type: "object" },
    },
    context,
  );
  const read = (name: string) =>
    JSON.parse(readFileSync(join(dir, name), "utf8"));
  return { dir, worker, request, read, context };
}
const usage = (input: number, output: number) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: output,
  reasoningOutputTokens: 0,
});

it("binds the report to the right thread and turn and records checkpoints", () => {
  const { context, worker, read, dir } = setup();
  expect(claimWorker("regular", context)).toBeUndefined();
  const params = {
    sandboxPolicy: { type: "workspaceWrite" },
  } as TurnStartParams;
  worker.configure(params);
  expect(params).toMatchObject({
    model: "test",
    outputSchema: { type: "object" },
    effort: "low",
  });
  worker.message = "prompt";
  worker.started("a");
  try {
    for (const [threadId, turnId, text, phase] of [
      ["thread", "a", 'note\nCHECKPOINT {"checks":["x"]}', "commentary"],
      ["thread", "a", "good", undefined],
      ["other", "a", "bad", undefined],
      ["thread", "b", "late", undefined],
    ]) {
      worker.observe("item/completed", {
        threadId,
        turnId,
        item: { type: "agentMessage", text, phase },
      });
    }
    worker.observe("item/completed", {
      threadId: "thread",
      turnId: "a",
      item: { type: "userMessage", clientId: "prompt" },
    });
    worker.observe("turn/completed", {
      threadId: "thread",
      turn: { id: "a", status: "completed" },
    });
  } finally {
    worker.finish();
  }
  expect(read("done.json")).toEqual({
    ok: true,
    thread: "thread",
    turn: "a",
    final: "good",
    error: null,
    usage: null,
    user_input: false,
  });
  expect(readFileSync(join(dir, "checkpoints.jsonl"), "utf8")).toBe(
    '{"checks":["x"]}\n',
  );
});

it("counts only this turn's tokens on a resumed thread and notes YA input", () => {
  const { worker, read } = setup();
  worker.message = "prompt";
  worker.started("second");
  // Thread totals continue from the first turn (75158 tokens), as in a captured session.
  for (const [total, last] of [
    [usage(91762, 570), usage(17062, 112)],
    [usage(109047, 577), usage(17285, 7)],
  ])
    worker.observe("thread/tokenUsage/updated", {
      threadId: "thread",
      turnId: "second",
      tokenUsage: { total, last },
    });
  worker.observe("item/completed", {
    threadId: "thread",
    turnId: "second",
    item: { type: "userMessage", clientId: "typed-in-ya" },
  });
  worker.observe("error", {
    threadId: "thread",
    turnId: "second",
    error: { message: "limit", codexErrorInfo: "usageLimitExceeded" },
    willRetry: false,
  });
  worker.observe("turn/completed", {
    threadId: "thread",
    turn: { id: "second", status: "failed", error: null },
  });
  worker.finish();
  expect(read("done.json")).toMatchObject({
    ok: false,
    error: { message: "limit", code: "usageLimitExceeded" },
    usage: {
      input_tokens: 109047 - 74700,
      output_tokens: 577 - 458,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      reasoning_output_tokens: 0,
    },
    user_input: true,
  });
});

it("interrupts the active turn on cancel once", async () => {
  vi.useFakeTimers();
  const { worker, request, read, dir } = setup();
  worker.started("active");
  try {
    await vi.advanceTimersByTimeAsync(450);
    expect(request).not.toHaveBeenCalled();
    writeFileSync(join(dir, "cancel"), "");
    await vi.advanceTimersByTimeAsync(450);
    expect(request).toHaveBeenCalledWith("turn/interrupt", {
      threadId: "thread",
      turnId: "active",
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    worker.finish("interrupted");
  }
  expect(read("done.json")).toMatchObject({
    ok: false,
    error: { message: "interrupted" },
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).toHaveBeenCalledTimes(1);
});

function claimable(dir: string, id: string, ticket: object) {
  const root = join(dir, "codex-worker", "ya", id);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "request.json"), JSON.stringify(ticket));
  vi.stubEnv("XDG_STATE_HOME", dir);
  return root;
}

it("runs a marked message as a worker turn and others unchanged", async () => {
  const { dir } = setup();
  const id = "c".repeat(32);
  const root = claimable(dir, id, {
    pid: process.pid,
    cwd: dir,
    research: false,
    model: "m",
    effort: "low",
    schema: { type: "object" },
  });
  const request = vi.fn().mockResolvedValue({ turn: { id: "t1" } });
  const context = {
    appServer: { request },
    options: { cwd: dir },
    sessionId: "thread",
    signal: new AbortController().signal,
    logRawNotification: vi.fn(),
  } as unknown as CodexTurnContext;
  const seen: string[] = [];
  const params = { sandboxPolicy: { type: "dangerFullAccess" } };
  async function* run(turn: CodexTurnContext, input: QueuedSDKUserMessage) {
    seen.push(input.message.content as string);
    await turn.appServer.request("turn/start", params);
    turn.logRawNotification({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "t1",
        item: { type: "agentMessage", text: "report" },
      },
    });
    turn.logRawNotification({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "t1", status: "completed" } },
    });
    yield* [];
  }
  const message = (content: string) =>
    ({ type: "user", message: { role: "user", content } }) as never;
  try {
    for await (const _ of withWorker(context, message("plain"), run));
    for await (const _ of withWorker(
      context,
      message(`task\n[ya-worker:${id}]`),
      run,
    ));
  } finally {
    vi.unstubAllEnvs();
  }
  expect(seen).toEqual(["plain", "task"]);
  expect(params).toMatchObject({ model: "m", effort: "low" });
  expect(JSON.parse(readFileSync(join(root, "done.json"), "utf8"))).toMatchObject({
    ok: true,
    turn: "t1",
    final: "report",
  });
});

it("reports a refused ticket in done.json and skips a ticketless marker", () => {
  const { dir, context } = setup();
  const id = "d".repeat(32);
  const root = claimable(dir, id, { pid: process.pid, cwd: "/elsewhere" });
  try {
    expect(claimWorker(`task\n[ya-worker:${id}]`, context)).toBeNull();
    expect(claimWorker(`task\n[ya-worker:${id}]`, context)).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
  expect(JSON.parse(readFileSync(join(root, "done.json"), "utf8"))).toMatchObject({
    ok: false,
    turn: null,
    error: { message: "Worker session mismatch" },
  });
});

it("does not start a cancelled worker turn", () => {
  const { worker, dir } = setup();
  writeFileSync(join(dir, "cancel"), "");
  expect(() => worker.configure({} as TurnStartParams)).toThrow(
    "Worker cancelled",
  );
});
