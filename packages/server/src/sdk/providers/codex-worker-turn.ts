import {
  appendFileSync,
  readFileSync,
  renameSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { QueuedSDKUserMessage } from "../messageQueue.js";
import type { SDKMessage } from "../types.js";
import type { CodexTurnContext } from "./codex-turn-consumer.js";
import { extractTextFromMessage } from "./codex-turn-start.js";
import type {
  TurnStartParams,
  TurnStartResponse,
} from "./codex-protocol/index.js";

type Ticket = {
  cwd: string;
  resume?: string;
  model: string;
  effort: TurnStartParams["effort"];
  schema: TurnStartParams["outputSchema"];
  research: boolean;
  pid: number;
};
type Notice = {
  threadId?: string;
  turnId?: string;
  turn?: { id: string; status: string; error?: { message?: string } };
  item?: { type: string; text?: string; phase?: string };
  tokenUsage?: { total?: Record<string, number> };
  error?: { message?: string };
  willRetry?: boolean;
};

export function claimWorker(text: string, context: CodexTurnContext) {
  const id = text.trimEnd().match(/\n\[ya-worker:([0-9a-f]{32})\]$/)?.[1];
  if (!id) return;
  const root = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "codex-worker",
    "ya",
    id,
  );
  const file = (name: string) => join(root, name);
  // A marker alone never authorizes a turn. A local runner issues one single-use ticket.
  renameSync(file("request.json"), file("claimed.json"));
  const ticket: Ticket = JSON.parse(readFileSync(file("claimed.json"), "utf8"));
  if (
    resolve(ticket.cwd) !== resolve(context.options.cwd) ||
    (ticket.resume && ticket.resume !== context.sessionId) ||
    !Number.isSafeInteger(ticket.pid) ||
    ticket.pid <= 0
  )
    throw new Error("Worker session mismatch");
  process.kill(ticket.pid, 0);
  if (existsSync(file("cancel"))) throw new Error("Worker cancelled");
  return new WorkerTurn(root, ticket, context);
}

const MARKER = "[ya-worker:";

function stripMarker(text: string) {
  return text.slice(0, text.lastIndexOf(MARKER)).trimEnd();
}

/** The queued message without the worker marker; the marker ends the text. */
function withoutMarker(message: QueuedSDKUserMessage): QueuedSDKUserMessage {
  const content = message.message.content;
  if (typeof content === "string")
    return { ...message, message: { ...message.message, content: stripMarker(content) } };
  const blocks = [...content];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block?.type === "text" && block.text.includes(MARKER)) {
      blocks[i] = { ...block, text: stripMarker(block.text) };
      break;
    }
  }
  return {
    ...message,
    message: { ...message.message, content: blocks },
  } as QueuedSDKUserMessage;
}

/**
 * Runs a queued message as a codex-worker turn when it carries a claimed
 * marker: strips the marker, applies the ticket to `turn/start` and records
 * the turn. Other messages run unchanged.
 */
