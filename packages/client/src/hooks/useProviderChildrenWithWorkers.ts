import type { ProviderChildSessionSummary } from "@yep-anywhere/shared";
import { useContext } from "react";
import { CodexWorkers } from "../contexts/CodexWorkers";
import {
  countRecentlyActiveProviderChildren,
  firstDefinedProviderChildren,
  providerChildSessionHref,
} from "../lib/providerChildSessions";
import {
  type SidebarCodexWorker,
  workerHref,
  workerSummary,
} from "./useSidebarCodexWorkers";

export type ProviderChildWithWorker = ProviderChildSessionSummary & {
  worker?: SidebarCodexWorker;
};

export function useProviderChildrenWithWorkers(
  processChildren: ProviderChildSessionSummary[] | undefined,
  childrenFromSession: ProviderChildSessionSummary[] | undefined,
  processState: string | null | undefined,
  nowMs: number,
) {
  const workers = useContext(CodexWorkers);
  const native = firstDefinedProviderChildren(
    processChildren,
    childrenFromSession,
  );
  const children: ProviderChildWithWorker[] = [
    ...native,
    ...workers.map(workerSummary),
  ].sort(
    (a, b) =>
      Date.parse(b.startedAt ?? b.updatedAt) -
      Date.parse(a.startedAt ?? a.updatedAt),
  );
  const activeCount =
    countRecentlyActiveProviderChildren(native, processState, nowMs) +
    workers.filter((w) => w.launches?.[0]?.status === "running").length;
  return { children, activeCount };
}

export function providerChildWithWorkerHref(
  basePath: string,
  projectId: string,
  sessionId: string,
  child: ProviderChildWithWorker,
) {
  return child.worker
    ? workerHref(basePath, child.worker)
    : providerChildSessionHref(basePath, projectId, sessionId, child.id);
}
