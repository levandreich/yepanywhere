import {
  createContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { fetchJSON } from "../api/sourceApiFetch";
import { useActingPrincipal } from "../hooks/useActingPrincipal";
import { useClientSummarySourceKey } from "../lib/clientSummarySourceKey";
import { publishWorkers } from "../hooks/useSidebarCodexWorkers";
import type { Message } from "../types";
import type {
  SidebarCodexWorker,
  WorkerLaunch,
} from "../hooks/useSidebarCodexWorkers";

const empty: SidebarCodexWorker[] = [];
export const CodexWorkers = createContext(empty);
export type WorkerCall = { worker: SidebarCodexWorker; launch: WorkerLaunch };
export const WorkerCalls = createContext(new Map<string, WorkerCall>());

// Background Bash results contain a Claude task id, not a Codex thread id.
// Pair launches within the same parent, never reusing a call.
export function matchWorkerCalls(
  messages: readonly Message[],
  workers: SidebarCodexWorker[],
) {
  const result = new Map<string, WorkerCall>();
  if (!workers.length) return result;
  for (const worker of workers) {
    for (const launch of worker.launches ?? []) {
      if (launch.toolUseId) result.set(launch.toolUseId, { worker, launch });
    }
  }
  if (workers.every((w) => w.launches?.every((l) => l.managed || l.toolUseId)))
    return result;
  const calls = new Map<string, { time: number; cwd?: string }>();
  for (const msg of messages) {
    const content = msg.message?.content ?? msg.content;
    if (!msg.timestamp || !Array.isArray(content)) continue;
    for (const block of content) {
      if (
        block.type !== "tool_use" ||
        block.name !== "Bash" ||
        typeof block.id !== "string" ||
        result.has(block.id)
      )
        continue;
      const command = (block.input as { command?: unknown })?.command;
      if (
        typeof command === "string" &&
        /codex-worker\/scripts\/run\.py(?:\s|$)/.test(command)
      ) {
        const cwd = command.match(
          /(?:^|\s)--cwd(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/,
        );
        calls.set(block.id, {
          time: Date.parse(msg.timestamp),
          cwd: cwd?.[1] ?? cwd?.[2] ?? cwd?.[3],
        });
      }
    }
  }
  const launches = workers
    .flatMap((worker) =>
      (worker.launches ?? [])
        .filter((l) => !l.managed && !l.toolUseId)
        .map((launch) => ({ worker, launch })),
    )
    .sort((a, b) => a.launch.startedAt.localeCompare(b.launch.startedAt));
  for (const item of launches) {
    const start = Date.parse(item.launch.startedAt);
    let best: string | undefined;
    let distance = 30000;
    let matchedRoot = false;
    for (const [id, { time, cwd }] of calls) {
      const root = item.launch.root;
      const exact = Boolean(
        root && cwd && (cwd === root || cwd.startsWith(root + "/")),
      );
      if (matchedRoot && !exact) continue;
      if (root && cwd?.startsWith("/") && !exact) continue;
      const delta = start - time;
      if (
        delta >= -1000 &&
        delta < 30000 &&
        ((exact && !matchedRoot) || Math.abs(delta) < distance)
      ) {
        matchedRoot = exact;
        best = id;
        distance = Math.abs(delta);
      }
    }
    if (best) {
      result.set(best, item);
      calls.delete(best);
    }
  }
  return result;
}

export function CodexWorkerProvider({
  parent,
  active,
  messages,
  children,
}: {
  parent?: string;
  active: boolean;
  messages: readonly Message[];
  children: ReactNode;
}) {
  const { principal, resolved } = useActingPrincipal();
  const source = useClientSummarySourceKey();
  const id = resolved && principal.username === null ? parent : undefined;
  const [snapshot, setSnapshot] = useState<{
    source: typeof source;
    id: string;
    rows: SidebarCodexWorker[];
  }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string | undefined;
    async function refresh(parentId: string) {
      try {
        const rows = await fetchJSON<SidebarCodexWorker[]>(
          "/sessions/sidebar/codex-workers?parent=" +
            encodeURIComponent(parentId),
          { signal: controller.signal },
        );
        if (controller.signal.aborted || !Array.isArray(rows)) return;
        const key = JSON.stringify(rows);
        if (last !== key) {
          last = key;
          setSnapshot({ source, id: parentId, rows });
          publishWorkers(source, parentId, rows);
        }
        if (active || rows.some((w) => w.launches?.[0]?.status === "running"))
          timer = setTimeout(() => void refresh(parentId), 4000);
      } catch {
        if (!controller.signal.aborted && (active || last !== undefined))
          timer = setTimeout(() => void refresh(parentId), 8000);
      }
    }
    void refresh(id);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, source, active]);
  const rows =
    snapshot && snapshot.source === source && snapshot.id === id
      ? snapshot.rows
      : empty;
  const calls = useMemo(
    () => matchWorkerCalls(messages, rows),
    [messages, rows],
  );
  return (
    <CodexWorkers.Provider value={rows}>
      <WorkerCalls.Provider value={calls}>{children}</WorkerCalls.Provider>
    </CodexWorkers.Provider>
  );
}
