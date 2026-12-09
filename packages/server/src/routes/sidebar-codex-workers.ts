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
  claude_session_id?: unknown;
  codex_session_id?: unknown;
}

async function workerThreads(stateDir: string, claudeId: string) {
  const jobsDir = join(stateDir, claudeId, "jobs");
  const files = await readdir(jobsDir, { withFileTypes: true }).catch(() => []);
  const threads = new Set<string>();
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
        threads.add(threadId);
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
              : [],
        };
      }),
    );
    const threadIds = [...new Set(assignments.flatMap(({ ids }) => [...ids]))];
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
        [...ids].flatMap((id) => {
          const worker = workers.get(id);
          return worker ? [{ parentId, ...worker }] : [];
        }),
      ),
    );
  });
  return routes;
}
