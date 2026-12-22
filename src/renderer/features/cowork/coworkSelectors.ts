import { createSelector } from '@reduxjs/toolkit';

import type { CoworkSessionSummary } from '@/features/cowork/coworkTypes';
import type { RootState } from '@/store';

// --- Primitive (identity) selectors ---
// These return stable references for primitive values or existing object refs,
// so useSelector's default === check is enough to skip re-renders.

export const selectCoworkSessions = (state: RootState) => state.cowork.sessions;
export const selectSessionDirectory = (state: RootState) =>
  state.cowork.sessionDirectory ?? state.cowork.sessions;
export const selectCurrentSessionId = (state: RootState) => state.cowork.currentSessionId;
export const selectCurrentSession = (state: RootState) => state.cowork.currentSession;
export const selectIsStreaming = (state: RootState) => state.cowork.isStreaming;
export const selectIsCoworkActive = (state: RootState) => state.cowork.isCoworkActive;
export const selectRemoteManaged = (state: RootState) => state.cowork.remoteManaged;
export const selectCoworkConfig = (state: RootState) => state.cowork.config;
export const selectDraftPrompts = (state: RootState) => state.cowork.draftPrompts;
export const selectDraftCatalogSelection = (state: RootState, draftKey: string) =>
  state.cowork.draftCatalogSelections[draftKey];
export const selectPendingInteractions = (state: RootState) => state.cowork.pendingInteractions;
export const selectUnreadSessionIds = (state: RootState) => state.cowork.unreadSessionIds;
export const selectThinkingExpanded = (state: RootState) => state.cowork.thinkingExpanded;
export const selectToolExpanded = (state: RootState) => state.cowork.toolExpanded;
export const selectSessionRuntimeActivity = (state: RootState) =>
  state.cowork.sessionRuntimeActivity;
export const selectCurrentSessionMainRuntimeRunning = (state: RootState): boolean => {
  const session = state.cowork.currentSession;
  if (!session) return state.cowork.isStreaming;
  return session.id.startsWith('temp-')
    ? session.status === 'running'
    : state.cowork.sessionMainRuntimeActivity[session.id] === true;
};
export const selectCurrentSessionExecutionStart = (state: RootState) => {
  const sessionId = state.cowork.currentSession?.id;
  return sessionId ? state.cowork.sessionExecutionStarts[sessionId] : undefined;
};
export const selectCurrentSessionSubagentActivity = (state: RootState) => {
  const session = state.cowork.currentSession;
  const activity = session ? state.cowork.sessionSubagentRuntimeActivity[session.id] : undefined;
  return activity?.running ? activity : undefined;
};
export const selectSessionRunTimings = (state: RootState) => state.cowork.sessionRunTimings;

// Session Group selectors
export const selectGroups = (state: RootState) => state.cowork.groups;
export const selectExpandedGroupIds = (state: RootState) => state.cowork.expandedGroupIds;

// --- Derived (memoized) selectors ---
// These compute new values from the store and use createSelector to avoid
// returning new object references when the inputs haven't changed.

export const selectIsOpenClawEngine = () => true;

export const selectFirstPendingInteraction = createSelector(
  selectPendingInteractions,
  interactions => interactions[0] ?? null,
);

// Stable empty array reference to avoid unnecessary re-renders
const EMPTY_ATTACHMENTS: RootState['cowork']['draftAttachments'][string] = [];
const EMPTY_BROWSER_ANNOTATIONS: RootState['cowork']['draftBrowserAnnotations'][string] = [];
const EMPTY_SESSIONS: CoworkSessionSummary[] = [];

export const selectDraftAttachments = (state: RootState, draftKey: string) =>
  state.cowork.draftAttachments[draftKey] ?? EMPTY_ATTACHMENTS;

export const selectDraftBrowserAnnotations = (state: RootState, draftKey: string) =>
  state.cowork.draftBrowserAnnotations[draftKey] ?? EMPTY_BROWSER_ANNOTATIONS;

// Session Group derived selectors
export const selectSessionsByGroup = createSelector(
  [selectCoworkSessions, (_: RootState, groupId: string | null) => groupId],
  (sessions, groupId): CoworkSessionSummary[] =>
    sessions.filter(s => s.groupId === groupId) || EMPTY_SESSIONS,
);

export const selectUnGroupedSessions = createSelector(selectCoworkSessions, sessions =>
  sessions.filter(s => !s.groupId),
);

export const selectGroupById = createSelector(
  [selectGroups, (_: RootState, groupId: string) => groupId],
  (groups, groupId) => groups.find(g => g.id === groupId) ?? null,
);

export const selectIsGroupExpanded = createSelector(
  [selectExpandedGroupIds, (_: RootState, groupId: string) => groupId],
  (expandedIds, groupId) => expandedIds.includes(groupId),
);

export const selectGroupSessionCount = createSelector(
  [selectSessionDirectory, (_: RootState, groupId: string) => groupId],
  (sessions, groupId) => sessions.filter(s => s.groupId === groupId).length,
);
