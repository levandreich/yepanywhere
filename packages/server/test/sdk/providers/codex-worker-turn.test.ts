import {
  mkdirSync,
  mkdtempSync,
  readFileSync, rmSync, writeFileSync } from "node:fs";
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
it("keeps normal prompts unchanged and binds the report to the right thread and turn", () => {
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
  worker.started("a");
  try {
    for (const [threadId, turnId, text] of [
      ["thread", "a", "good"],
      ["other", "a", "bad"],
      ["thread", "b", "late"],
    ]) {
      worker.observe("item/completed", {
        threadId,
        turnId,
        item: { type: "agentMessage", text },
      });
    }
    worker.observe("turn/completed", {
      threadId: "thread",
      turn: { id: "a", status: "completed" },
    });
  } finally {
    worker.finish();
  }
  expect(read("done.json")).toEqual({ ok: true, turn: "a" });
  expect(readFileSync(join(dir, "final.txt"), "utf8")).toBe("good");
});
it("routes steering to the active turn only and interrupts it on timeout", async () => {
  vi.useFakeTimers();
  const { worker, request, read, dir } = setup();
  worker.started("active");
  try {
    const key = "1".repeat(20) + "-" + "a".repeat(32) + ".json";
    const send = (turn: string) =>
      writeFileSync(
        join(dir, "steer-inbox", key),
        JSON.stringify({ turn, text: "update", expires: Date.now() + 5000 }),
      );
    send("old");
    await vi.advanceTimersByTimeAsync(450);
    expect(request).not.toHaveBeenCalled();
    expect(read("steer-acks/" + key).status).toBe("rejected");
    send("active");
    await vi.advanceTimersByTimeAsync(450);
    expect(request).toHaveBeenCalledWith(
      "turn/steer",
      expect.objectContaining({ threadId: "thread", expectedTurnId: "active" }),
    );
    writeFileSync(join(dir, "cancel"), "");
    await vi.advanceTimersByTimeAsync(450);
    expect(request).toHaveBeenCalledWith("turn/interrupt", {
      threadId: "thread",
      turnId: "active",
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    worker.finish("interrupted");
  }
  expect(read("done.json").ok).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).toHaveBeenCalledTimes(2);
});

it("runs a marked message as a worker turn and others unchanged", async () => {
  const { dir } = setup();
  const id = "c".repeat(32);
  const root = join(dir, "codex-worker", "ya", id);
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "request.json"),
    JSON.stringify({
      pid: process.pid,
      cwd: dir,
      research: false,
      model: "m",
      effort: "low",
      schema: { type: "object" },
    }),
  );
  vi.stubEnv("XDG_STATE_HOME", dir);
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
  expect(JSON.parse(readFileSync(join(root, "done.json"), "utf8"))).toEqual({
    ok: true,
    turn: "t1",
  });
});

it("does not start a cancelled worker turn", () => {
  const { worker, dir } = setup();
  writeFileSync(join(dir, "cancel"), "");
  expect(() => worker.configure({} as TurnStartParams)).toThrow(
    "Worker cancelled",
  );
});
