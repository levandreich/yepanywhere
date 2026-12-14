import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import * as sourceApiFetch from "../../api/sourceApiFetch";
import type { SidebarCodexWorker } from "../../hooks/useSidebarCodexWorkers";
import { I18nProvider } from "../../i18n";
import { Sidebar } from "../Sidebar";

let sessions: ReturnType<typeof makeSession>[] = [];

vi.mock("../../contexts/ToastContext", () => ({
  useToastContext: () => ({ showToast: vi.fn() }),
}));

vi.mock("../../hooks/useSidebarSessionRecords", () => ({
  useSidebarSessionRecords: () => ({
    globalQueryRecords: sessions,
    starredSessionRecords: [],
    categorizedSessionRecords: [],
  }),
}));

vi.mock("../../hooks/useProcesses", () => ({
  useProcesses: () => ({ processes: [], terminatedProcesses: [] }),
}));

vi.mock("../../hooks/useServerSettings", () => ({
  useServerSettings: () => ({ settings: {} }),
}));

vi.mock("../SessionListItem", () => ({
  SessionListItem: ({
    sessionId,
    title,
    codexWorkers,
  }: {
    sessionId: string;
    title: string;
    codexWorkers?: readonly SidebarCodexWorker[];
  }) => (
    <li data-testid={`session-${sessionId}`}>
      {title}
      {codexWorkers?.map(({ id, title }) => (
        <span key={id} data-testid={`worker-${id}`}>
          {title}
        </span>
      ))}
    </li>
  ),
}));

function makeSession(id: string, updatedAt: string, provider = "claude") {
  return {
    id,
    projectId: "project-1",
    projectName: "Project",
    title: `Session ${id}`,
    createdAt: updatedAt,
    updatedAt,
    messageCount: 1,
    ownership: { owner: "none" },
    provider,
    isArchived: false,
    isStarred: false,
  };
}

afterEach(cleanup);

it("nests a Codex worker when its Claude parent is available", async () => {
  const updatedAt = new Date().toISOString();
  const parent = makeSession("parent", updatedAt);
  const worker = makeSession("worker", updatedAt, "codex");
  sessions = [parent, worker];
  const originalFetch = sourceApiFetch.fetchJSON;
  using fetch = vi.spyOn(sourceApiFetch, "fetchJSON").mockImplementation(
    async <T,>(path: string, options?: RequestInit): Promise<T> =>
      path === "/sessions/sidebar/codex-workers?parent=parent"
        ? ([
            {
              parentId: "parent",
              id: "worker",
              projectId: "project-1",
              title: "Worker task",
              updatedAt,
            },
          ] as T)
        : originalFetch<T>(path, options),
  );
  const sidebar = () => (
    <MemoryRouter>
      <I18nProvider>
        <Sidebar
          isOpen={true}
          onClose={() => {}}
          onNavigate={() => {}}
          isDesktop={true}
          isCollapsed={false}
        />
      </I18nProvider>
    </MemoryRouter>
  );
  const view = render(sidebar());
  const nested = await within(
    screen.getByTestId("session-parent"),
  ).findByTestId("worker-worker");
  expect(fetch).toHaveBeenCalledWith(
    "/sessions/sidebar/codex-workers?parent=parent",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(nested.textContent).toBe("Worker task");
  expect(screen.queryByTestId("session-worker")).toBeNull();

  sessions = [worker];
  view.rerender(sidebar());
  expect(screen.getByTestId("session-worker")).toBeDefined();
});
