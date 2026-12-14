# Local Codex sessions

Warnings from completed Codex hooks appear as system notices in the live
session. They leave the submitted prompt and turn status unchanged.

## Local Claude worker sessions

Local `codex-worker` assignments run as YA-owned Codex sessions. Each launch
links to its originating Claude tool call and appears alongside native provider
subagents in the conversation, subagent detail, and sidebar. The newest child
activity sorts first. Resuming an assignment retains its Codex thread and YA
identity. A clarification is a stop followed by a resumed launch; a cancel
file or the exit of the local runner process interrupts only the assignment's
active native turn.

Only an assignment with a live, single-use local ticket receives the worker's
structured output schema and permission mode. Ordinary Codex turns retain
their normal output. Each launch reports its thread and turn as soon as the
turn starts, appends worker checkpoints as they arrive and finishes with one
result: success, final report, error code and message, turn token usage and
any user messages sent to the worker during the turn. A failed, interrupted or
incomplete turn cannot publish a successful worker report; the local runner
retains independent Git verification and quota policy.

The sidebar reads the runner's assignment records: `created_at`, `status`,
`worker_status`, `tool_use_id`, `transport`, `root`, `requested_model`,
`duration_seconds` and `usage` with `input_tokens` and `output_tokens`.
