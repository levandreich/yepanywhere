# Local fork

Keep `main` aligned with upstream and develop local changes on `local`.
Update with `git fetch upstream`, fast-forward the mirror branch and merge
`upstream/main` into `local`; resolve conflicts and validate before deployment.
Never push changes to the upstream repository.

Local behavior: completed codex-worker CHECKPOINT and research/implementation
JSON reports render as cards with the exact source available. codex-worker
assignments run as Codex sessions: the ticket is claimed by the `[ya-worker:<id>]`
marker, the assignment is shown as a card in the parent Claude transcript and
nested under that session in the sidebar. Worker protocol version 2: the
server renames `request.json` to `claimed.json`, writes `active.json`
(thread, turn), appends checkpoints to `checkpoints.jsonl` and finishes with
`done.json` (ok, final, error code, usage, user input); a `cancel` file or the
exit of the runner pid interrupts the turn. Codex hook warnings are shown as
system messages. Other text stays unchanged.

For the assignment lifecycle and sidebar input records, see
[Local Claude worker sessions](codex-workers.md#local-claude-worker-sessions).

Local logic lives in local files; upstream files only carry short hook points.
Keep it that way: do not move logic into upstream files and do not raise
`scripts/source-file-budgets.json` (keep it identical to upstream).

## Hook points in upstream files

On a merge conflict keep the upstream version and re-apply the hook.

Server:

- `sdk/providers/codex-session.ts` — `startCodexUserTurn` call wrapped in
  `withWorker` (`codex-worker-turn.ts`).
- `sdk/providers/codex-live-event-conversion.ts` — `hook/completed` case calls
  `convertHookWarnings` (`codex-hook-warnings.ts`).
- `routes/global-sessions.ts` — mounts `sidebar-codex-workers.ts` routes.
- `sessions/claude-child-source.ts`, `ProviderChildRelationshipService.ts`,
  `SessionRelationshipStore.ts`, `shared/src/app-types.ts` — `startedAt` of
  Claude children, used to order children by launch.

Client:

- `components/RenderItemComponent.tsx` — `WorkerCard` wraps the rendered
  `tool_call` content.
- `components/MessageList.tsx` — `WorkerCalls` context passed to
  `projectConversationView` as `workerCalls` (`lib/sessionDetail/conversationView.ts`
  keeps worker calls out of activity groups).
- `pages/SessionPage.tsx` — `content` wrapped in `CodexWorkerProvider`.
- `components/Sidebar.tsx` — `useSidebarCodexWorkers`, nested worker sessions
  are skipped, `codexWorkers` passed to `SessionListItem`.
- `components/SessionListItem.tsx` — `codexWorkers` prop; with workers the
  children list is `SidebarSessionChildren`, otherwise the upstream list.
  `sessionListItemPropsEqual.ts` compares `codexWorkers` by value.
- `components/ProviderChildSessionControl.tsx` — `useProviderChildrenWithWorkers`
  merges and counts native children and workers. `providerChildWithWorkerHref`
  links to the selected child.
- `components/ProviderChildSessionDetail.tsx` — `useWorkerTranscript` loads
  the worker's Codex transcript, and `withKey` in the same module resets
  the detail when the selected child changes.
- `components/blocks/TextBlock.tsx` — `WorkerReport` card.
- `i18n/en.json` — local keys.

`pnpm source:budgets` reports the hook lines in `MessageList.tsx` and
`SessionPage.tsx` as over budget; this is expected and not a reason to raise
the budget.

## Check after merge

```bash
cd packages/server && npx vitest run test/sdk/providers/codex-worker-turn.test.ts test/sdk/providers/codex-hook-warning.test.ts test/routes/sidebar-codex-workers.test.ts && npx tsc --noEmit
cd ../client && npx vitest run \
  src/components/__tests__/Sidebar.test.tsx \
  src/components/__tests__/SidebarCodexWorkers.test.tsx \
  src/components/__tests__/SidebarSessionChildren.test.tsx \
  src/contexts/CodexWorkers.test.ts \
  src/components/blocks/__tests__/TextBlock.test.tsx \
  src/components/blocks/__tests__/WorkerReport.test.tsx \
  src/components/__tests__/ProviderChildSessionControl.test.tsx \
  src/pages/__tests__/ProviderChildSessionPage.test.tsx && npx tsc --noEmit
```

Then build shared, client and server.

Provider settings, network routing and service supervision are managed outside
this repository. Do not copy session transcripts, authentication files, or
machine-specific credentials into this fork.
