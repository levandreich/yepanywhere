import { type ComponentType, useEffect } from "react";
import { useCurrentSourceRuntime } from "../contexts/SourceRuntimeContext";
import { useI18n } from "../i18n";
import type { AgentSession } from "../types";
import type { SidebarCodexWorker } from "./useSidebarCodexWorkers";

export function withKey<
  Props extends {
    projectId: string;
    sessionId: string;
    agentId: string;
    worker?: SidebarCodexWorker;
  },
>(Detail: ComponentType<Props>) {
  return function KeyedSessionDetail(props: Props) {
    const { projectId, sessionId, agentId, worker } = props;
    return (
      <Detail
        key={JSON.stringify([projectId, sessionId, agentId, worker?.id])}
        {...props}
      />
    );
  };
}

export function useWorkerTranscript(
  worker: SidebarCodexWorker | undefined,
  setContent: (content: AgentSession) => void,
  setError: (error: string | null) => void,
  setLoading: (loading: boolean) => void,
) {
  const { api: sourceApi } = useCurrentSourceRuntime();
  const { t } = useI18n();

  useEffect(() => {
    if (!worker) return;
    const { projectId, id, title, launches } = worker;
    const status = launches?.[0]?.status ?? "completed";
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError(null);

    function refresh() {
      void sourceApi
        .getSession({ projectId, sessionId: id, tailCompactions: 2 })
        .then((data) => {
          if (cancelled) return;
          setContent({
            messages: data.messages,
            agentType: "Codex worker",
            spawnDepth: 1,
            description: title,
            status,
          });
          setError(null);
        })
        .catch((loadError: unknown) => {
          if (cancelled) return;
          setError(
            loadError instanceof Error
              ? loadError.message
              : t("providerChildPageNotFound"),
          );
        })
        .finally(() => {
          if (cancelled) return;
          setLoading(false);
          if (status === "running") timer = setTimeout(refresh, 4000);
        });
    }

    refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sourceApi, t, worker, setContent, setError, setLoading]);
}
