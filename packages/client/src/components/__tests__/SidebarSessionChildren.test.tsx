// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { it, expect, afterEach } from "vitest";
import { I18nProvider } from "../../i18n";
import { SidebarSessionChildren } from "../SidebarSessionChildren";

afterEach(cleanup);
it("orders workers and Claude children together by launch, independent of later activity", () => {
  const at = (n: number) => new Date(n * 1000).toISOString();
  render(
    <I18nProvider>
      <MemoryRouter>
        <SidebarSessionChildren
          id="children"
          label="children"
          basePath=""
          projectId="p"
          sessionId="parent"
          clearPreview={() => {}}
          providerChildren={[
            {
              id: "a",
              parentSessionId: "parent",
              title: "Claude",
              startedAt: at(2),
              updatedAt: at(5),
            },
          ]}
          codexWorkers={[1, 3].map((n) => ({
            id: "worker" + n,
            parentId: "parent",
            projectId: "codex",
            title: "Worker " + n,
            updatedAt: at(4),
            launches: [{ startedAt: at(n), status: "completed" as const }],
          }))}
        />
      </MemoryRouter>
    </I18nProvider>,
  );
  expect(
    screen.getAllByRole("link").map((a) => a.getAttribute("href")),
  ).toEqual([
    "/projects/codex/sessions/worker3",
    "/projects/p/sessions/parent/agents/a",
    "/projects/codex/sessions/worker1",
  ]);
});
