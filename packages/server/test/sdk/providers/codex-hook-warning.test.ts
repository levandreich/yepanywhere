import { expect, it } from "vitest";
import {
  convertNotificationToSDKMessages,
  createLiveEventState,
} from "../../../src/sdk/providers/codex-live-event-conversion.js";
it("preserves separate warnings without exposing other hook output", () => {
  const convert = (run: unknown) =>
    convertNotificationToSDKMessages(
      { method: "hook/completed", params: { turnId: "turn", run } },
      "s",
      new Map(),
      createLiveEventState(),
    );
  expect(convert(null)).toEqual([]);
  const messages = convert({
    id: "run",
    entries: [
      null,
      { kind: "info", text: "internal" },
      { kind: "warning", text: "first" },
      { kind: "warning", text: "second" },
    ],
  });
  expect(messages).toMatchObject([
    { level: "warning", content: "first" },
    { level: "warning", content: "second" },
  ]);
  expect(new Set(messages.map((m) => m.uuid)).size).toBe(2);
});