export async function* withWorker<C extends CodexTurnContext>(
  context: C,
  message: QueuedSDKUserMessage,
  run: (
    context: C,
    message: QueuedSDKUserMessage,
  ) => AsyncGenerator<SDKMessage, void, void>,
): AsyncGenerator<SDKMessage, void, void> {
  const worker = claimWorker(extractTextFromMessage(message), context);
  if (!worker) return yield* run(context, message);
  const appServer = context.appServer;
  const request = async (method: string, params?: unknown) => {
    if (method !== "turn/start") return appServer.request(method, params);
    worker.configure(params as TurnStartParams);
    const result = await appServer.request<TurnStartResponse>(method, params);
    worker.started(result.turn.id);
    return result;
  };
  const server = new Proxy(appServer, {
    get(target, key) {
      if (key === "request") return request;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let failure: string | undefined = "Worker turn interrupted";
  try {
    yield* run(
      {
        ...context,
        appServer: server,
        logRawNotification(event) {
          context.logRawNotification(event);
          worker.observe(event.method, event.params);
        },
      },
      withoutMarker(message),
    );
    if (!context.signal.aborted) failure = undefined;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    worker.finish(failure);
  }
}

export class WorkerTurn {
  private turn = "";
  private final = "";
  private error = "";
  private complete = false;
  private timer?: ReturnType<typeof setTimeout>;
  private interrupted = false;
  private stopped = false;
  constructor(
    private root: string,
    private ticket: Ticket,
    private context: CodexTurnContext,
  ) {}
  private file(name: string) {
    return join(this.root, name);
  }
  private publish(name: string, value: unknown) {
    const path = this.file(name);
    writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
    renameSync(path + ".tmp", path);
  }
  private event(value: unknown) {
    appendFileSync(this.file("events.jsonl"), JSON.stringify(value) + "\n", {
      mode: 0o600,
    });
  }
  configure(params: TurnStartParams) {
    if (existsSync(this.file("cancel"))) throw new Error("Worker cancelled");
    process.kill(this.ticket.pid, 0);
    params.outputSchema = this.ticket.schema;
    params.model = this.ticket.model;
    params.effort = this.ticket.effort;
    if (this.ticket.research) {
      if (params.sandboxPolicy?.type !== "workspaceWrite")
        throw new Error("Expected workspace-write for worker review");
      params.sandboxPolicy = { ...params.sandboxPolicy, networkAccess: true };
      params.approvalPolicy = "never";
    } else if (params.sandboxPolicy?.type !== "dangerFullAccess")
      throw new Error("Worker permission mode mismatch");
  }
  started(turn: string) {
    this.turn = turn;
    this.final = "";
    this.error = "";
    this.complete = false;
    this.event({ type: "thread.started", thread_id: this.context.sessionId });
    mkdirSync(this.file("steer-inbox"), { recursive: true, mode: 0o700 });
    mkdirSync(this.file("steer-acks"), { recursive: true, mode: 0o700 });
    this.publish("active.json", { thread: this.context.sessionId, turn });
    this.interrupted = false;
    clearTimeout(this.timer);
    this.scheduleControls();
  }
  private scheduleControls() {
    if (this.stopped || this.complete) return;
    this.timer = setTimeout(async () => {
      try {
        await this.controls();
      } catch {
        await this.cancel();
      } finally {
        this.scheduleControls();
      }
    }, 400);
  }
  private async cancel() {
    if (this.stopped || !this.turn || this.complete || this.interrupted) return;
    try {
      await this.context.appServer.request("turn/interrupt", {
        threadId: this.context.sessionId,
        turnId: this.turn,
      });
      this.interrupted = true;
    } catch {
      /* Retry while active. */
    }
  }
  private async controls() {
    if (this.stopped || !this.turn || this.complete || this.interrupted) return;
    process.kill(this.ticket.pid, 0);
    if (existsSync(this.file("cancel"))) return await this.cancel();
    for (const key of readdirSync(this.file("steer-inbox")).sort()) {
      if (!/^\d{20}-[a-f0-9]{32}\.json$/.test(key) || this.stopped) continue;
      const path = this.file("steer-inbox/" + key);
      try {
        renameSync(path, path + ".sending");
      } catch {
        continue;
      }
      const req = JSON.parse(readFileSync(path + ".sending", "utf8"));
      unlinkSync(path + ".sending");
      const turn = this.turn;
      let status = "rejected";
      if (
        req.turn === turn &&
        typeof req.text === "string" &&
        Buffer.byteLength(req.text) <= 8192 &&
        req.expires > Date.now()
      ) {
        try {
          await this.context.appServer.request("turn/steer", {
            threadId: this.context.sessionId,
            expectedTurnId: turn,
            input: [{ type: "text", text: req.text, text_elements: [] }],
          });
          status = "accepted";
        } catch {
          status = "unknown";
        }
      }
      this.publish("steer-acks/" + key, { status, turn_id: turn });
    }
  }
  observe(method: string, raw: unknown) {
    const p = raw as Notice;
    if (
      !this.turn ||
      p?.threadId !== this.context.sessionId ||
      (p.turnId ?? p.turn?.id) !== this.turn
    )
      return;
    if (
      method === "item/completed" &&
      p.item?.type === "agentMessage" &&
      typeof p.item.text === "string"
    ) {
      this.event({
        type: "item.completed",
        item: { ...p.item, type: "agent_message" },
      });
      if (!p.item.phase || p.item.phase === "final_answer")
        this.final = p.item.text;
    }
    if (method === "thread/tokenUsage/updated" && p.tokenUsage?.total) {
      const t = p.tokenUsage.total;
      this.event({
        type: "worker.usage",
        usage: {
          input_tokens: t.inputTokens,
          output_tokens: t.outputTokens,
          cached_input_tokens: t.cachedInputTokens,
          reasoning_output_tokens: t.reasoningOutputTokens,
          cache_write_input_tokens: t.cacheWriteInputTokens,
        },
      });
    }
    if (method === "error" && !p.willRetry)
      this.error = p.error?.message || "Codex error";
    if (method === "turn/completed") {
      this.complete = p.turn?.status === "completed";
      if (!this.complete)
        this.error =
          p.turn?.error?.message || this.error || "Codex " + p.turn?.status;
    }
  }
  finish(reason?: string) {
    this.stopped = true;
    clearTimeout(this.timer);
    const ok = !reason && this.complete && !this.error && Boolean(this.final);
    if (ok) writeFileSync(this.file("final.txt"), this.final, { mode: 0o600 });
    this.event(
      ok
        ? { type: "turn.completed" }
        : {
            type: "turn.failed",
            error: {
              message: this.error || reason || "Incomplete worker turn",
            },
          },
    );
    this.publish("done.json", { ok, turn: this.turn });
  }
}
