import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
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
import type { CodexErrorInfo } from "./codex-protocol/generated/v2/CodexErrorInfo.js";
import type { TokenUsageBreakdown } from "./codex-protocol/generated/v2/TokenUsageBreakdown.js";

type Ticket = {
  cwd: string;
  resume?: string;
  model: string;
  effort: TurnStartParams["effort"];
  schema: TurnStartParams["outputSchema"];
  research: boolean;
  pid: number;
};
type Failure = { message?: string; codexErrorInfo?: CodexErrorInfo | null };
type Notice = {
  threadId?: string;
  turnId?: string;
  turn?: { id: string; status: string; error?: Failure | null };
  item?: { type: string; text?: string; phase?: string; clientId?: string | null };
  tokenUsage?: { total?: TokenUsageBreakdown; last?: TokenUsageBreakdown };
  error?: Failure;
  willRetry?: boolean;
};
/** codex-worker receipt keys; the sidebar reads the same `usage` format. */
const USAGE = {
  input_tokens: "inputTokens",
  cached_input_tokens: "cachedInputTokens",
  cache_write_input_tokens: "cacheWriteInputTokens",
  output_tokens: "outputTokens",
  reasoning_output_tokens: "reasoningOutputTokens",
} as const;
const CHECKPOINT = "CHECKPOINT ";

/** A string code such as `usageLimitExceeded`; object variants keep their key. */
function errorCode(info: CodexErrorInfo | null | undefined) {
  if (typeof info === "string") return info;
  return info ? (Object.keys(info)[0] ?? null) : null;
}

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
  // A marker alone never authorizes a turn. A local runner issues one single-use ticket;
  // without it (withdrawn by the runner or a repeated marker) the message is skipped.
  try {
    renameSync(file("request.json"), file("claimed.json"));
  } catch {
    return null;
  }
  let worker: WorkerTurn | undefined;
  try {
    worker = new WorkerTurn(
      root,
      JSON.parse(readFileSync(file("claimed.json"), "utf8")),
      context,
    );
    worker.check();
    return worker;
  } catch (error) {
    // The runner waits for done.json; report the refusal instead of a lost turn.
    (worker ?? new WorkerTurn(root, {} as Ticket, context)).finish(
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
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
  if (worker === undefined) return yield* run(context, message);
  if (!worker) return;
  worker.message = message.uuid ?? null;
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

/**
 * One codex-worker turn. While it runs: `active.json` and CHECKPOINT lines in
 * `checkpoints.jsonl`; at the end: `done.json` with the outcome, the final
 * answer and the turn's token usage. `cancel` or the runner's exit interrupts it.
 */
export class WorkerTurn {
  private turn = "";
  private final = "";
  private error?: { message: string; code: string | null };
  private complete = false;
  private timer?: ReturnType<typeof setTimeout>;
  private interrupted = false;
  private stopped = false;
  /** Thread totals before this turn and at its latest observation. */
  private base?: Record<string, number>;
  private total?: TokenUsageBreakdown;
  /** YA message ID of the worker prompt; other user messages came from YA. */
  message: string | null = null;
  private userInput = false;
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
  /** The ticket fits this session, its runner is alive and not cancelled. */
  check() {
    const { cwd, resume, pid } = this.ticket;
    if (
      resolve(cwd) !== resolve(this.context.options.cwd) ||
      (resume && resume !== this.context.sessionId) ||
      !Number.isSafeInteger(pid) ||
      pid <= 0
    )
      throw new Error("Worker session mismatch");
    process.kill(pid, 0);
    if (existsSync(this.file("cancel"))) throw new Error("Worker cancelled");
  }
  configure(params: TurnStartParams) {
    this.check();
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
    this.error = undefined;
    this.complete = this.interrupted = false;
    this.base = this.total = undefined;
    clearTimeout(this.timer);
    this.publish("active.json", { thread: this.context.sessionId, turn });
    this.scheduleControls();
  }
  private scheduleControls() {
    if (this.stopped || this.complete) return;
    this.timer = setTimeout(async () => {
      try {
        process.kill(this.ticket.pid, 0);
        if (existsSync(this.file("cancel"))) await this.cancel();
      } catch {
        await this.cancel();
      } finally {
        this.scheduleControls();
      }
    }, 400);
  }
  private async cancel() {
    if (this.stopped || this.complete || this.interrupted) return;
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
      p.item?.type === "userMessage" &&
      (p.item.clientId ?? null) !== this.message
    )
      this.userInput = true;
    if (
      method === "item/completed" &&
      p.item?.type === "agentMessage" &&
      typeof p.item.text === "string"
    ) {
      const lines = p.item.text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith(CHECKPOINT))
        .map((line) => line.slice(CHECKPOINT.length) + "\n");
      if (lines.length)
        appendFileSync(this.file("checkpoints.jsonl"), lines.join(""), {
          mode: 0o600,
        });
      if (!p.item.phase || p.item.phase === "final_answer")
        this.final = p.item.text;
    }
    if (method === "thread/tokenUsage/updated" && p.tokenUsage?.total) {
      const { total, last } = p.tokenUsage;
      // The first observation of the turn includes one request of this turn.
      this.base ??= Object.fromEntries(
        Object.values(USAGE).map((key) => [key, total[key] - (last?.[key] ?? 0)]),
      );
      this.total = total;
    }
    if (method === "error" && !p.willRetry)
      this.error = {
        message: p.error?.message || "Codex error",
        code: errorCode(p.error?.codexErrorInfo),
      };
    if (method === "turn/completed") {
      this.complete = p.turn?.status === "completed";
      if (!this.complete)
        this.error = {
          message:
            p.turn?.error?.message ||
            this.error?.message ||
            "Codex " + p.turn?.status,
          code:
            errorCode(p.turn?.error?.codexErrorInfo) ?? this.error?.code ?? null,
        };
    }
  }
  private usage() {
    const { base, total } = this;
    if (!base || !total) return null;
    const usage = Object.fromEntries(
      Object.entries(USAGE).map(([name, key]) => [name, total[key] - (base[key] ?? NaN)]),
    );
    return Object.values(usage).every((value) => Number.isSafeInteger(value) && value >= 0)
      ? usage
      : null;
  }
  finish(reason?: string) {
    this.stopped = true;
    clearTimeout(this.timer);
    const ok = !reason && this.complete && !this.error && Boolean(this.final);
    this.publish("done.json", {
      ok,
      thread: this.context.sessionId,
      turn: this.turn || null,
      final: this.final || null,
      error: ok
        ? null
        : {
            message: this.error?.message || reason || "Incomplete worker turn",
            code: this.error?.code ?? null,
          },
      usage: this.usage(),
      user_input: this.userInput,
    });
  }
}
