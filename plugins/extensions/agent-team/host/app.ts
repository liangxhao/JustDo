import type { AppMainHost, AppMainRegistration } from '@app-plugin/sdk/main';

import { type AgentTeamKind, settingsRecord } from '../contracts/agentTeamSettings';
import { CollaborationGateway, type CollaborationRoom } from '../contracts/collaboration';
import { TEAM_DISCUSSION_CHANNEL } from '../contracts/teamDiscussion';
import { allowTeamCleanupGatewayRequest, TEAM_CLEANUP_GATEWAY_METHODS } from './cleanupGateway';
import { CollaborationCoordinator } from './collaboration/collaborationCoordinator';
import { AgentTeamSettingsService } from './data/agentTeamSettingsService';
import { CollaborationStore, initializeCollaborationTables } from './data/collaborationStore';
import { initializeTeamDiscussionTables, TeamDiscussionStore } from './data/teamDiscussionStore';
import { TeamDiscussionCoordinator } from './discussion/teamDiscussionCoordinator';
import { resolveTeamExecutionSession } from './executionSession';
import { AgentTeamLaunchCoordinator } from './launch/agentTeamLaunchCoordinator';
import { listTeamMemberCandidates, parseTeamMemberCandidateQuery } from './memberCandidates';

/** App entry only. Never import this module from the native registration. */
export function register(host: AppMainHost): AppMainRegistration {
  let collaboration: CollaborationCoordinator | undefined;
  let discussion: TeamDiscussionCoordinator | undefined;
  let launch: AgentTeamLaunchCoordinator | undefined;
  let reconcileLaunchReceipts = true;
  const notifySessionsChanged = () => {
    try {
      host.sessionsChanged();
    } finally {
      host.executionSessionsChanged();
    }
  };
  const getLaunch = () =>
    (launch ??= new AgentTeamLaunchCoordinator({
      getDatabase: host.getDatabase,
      requestGateway: host.requestConnectedGateway,
    }));
  const getDiscussion = () =>
    (discussion ??= new TeamDiscussionCoordinator({
      isExtensionEnabled: host.isEnabled,
      isSourceDeleting: id => getCollaboration().isSourceDeleting(id),
      getDatabase: host.getDatabase,
      getStore: host.getSessions,
      ensureReady: host.ensureReady,
      gatewayRequestTimeoutMaxMs: host.gatewayRequestTimeoutMaxMs,
      requestGateway: host.requestGateway,
      requestConnectedGateway: host.requestConnectedGateway,
      onChanged: notifySessionsChanged,
    }));
  const getCollaboration = (): CollaborationCoordinator =>
    (collaboration ??= new CollaborationCoordinator({
      getStore: host.getSessions,
      getDatabase: host.getDatabase,
      getRouter: host.getExecution,
      getRuntime: host.getRuntime,
      requestGateway: host.requestGateway,
      requestConnectedGateway: host.requestConnectedGateway,
      stopDiscussions: (id, settled) => getDiscussion().stopForSource(id, settled),
      discussion: (id, input, identity, assertActive, expiresAt) =>
        getDiscussion().fromAgent(id, input, identity, assertActive, expiresAt),
      createAssistant: host.createAssistant,
      onSessionsChanged: notifySessionsChanged,
    }));
  const settings = () => new AgentTeamSettingsService(host.getDatabase());
  const roomStore = () => new CollaborationStore(host.getDatabase());
  const protectedResources = () => [
    ...new Set([
      ...roomStore()
        .listRooms()
        .flatMap(room => room.members.map(member => member.sessionId)),
      ...new TeamDiscussionStore(host.getDatabase())
        .list()
        .map(room => room.sourceSessionId)
        .filter((id): id is string => !!id),
      ...getLaunch().protectedSessionIds(),
    ]),
  ];
  const result =
    (operation: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      try {
        return { success: true, value: await operation(...args) };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'teamDiscussionUnavailable',
        };
      }
    };
  const sessionId = (value: unknown): string => {
    if (typeof value !== 'string' || !value) throw new Error('collaborationInvalidMembers');
    return value;
  };
  const displayMembers = <T extends CollaborationRoom>(room: T): T => {
    const store = host.getSessions();
    return {
      ...room,
      members: room.members.map(member => {
        const name = store.getAgent(member.agentId)?.name;
        return name ? { ...member, name } : member;
      }),
    };
  };
  let creating: Promise<unknown> = Promise.resolve();
  const commands: AppMainRegistration['commands'] = [
    {
      id: 'members.candidates',
      invoke: result(async input => {
        const { useCase, permissionMode } = parseTeamMemberCandidateQuery(input);
        const candidates = await listTeamMemberCandidates(
          host.getSessions(), host.requestConnectedGateway, permissionMode, useCase,
        );
        return candidates.map(({ id, name, description }) => ({ id, name, description }));
      }),
    },
    { id: 'collaboration.list', invoke: result(() => roomStore().listRoomEntries().map(displayMembers)) },
    {
      id: 'collaboration.read',
      invoke: result(id => {
        const snapshot = getCollaboration().read(sessionId(id));
        if (!snapshot.room) return snapshot;
        return {
          ...snapshot,
          room: displayMembers(snapshot.room),
          hasStoppableDiscussion: getDiscussion().metadata.hasStoppableWorkForSource(
            snapshot.room.anchorSessionId,
          ),
        };
      }),
    },
    {
      id: 'collaboration.continue',
      invoke: result(input => getCollaboration().prepareContinuation(input)),
    },
    {
      id: 'collaboration.messages',
      invoke: result(input => {
        const value = input as { sessionId?: unknown; deliveryIds?: unknown } | undefined;
        if (!value || typeof value.sessionId !== 'string' || !Array.isArray(value.deliveryIds))
          throw new Error('collaborationInvalidMessage');
        return getCollaboration().readMessages(value.sessionId, value.deliveryIds);
      }),
    },
    {
      id: 'collaboration.create',
      invoke: input => {
        const next = creating
          .catch(() => undefined)
          .then(
            result(() => {
              const value = input as { sessionId?: unknown; agentIds?: unknown } | undefined;
              if (!value || typeof value.sessionId !== 'string' || !Array.isArray(value.agentIds))
                throw new Error('collaborationInvalidMembers');
              return getCollaboration().create(value.sessionId, value.agentIds);
            }),
          );
        creating = next;
        return next;
      },
    },
    { id: 'collaboration.stop', invoke: result(id => getCollaboration().stop(sessionId(id))) },
    {
      id: 'collaboration.stop-member',
      invoke: result(input => getCollaboration().stopMember(input)),
    },
    { id: 'discussion.list', invoke: result(() => getDiscussion().metadata.list()) },
    { id: 'discussion.create', invoke: result(input => getDiscussion().create(input)) },
    {
      id: 'discussion.read',
      invoke: result((id, before, exact) => getDiscussion().read(id, before, exact)),
    },
    { id: 'discussion.send', invoke: result(input => getDiscussion().send(input)) },
    { id: 'discussion.enqueue', invoke: result(input => getDiscussion().enqueue(input)) },
    { id: 'discussion.cancel', invoke: result(input => getDiscussion().cancelPending(input)) },
    { id: 'discussion.stop', invoke: result(id => getDiscussion().stop(id)) },
    { id: 'discussion.delete', invoke: result(id => getDiscussion().delete(id)) },
    { id: 'discussion.create-task', invoke: result(input => getDiscussion().createTask(input)) },
    {
      id: 'discussion.participation',
      invoke: result(input => getDiscussion().setParticipation(input)),
    },
    { id: 'settings.read', invoke: result(() => settings().read()) },
    {
      id: 'settings.save',
      invoke: result(input => {
        const value = settingsRecord(input, ['value', 'expectedRevision']);
        return settings().save(value.value, value.expectedRevision);
      }),
    },
    ...(['settings.read-team', 'settings.save-team'] as const).map(id => ({
      id,
      invoke: result(input => {
        const save = id === 'settings.save-team';
        const value = settingsRecord(
          input,
          save ? ['kind', 'roomId', 'value', 'expectedRevision'] : ['kind', 'roomId'],
        );
        if (
          !['collaboration', 'discussion'].includes(String(value.kind)) ||
          typeof value.roomId !== 'string'
        )
          throw new Error('agentTeamSettingsInvalid');
        return save
          ? settings().saveTeam(
              value.kind as AgentTeamKind,
              value.roomId,
              value.value,
              value.expectedRevision,
            )
          : settings().readTeam(value.kind as AgentTeamKind, value.roomId);
      }),
    })),
  ];
  const disposers: (() => void)[] = [];
  return {
    resolveExecutionSession: query => resolveTeamExecutionSession(host, query),
    nativePolicy: {
      skills: ['agent-team'],
      sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'],
      surfaces: { [TEAM_DISCUSSION_CHANNEL]: { silentReply: { group: 'allow' } } },
    },
    commands,
    cleanupGatewayMethods: [...TEAM_CLEANUP_GATEWAY_METHODS],
    allowCleanupGatewayRequest: allowTeamCleanupGatewayRequest,
    schemas: [
      {
        id: 'team.metadata',
        initialize: db => {
          initializeCollaborationTables(db);
          initializeTeamDiscussionTables(db);
        },
      },
    ],
    resources: {
      protectedResources,
      adoptResources: previous => {
        // The current v1 stores/receipt decoder must recognize every retained resource.
        // Missing or unreadable identities do not constitute an adoption receipt.
        const recognized = new Set(protectedResources());
        return previous.resourceIds.every(
          id => recognized.has(id) || getLaunch().hasReadableReceipt(id),
        );
      },
      expandResources: ids => [
        ...new Set(
          ids.flatMap(id => [
            id,
            ...(roomStore()
              .getRoomForSession(id)
              ?.members.map(member => member.sessionId) ?? []),
          ]),
        ),
      ],
      acquireDeletion: ids => getCollaboration().acquireSourceDeletion(ids),
      isDeleting: id =>
        getCollaboration().isSourceDeleting(id) ||
        Boolean(getCollaboration().read(id).room?.deleting),
      isManaged: id => Boolean(getCollaboration().read(id).room),
      blocksWorkspaceChange: (id, cwd) =>
        new TeamDiscussionStore(host.getDatabase()).hasWorkspaceConflict(id, cwd),
      prepareDelete: async ids => {
        for (const id of ids) {
          await getDiscussion().stopForSource(id, true);
          await getLaunch().cancel(id);
          if (!(await getLaunch().releaseIfSettled(id))) {
            await host.getExecution().stopSession(id);
            if (!(await getLaunch().releaseIfSettled(id))) throw new Error('teamLaunchUnconfirmed');
          }
        }
      },
      deleteManaged: id => getCollaboration().deleteTask(id),
    },
    activate: () => {
      disposers.push(
        host.onExecutionReceipt(payload => getCollaboration().observeExecution(payload)),
      );
      disposers.push(
        host.onSessionStopped(id => {
          void getLaunch().cancel(id).catch(() => undefined);
          void getCollaboration()
            .stop(id)
            .catch(() => undefined);
        }),
      );
    },
    maintenance: async () => {
      if (!host.isEnabled()) await getDiscussion().reconcile({ cleanupOnly: true });
      if (reconcileLaunchReceipts) {
        const coordinator = getLaunch();
        const sessions = coordinator.protectedSessionIds();
        reconcileLaunchReceipts = sessions.length > 0;
        for (const id of sessions) await coordinator.releaseIfSettled(id).catch(() => false);
      }
    },
    onEnable: resources => {
      const coordinator = getDiscussion();
      resources.defer(() => coordinator.dispose());
      coordinator.startReconciliation();
      resources.defer(
        host.onNativeEvent(event => {
          if (event.event === CollaborationGateway.Requested)
            void getCollaboration()
              .handle(event.payload)
              .catch(() => undefined);
        }),
      );
    },
    beforeDisable: () => getDiscussion().cancelPendingForDisable(),
    beforePackageMutation: async () => {
      const metadata = new TeamDiscussionStore(host.getDatabase());
      if (
        metadata
          .list()
          .some(
            room =>
              room.activeDiscussionId ||
              metadata.queue.hasActive(room.id) ||
              metadata.hasUnsettledSummary(room.id) ||
              ['preparing', 'submitting', 'running', 'stopping', 'deleting'].includes(room.state),
          )
      )
        throw new Error('appPluginCleanupUnresolved');
      for (const id of protectedResources()) {
        const state = await host.getExecution().getSessionRuntimeStatus(id, {
          includeSubagents: true,
          forceRefresh: true,
          targeted: true,
        });
        if (
          !state.known ||
          state.running ||
          state.mainRunning ||
          state.subagentRunning ||
          !(await getLaunch().releaseIfSettled(id))
        )
          throw new Error('appPluginCleanupUnresolved');
      }
    },
    dispose: () => {
      disposers.splice(0).forEach(dispose => dispose());
      discussion?.dispose();
    },
  };
}
