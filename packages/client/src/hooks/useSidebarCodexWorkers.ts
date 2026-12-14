import { isClaudeProviderName } from "@yep-anywhere/shared";
import { useEffect, useMemo, useState } from "react";
import type { GlobalSessionItem } from "../api/client";
import { fetchJSON } from "../api/sourceApiFetch";
import { useClientSummarySourceKey } from "../lib/clientSummarySourceKey";

export interface SidebarCodexWorker {
  launches?: WorkerLaunch[];
  parentId: string;
  id: string;
  projectId: string;
  title: string;
  updatedAt: string;
}

const empty: SidebarCodexWorker[] = [];

// Share successful parent refreshes with the sidebar, including resumed threads
// whose session ids have not changed. Do not retain data across sources.
type WorkerListener = (
  source: ReturnType<typeof useClientSummarySourceKey>,
  parent: string,
  rows: SidebarCodexWorker[],
) => void;
const listeners = new Set<WorkerListener>();
export const publishWorkers: WorkerListener = (source, parent, rows) => {
  for (const listener of listeners) listener(source, parent, rows);
};

export function useSidebarCodexWorkers(
  rows: readonly GlobalSessionItem[],
  enabled: boolean,
) {
  const sourceKey = useClientSummarySourceKey();
  const [snapshot, setSnapshot] = useState<{
    sourceKey: typeof sourceKey;
    workers: SidebarCodexWorker[];
  }>();
  const parentIds = [
    ...new Set(
      rows
        .filter((row) => isClaudeProviderName(row.provider) && !row.isArchived)
        .map(({ id }) => id),
    ),
  ]
    .sort()
    .join("\n");
  const codexIds = rows
    .filter((row) => row.provider === "codex")
    .map(({ id }) => id)
    .sort()
    .join("\n");

  useEffect(() => {
    if (!enabled || !parentIds) return;
    // A new Codex row may be the first catalogue observation of a worker.
    void codexIds;
    const controller = new AbortController();
    const parents = parentIds.split("\n");
    const refreshed = new Map<string, SidebarCodexWorker[]>();
    const update: WorkerListener = (source, parent, rows) => {
      if (source !== sourceKey || !parents.includes(parent)) return;
      refreshed.set(parent, rows);
      setSnapshot((prev) => ({
        sourceKey,
        workers: [
          ...(prev?.sourceKey === sourceKey
            ? prev.workers.filter((w) => w.parentId !== parent)
            : []),
          ...rows,
        ],
      }));
    };
    listeners.add(update);
    const requests: Promise<SidebarCodexWorker[]>[] = [];
    for (let start = 0; start < parents.length; start += 64) {
      const query = new URLSearchParams();
      for (const id of parents.slice(start, start + 64))
        query.append("parent", id);
      requests.push(
        fetchJSON<SidebarCodexWorker[]>(
          `/sessions/sidebar/codex-workers?${query}`,
          {
            signal: controller.signal,
          },
        ),
      );
    }
    void Promise.allSettled(requests).then((results) => {
      if (controller.signal.aborted) return;
      const workers = results.flatMap((result) =>
        result.status === "fulfilled" && Array.isArray(result.value)
          ? result.value
          : [],
      );
      setSnapshot({
        sourceKey,
        workers: [
          ...workers.filter((w) => !refreshed.has(w.parentId)),
          ...[...refreshed.values()].flat(),
        ],
      });
    });
    return () => {
      listeners.delete(update);
      controller.abort();
    };
  }, [sourceKey, enabled, parentIds, codexIds]);

  const workers =
    enabled && snapshot?.sourceKey === sourceKey ? snapshot.workers : empty;
  return useMemo(() => {
    const availableParents = new Set(parentIds.split("\n"));
    const byParent = new Map<string, SidebarCodexWorker[]>();
    const nestedIds = new Set<string>();
    const ambiguous = new Set<string>();
    const owner = new Map<string, string>();
    for (const worker of workers) {
      if (!availableParents.has(worker.parentId)) continue;
      const existing = owner.get(worker.id);
      if (existing && existing !== worker.parentId) ambiguous.add(worker.id);
      owner.set(worker.id, worker.parentId);
    }
    for (const worker of workers) {
      if (
        !availableParents.has(worker.parentId) ||
        ambiguous.has(worker.id) ||
        nestedIds.has(worker.id)
      )
        continue;
      nestedIds.add(worker.id);
      const children = byParent.get(worker.parentId) ?? [];
      children.push(worker);
      byParent.set(worker.parentId, children);
    }
    for (const children of byParent.values()) {
      children.sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      );
    }
    return { byParent, nestedIds };
  }, [parentIds, workers]);
}

export interface WorkerLaunch {
  toolUseId?: string;
  managed?: boolean;
  root?: string;
  startedAt: string;
  status: "running" | "completed" | "failed";
  model?: string;
  duration?: number;
  tokens?: number;
}

export function workerHref(basePath: string, worker: SidebarCodexWorker) {
  return `${basePath}/projects/${encodeURIComponent(worker.projectId)}/sessions/${encodeURIComponent(worker.id)}`;
}

export function workerSummary(worker: SidebarCodexWorker) {
  return {
    id: "worker:" + worker.id,
    parentSessionId: worker.parentId,
    title: worker.title || "Codex worker",
    agentType: "Codex worker",
    updatedAt: worker.updatedAt,
    startedAt: worker.launches?.[0]?.startedAt,
    worker,
  };
}
