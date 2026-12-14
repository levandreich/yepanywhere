import type { SDKMessage } from "../types.js";

/** Codex hook warnings from `hook/completed`, shown as system messages. */
export function convertHookWarnings(
  raw: unknown,
  sessionId: string,
): SDKMessage[] {
  const params = raw as {
    turnId?: unknown;
    run?: { id?: unknown; entries?: unknown };
  } | null;
  const run = params?.run;
  if (typeof run?.id !== "string" || !Array.isArray(run.entries)) return [];
  const turnId =
    typeof params?.turnId === "string" ? params.turnId : "session";
  return run.entries.flatMap((entry, index): SDKMessage[] => {
    if (entry?.kind !== "warning" || typeof entry.text !== "string") return [];
    return [
      {
        type: "system",
        subtype: "informational",
        level: "warning",
        uuid: `codex-hook-warning-${sessionId}-${turnId}-${run.id}-${index}`,
        session_id: sessionId,
        content: entry.text,
      },
    ];
  });
}
