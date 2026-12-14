import { lazy, Suspense } from "react";
import type { MessageListProps } from "./MessageList";
import { SessionViewerTranscriptGate } from "./SessionManagedViewer";
import { SessionRouteModuleFallback } from "./SessionRouteModuleFallback";
import { loadMessageListModule } from "../lib/sessionRouteModules";

const LazyMessageList = lazy(() =>
  loadMessageListModule().then(({ MessageList }) => ({
    default: MessageList,
  })),
);
export function MessageList(props: MessageListProps) {
  return (
    <SessionViewerTranscriptGate>
      <Suspense
        fallback={<SessionRouteModuleFallback label="sessionLoading" />}
      >
        <LazyMessageList {...props} />
      </Suspense>
    </SessionViewerTranscriptGate>
  );
}
