import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toUrlProjectId } from "@yep-anywhere/shared";
import { expect, it } from "vitest";
import { createSidebarCodexWorkerRoutes } from "../../src/routes/sidebar-codex-workers.js";
import type { SessionCatalogRow } from "../../src/sessions/catalog-types.js";

it("links Codex worker assignments to their Claude parent through the catalog", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sidebar-codex-workers-"));
  const parent = "claude-parent";
  const updatedAt = "2026-12-01T10:00:00.000Z";
  const projectId = toUrlProjectId("/worker-project");
  const row = (
    sessionId: string,
    catalogFamily: "claude" | "codex",
  ): SessionCatalogRow => ({
    sessionId,
    catalogFamily,
    storeKey: "/fixture",
    projectId,
    projectPath: "/worker-project",
    projectIdentityKey: "/worker-project",
    updatedAt,
    title: "Worker task",
    fidelity: "head",
    sourceVersion: "fixture",
    location: { kind: "provider", recordId: sessionId },
  });
  const rows = [
    row(parent, "claude"),
    row("worker", "codex"),
    row("unrelated", "codex"),
  ];
  const routes = createSidebarCodexWorkerRoutes(
    {
      readNativeRows: async (ids) =>
        rows.filter(({ sessionId }) => ids.includes(sessionId)),
    },
    undefined,
    dir,
  );
  try {
    const jobs = join(dir, parent, "jobs");
    await mkdir(jobs, { recursive: true });
    for (const [index, claudeId, codexId] of [
      [1, parent, "worker"],
      [2, parent, "worker"],
      [5, parent, "worker"],
      [3, "different-parent", "unrelated"],
      [4, parent, "missing-thread"],
    ] as const) {
      await writeFile(
        join(jobs, `${String(index).padStart(32, "0")}.json`),
        JSON.stringify({
          claude_session_id: claudeId,
          codex_session_id: codexId,
          created_at: index,
          status:
            index === 2 ? "running" : index === 5 ? "completed" : "accepted",
          worker_status: index === 1 ? "completed" : undefined,
          ...(index === 5
            ? {
                tool_use_id: "toolu_1",
                transport: "yepanywhere",
                root: "/worker-project",
                requested_model: "gpt-5",
                duration_seconds: 12,
                usage: { input_tokens: 4, output_tokens: 3 },
              }
            : {}),
        }),
      );
    }

    const response = await routes.request(
      `/sidebar/codex-workers?parent=${parent}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      {
        parentId: parent,
        id: "worker",
        projectId,
        title: "Worker task",
        launches: [
          {
            toolUseId: "toolu_1",
            managed: true,
            startedAt: new Date(5000).toISOString(),
            status: "completed",
            root: "/worker-project",
            model: "gpt-5",
            duration: 12,
            tokens: 7,
          },
          { startedAt: new Date(2000).toISOString(), status: "running" },
          { startedAt: new Date(1000).toISOString(), status: "completed" },
        ],
        updatedAt,
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
