import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { I18nProvider } from "../../../i18n";
import { TextBlock } from "../TextBlock";

afterEach(cleanup);

it("renders completed worker reports while preserving the original and leaving other JSON alone", () => {
  const raw = JSON.stringify({
    status: "blocked",
    summary: "Review incomplete",
    findings: [],
    recommendations: [],
    checks: ["Check one"],
    blockers: ["DNS"],
  });
  const { container, rerender } = render(
    <I18nProvider>
      <TextBlock text={raw} isStreaming />
    </I18nProvider>,
  );
  expect(container.querySelector("[data-cw-report]")).toBeNull();
  rerender(
    <I18nProvider>
      <TextBlock text={raw} />
    </I18nProvider>,
  );
  const card = container.querySelector("[data-cw-report='final']");
  expect(card).toBeTruthy();
  expect(card?.querySelector("details")?.open).toBe(false);
  expect(card?.querySelector("pre")?.textContent).toBe(raw);
  expect(screen.getByText("Review incomplete")).toBeTruthy();
  expect(screen.getByText("DNS")).toBeTruthy();
  fireEvent.click(
    container.querySelector("[data-text-block-toggle]") as HTMLElement,
  );
  expect(container.querySelector("[data-cw-report]")).toBeNull();
  expect(container.querySelector("[data-text-block-source]")?.textContent).toBe(
    raw,
  );
  rerender(
    <I18nProvider>
      <TextBlock text={'{"status":"blocked"}'} />
    </I18nProvider>,
  );
  expect(container.querySelector("[data-cw-report]")).toBeNull();
});
