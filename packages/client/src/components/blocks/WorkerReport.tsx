import { useI18n } from "../../i18n";
import styles from "./WorkerReport.module.css";

const checkpoint = ["reviewed", "findings", "checks", "remaining"] as const;
const research = [
  "status",
  "summary",
  "findings",
  "recommendations",
  "checks",
  "blockers",
] as const;
const implementation = [
  "status",
  "summary",
  "changed_files",
  "checks",
  "blockers",
] as const;
const statusLabels = {
  done: "workerReportDone",
  partial: "workerReportPartial",
  blocked: "workerReportBlocked",
  no_changes: "workerReportNoChanges",
} as const;
const sectionLabels = {
  reviewed: "workerReportReviewed",
  findings: "workerReportFindings",
  recommendations: "workerReportRecommendations",
  changed_files: "workerReportChangedFiles",
  checks: "workerReportChecks",
  blockers: "workerReportBlockers",
  remaining: "workerReportRemaining",
} as const;

type Section = keyof typeof sectionLabels;
type Status = keyof typeof statusLabels;
type Report = {
  progress: boolean;
  status?: Status;
  summary?: string;
  sections: { key: Section; items: string[] }[];
};

function exactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function parseWorkerReport(text: string): Report | null {
  if (text.length > 200000) return null;
  const trimmed = text.trim();
  const progress = trimmed.startsWith("CHECKPOINT ");
  const raw = progress ? trimmed.slice("CHECKPOINT ".length) : trimmed;
  if (!raw.startsWith("{") || !raw.endsWith("}")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const value = parsed as Record<string, unknown>;
  const keys = progress
    ? checkpoint
    : exactKeys(value, research)
      ? research
      : implementation;
  if (!exactKeys(value, keys)) return null;
  const status = value.status;
  const summary = value.summary;
  if (
    !progress &&
    (typeof status !== "string" ||
      !Object.hasOwn(statusLabels, status) ||
      typeof summary !== "string")
  ) {
    return null;
  }
  const sections: Report["sections"] = [];
  for (const key of keys) {
    if (key === "status" || key === "summary") continue;
    const items = value[key];
    if (
      !Array.isArray(items) ||
      !items.every((item) => typeof item === "string")
    )
      return null;
    if (items.length) sections.push({ key, items });
  }
  return progress
    ? { progress, sections }
    : {
        progress,
        sections,
        status: status as Status,
        summary: summary as string,
      };
}

export function WorkerReport({ report, raw }: { report: Report; raw: string }) {
  const { t } = useI18n();
  return (
    <div
      className={styles.root}
      data-cw-report={report.progress ? "checkpoint" : "final"}
    >
      <header className={styles.heading}>
        <strong>
          {t(report.progress ? "workerReportProgress" : "workerReportTitle")}
        </strong>
        {report.status && (
          <span className={styles.status} data-status={report.status}>
            {t(statusLabels[report.status])}
          </span>
        )}
      </header>
      {report.summary && <p className={styles.summary}>{report.summary}</p>}
      {report.sections.map(({ key, items }) => (
        <section className={styles.section} key={key}>
          <h4>{t(sectionLabels[key])}</h4>
          <ul>
            {items.map((item, index) => (
              <li key={`${index}:${item}`}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
      <details className={styles.raw}>
        <summary>{t("workerReportRaw")}</summary>
        <pre>{raw}</pre>
      </details>
    </div>
  );
}
