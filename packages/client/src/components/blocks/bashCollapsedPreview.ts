import { parseShellToolOutput } from "@yep-anywhere/shared/transcript/shellToolOutput";
import type { ToolCallItem } from "@yep-anywhere/shared/transcript/items";
import {
  getBashResultOutputForRichPreview,
  isBashLikeToolName,
  isRecord,
} from "./toolRowPreviewMetrics";

interface NoOutputBashResult {
  exitCode?: number;
}

export function shouldSuppressBashCollapsedPreview(
  toolName: string,
  input: unknown,
  result: unknown,
  status?: ToolCallItem["status"],
  hasNoOutputBashResult = false,
): boolean {
  if (!isBashLikeToolName(toolName)) {
    return false;
  }

  if (status === "pending") {
    return !hasBashPreviewResult(input);
  }

  return result === undefined || hasNoOutputBashResult;
}

export function getNoOutputBashResult(
  toolName: string,
  result: unknown,
  fallbackContent?: string,
  status?: ToolCallItem["status"],
): NoOutputBashResult | null {
  if (
    !isBashLikeToolName(toolName) ||
    (status !== "complete" && status !== "error")
  ) {
    return null;
  }
  if (result === undefined) {
    return null;
  }
  const bareExitCodeIsEnvelope = status === "error";
  if (
    getBashResultOutputForRichPreview(result, bareExitCodeIsEnvelope).trim()
      .length > 0
  ) {
    return null;
  }
  if (!isRecord(result)) {
    return {
      exitCode: getBashExitCode(
        result,
        fallbackContent,
        bareExitCodeIsEnvelope,
      ),
    };
  }
  if (result.interrupted === true || result.backgroundTaskId !== undefined) {
    return null;
  }
  return {
    exitCode: getBashExitCode(result, fallbackContent, bareExitCodeIsEnvelope),
  };
}

export function getBashExitCode(
  result: unknown,
  fallbackContent?: string,
  bareExitCodeIsEnvelope = false,
): number | undefined {
  if (typeof result === "string") {
    return parseShellToolOutput(result, { bareExitCodeIsEnvelope }).exitCode;
  }

  if (isRecord(result)) {
    const direct = getNumberField(result, [
      "exitCode",
      "exit_code",
      "returnCode",
      "return_code",
      "rc",
    ]);
    if (direct !== undefined) {
      return direct;
    }
    if (typeof result.content === "string") {
      const parsed = parseShellToolOutput(result.content, {
        bareExitCodeIsEnvelope,
      }).exitCode;
      if (parsed !== undefined) {
        return parsed;
      }
    }
  }

  return fallbackContent
    ? parseShellToolOutput(fallbackContent, { bareExitCodeIsEnvelope }).exitCode
    : undefined;
}

function getNumberField(
  record: Record<string, unknown>,
  fieldNames: string[],
): number | undefined {
  for (const fieldName of fieldNames) {
    const value = record[fieldName];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
      return Number.parseInt(value, 10);
    }
  }
  return undefined;
}

function hasBashPreviewResult(input: unknown): boolean {
  return isRecord(input) && input._previewResult !== undefined;
}
