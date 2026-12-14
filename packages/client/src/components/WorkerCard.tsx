import { useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { WorkerCalls, type WorkerCall } from "../contexts/CodexWorkers";
import { workerHref } from "../hooks/useSidebarCodexWorkers";
import { useRemoteBasePath } from "../hooks/useRemoteBasePath";
import { useI18n } from "../i18n";
import { ProviderChildSessionDetail } from "./ProviderChildSessionDetail";
import { Badge } from "./ui/Badge";
import { ButtonBase, buttonClassName } from "./ui/Button";
import styles from "./renderers/tools/TaskRenderer.module.css";
import task from "./renderers/tools/TaskPresentation.module.css";

export function WorkerCard({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const entry = useContext(WorkerCalls).get(id);
  if (!entry) return children;
  return <MatchedWorkerCard entry={entry}>{children}</MatchedWorkerCard>;
}
function MatchedWorkerCard({
  entry,
  children,
}: {
  entry: WorkerCall;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const base = useRemoteBasePath();
  const { t } = useI18n();

  const { worker, launch } = entry;
  return (
    <div
      className={task.taskInline}
      data-task-inline
      data-expanded={open || undefined}
      data-tool-status={launch.status}
    >
      <div className={styles.headerRow}>
        <ButtonBase
          className={task.taskInlineHeader + " " + styles.expandButton}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className={task.taskExpandIcon}>{open ? "▼" : "▶"}</span>
          <Badge tone="info" size="small" className={task.taskAgentType}>
            codex-worker
          </Badge>
          <span className={task.taskInlineTitle}>{worker.title}</span>
          {launch.model && (
            <Badge size="small" className={task.taskModel}>
              {launch.model}
            </Badge>
          )}
          <Badge
            tone={
              launch.status === "failed"
                ? "danger"
                : launch.status === "running"
                  ? "info"
                  : "neutral"
            }
            size="small"
          >
            {launch.status}
          </Badge>
          <span className={task.taskStats}>
            {[
              launch.duration != null
                ? Math.round(launch.duration) + "s"
                : null,
              launch.tokens != null
                ? launch.tokens.toLocaleString() + " tokens"
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </ButtonBase>
        <Link
          className={buttonClassName({
            variant: "ghost",
            size: "small",
            className: styles.openPage,
          })}
          to={workerHref(base, worker)}
        >
          {t("providerChildOpen")}
        </Link>
      </div>
      {open && (
        <div className={task.taskInlineContent}>
          {children}
          <ProviderChildSessionDetail
            projectId={worker.projectId}
            sessionId={worker.id}
            agentId={worker.id}
            worker={worker}
          />
        </div>
      )}
    </div>
  );
}
