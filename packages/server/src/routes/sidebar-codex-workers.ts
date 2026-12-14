import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isYaSessionId } from "@yep-anywhere/shared";
import { Hono } from "hono";
import { principalFor } from "../auth/limitedLaunchPolicy.js";
import type { SessionMetadataService } from "../metadata/SessionMetadataService.js";
import type { RetainedSessionCollections } from "../services/RetainedSessionCollections.js";
import { projectCatalogIdentities } from "../sessions/catalog-identity.js";

const workerSessionId = /^[a-zA-Z0-9_-]{1,128}$/;
const assignmentFile = /^[a-f0-9]{32}\.json$/;

interface Assignment {
  tool_use_id?: string;
  transport?: string;
  root?: string;
  created_at?: number;
  status?: string;
  worker_status?: string;
  requested_model?: string;
  duration_seconds?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  claude_session_id?: unknown;
  codex_session_id?: unknown;
}

async function workerThreads(stateDir: string, claudeId: string) {
  const jobsDir = join(stateDir, claudeId, "jobs");
  const files = await readdir(jobsDir, { withFileTypes: true }).catch(() => []);
  const threads = new Map<string, Assignment[]>();
  for (const file of files) {
    if (!file.isFile() || !assignmentFile.test(file.name)) continue;
    try {
      const job: Assignment | null = JSON.parse(
        await readFile(join(jobsDir, file.name), "utf8"),
      );
      const threadId = job?.codex_session_id;
      if (
        job?.claude_session_id === claudeId &&
        typeof threadId === "string" &&
        workerSessionId.test(threadId)
      ) {
        const jobs = threads.get(threadId) ?? [];
        jobs.push(job);
        threads.set(threadId, jobs);
      }
    } catch {
      // Receipts may be removed concurrently. Other assignments still apply.
    }
  }
  return threads;
}

export function createSidebarCodexWorkerRoutes(
  catalog: Pick<RetainedSessionCollections, "readNativeRows"> | undefined,
  metadata: SessionMetadataService | undefined,
  stateDir = join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "codex-worker",
    "sessions",
  ),
) {
  const routes = new Hono();
  routes.get("/codex-worker/version", (c) =>
    principalFor(c).kind === "superuser"
      ? c.json({ version: 1 })
      : c.json({ error: "Owner required" }, 403),
  );
  routes.get("/sidebar/codex-workers", async (c) => {
    c.header("Cache-Control", "no-store");
    if (principalFor(c).kind !== "superuser") {
      return c.json(
        { error: "Codex worker assignments require owner access" },
        403,
      );
    }
    const parents = [...new Set(c.req.queries("parent") ?? [])];
    if (parents.length > 64 || !parents.every(isYaSessionId)) {
      return c.json({ error: "Invalid Claude session IDs" }, 400);
    }
    if (!catalog || parents.length === 0) return c.json([]);

    const identities = parents.map((parentId) => ({
      parentId,
      identity: metadata?.identities.resolveYa(parentId),
    }));
    const missingIdentity = identities.flatMap(({ parentId, identity }) =>
      identity ? [] : [parentId],
    );
    const legacyRows = missingIdentity.length
      ? await catalog.readNativeRows(missingIdentity)
      : [];
    const legacy = new Set(
      legacyRows
        .filter((row) => row.catalogFamily === "claude")
        .map((row) => row.sessionId),
    );
    const assignments = await Promise.all(
      identities.map(async ({ parentId, identity }) => {
        const nativeId =
          identity?.native?.family === "claude"
            ? identity.native.id
            : !identity && legacy.has(parentId)
              ? parentId
              : undefined;
        return {
          parentId,
          ids:
            nativeId && workerSessionId.test(nativeId)
              ? await workerThreads(stateDir, nativeId)
              : new Map<string, Assignment[]>(),
        };
      }),
    );
    const threadIds = [
      ...new Set(assignments.flatMap(({ ids }) => [...ids.keys()])),
    ];
    if (threadIds.length === 0) return c.json([]);

    const rows = (await catalog.readNativeRows(threadIds)).filter(
      (row) => row.catalogFamily === "codex",
    );
    const ambiguous = new Set<string>();
    const observed = new Set<string>();
    for (const row of rows) {
      if (observed.has(row.sessionId)) ambiguous.add(row.sessionId);
      observed.add(row.sessionId);
    }
    const projected = await projectCatalogIdentities(
      rows.filter((row) => !ambiguous.has(row.sessionId)),
      metadata,
      c.req.raw.signal,
    );
    const workers = new Map(
      projected.flatMap((row) => {
        const info = metadata?.getMetadata(row.sessionId);
        if (info?.isArchived) return [];
        return [
          [
            row.nativeSessionId,
            {
              id: row.sessionId,
              projectId: info?.workingProjectId ?? row.projectId,
              title: (info?.customTitle || row.title || "").slice(0, 200),
              updatedAt: row.updatedAt,
            },
          ],
        ] as const;
      }),
    );
    return c.json(
      assignments.flatMap(({ parentId, ids }) =>
        [...ids].flatMap(([id, jobs]) => {
          const worker = workers.get(id);
          if (!worker) return [];
          const launches = jobs
            .flatMap((job) => {
              if (
                typeof job.created_at !== "number" ||
                !Number.isFinite(new Date(job.created_at * 1000).getTime())
              )
                return [];
              return [
                {
                  toolUseId:
                    typeof job.tool_use_id === "string"
                      ? job.tool_use_id
                      : undefined,
                  managed: job.transport === "yepanywhere" ? true : undefined,
                  startedAt: new Date(job.created_at * 1000).toISOString(),
                  status:
                    job.status === "running"
                      ? "running"
                      : (job.worker_status ?? job.status) === "completed"
                        ? "completed"
                        : "failed",
                  root: typeof job.root === "string" ? job.root : undefined,
                  model:
                    typeof job.requested_model === "string"
                      ? job.requested_model
                      : undefined,
                  duration:
                    typeof job.duration_seconds === "number"
                      ? job.duration_seconds
                      : undefined,
                  tokens:
                    typeof job.usage?.input_tokens === "number" &&
                    typeof job.usage.output_tokens === "number"
                      ? job.usage.input_tokens + job.usage.output_tokens
                      : undefined,
                },
              ];
            })
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
          return [
            { parentId, ...worker, ...(launches.length ? { launches } : {}) },
          ];
        }),
      ),
    );
  });
  return routes;
}
