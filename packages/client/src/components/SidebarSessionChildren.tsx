import { Link, useLocation } from "react-router-dom";
import {
  workerSummary,
  workerHref,
  type SidebarCodexWorker,
} from "../hooks/useSidebarCodexWorkers";
import { useI18n } from "../i18n";
import {
  providerChildActivityLevels,
  providerChildSessionHref,
  providerChildTitle,
} from "../lib/providerChildSessions";
import { formatBriefAge } from "../lib/sessionAge";
import type { ProviderChildSessionSummary } from "../types";
import styles from "./SessionListItem.module.css";

export function SidebarSessionChildren({
  id,
  basePath,
  projectId,
  sessionId,
  providerChildren,
  codexWorkers = [],
  onNavigate,
  clearPreview,
}: {
  id: string;
  basePath: string;
  projectId: string;
  sessionId: string;
  providerChildren: ProviderChildSessionSummary[];
  codexWorkers?: readonly SidebarCodexWorker[];
  onNavigate?: () => void;
  clearPreview: () => void;
}) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  if (!codexWorkers.length) return null; // without workers the upstream list
  const activity = providerChildActivityLevels([
    ...providerChildren,
    ...codexWorkers.map(workerSummary),
  ]);
  const children = [
    ...providerChildren.map((child) => ({
      start: child.startedAt ?? child.updatedAt,
      key: `agent:${child.id}`,
      href: providerChildSessionHref(basePath, projectId, sessionId, child.id),
      title: providerChildTitle(child, t("providerChildFallback")),
      type: child.agentType,
      age: formatBriefAge(child.updatedAt),
      activity: activity.get(child.id) ?? "older",
      current: false,
    })),
    ...codexWorkers.map((worker) => ({
      start: worker.launches?.[0]?.startedAt ?? worker.updatedAt,
      key: `worker:${worker.id}`,
      href: workerHref(basePath, worker),
      title: worker.title || "Codex worker",
      type: "Codex worker",
      age: formatBriefAge(worker.updatedAt),
      activity: activity.get("worker:" + worker.id) ?? "older",
      current: pathname === workerHref(basePath, worker),
    })),
  ].sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  return (
    <ul
      id={id}
      className={styles.providerChildrenOutline}
      aria-label={t("sidebarChildSessions")}
      onPointerEnter={(event) => {
        event.stopPropagation();
        clearPreview();
      }}
    >
      {children.map((child) => (
        <li key={child.key} className={styles.providerChildrenOutlineItem}>
          <Link
            to={child.href}
            className={styles.providerChildrenOutlineLink}
            aria-current={child.current ? "page" : undefined}
            title={
              child.age
                ? `${child.title} — ${t("providerChildActivityAge", { age: child.age })}`
                : child.title
            }
            onClick={(event) => {
              event.stopPropagation();
              if (
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey
              ) {
                onNavigate?.();
              }
            }}
            onAuxClick={(event) => event.stopPropagation()}
          >
            <span
              className={`${styles.providerChildrenActivity} ${
                child.activity === "latest"
                  ? styles.providerChildrenActivityLatest
                  : child.activity === "recent"
                    ? styles.providerChildrenActivityRecent
                    : ""
              }`}
              data-activity={child.activity}
              aria-hidden
            />
            <span className={styles.providerChildrenOutlineTitle}>
              {child.title}
            </span>
            {child.type && child.type !== child.title && (
              <span className={styles.providerChildrenOutlineType}>
                {child.type}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
