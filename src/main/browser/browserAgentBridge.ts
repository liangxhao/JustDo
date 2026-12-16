import { randomBytes, randomUUID } from 'crypto';
import { dialog, ipcMain, type IpcMainEvent, session, webContents } from 'electron';
import fs from 'fs';
import path from 'path';

import { createPropertyContext } from '../../shared/app/propertyContext';
import {
  BROWSER_AGENT_INTERACTION_ACK_TIMEOUT_MS,
  BROWSER_AGENT_PANEL_TARGET_ID,
  type BrowserAgentProfile,
  type BrowserAgentTabReference,
  type BrowserAgentTabRegistration,
  BrowserIpc,
  browserPartitionForProfile,
  isBrowserAgentProfile,
} from '../../shared/browser/browser';
import {
  BrowserInterventionAction,
  BrowserInterventionIpc,
  BrowserInterventionPhase,
  type BrowserInterventionResult,
} from '../../shared/browser/browserIntervention';
import { BrowserRecordingChannel } from '../../shared/browser/browserRecording';
import {
  BROWSER_RECORDING_FILES_CHANNEL,
  type RecordingFileReference,
  type RecordingFilesReply,
} from '../../shared/browser/browserRecordingFiles';
import type {
  RecordingNetworkPageRef,
  RecordingNetworkReply,
} from '../../shared/browser/browserRecordingNetwork';
import { associateRecordingNetwork } from '../../shared/browser/browserRecordingNetworkAssociation';
import {
  DEFAULT_BROWSER_TAB_LIMIT,
  normalizeBrowserTabLimit,
} from '../../shared/browser/browserTabLimit';
import { TASK_WORKSPACE_DIRECTORY } from '../../shared/cowork/taskWorkspace';
import { t } from '../core/i18n';
import { registerBrowserProxySession } from '../core/network/systemProxyPreference';
import * as browserAgentActions from './agent/browserAgentActions';
import { type BrowserAgentActionsContext } from './agent/browserAgentActions';
import {
  AGENT_INTERACTION_ACTIONS,
  AgentBrowserCommand,
  ARMED_INTERACTION_TIMEOUT_MS,
  asRecord,
  BROWSER_AGENT_WORLD_ID,
  BrowserAgentInteractionLease,
  BrowserDialogResponse,
  BrowserDialogState,
  type BrowserExecutionScope,
  BrowserInteractionAckWaiter,
  BrowserLabelAnnotation,
  BrowserLogEntry,
  browserScopeId,
  BrowserSnapshot,
  BrowserUploadResponse,
  COMMAND_TIMEOUT_MS,
  EMBEDDED_PROFILE,
  EMBEDDED_PROFILE_COLOR,
  ENSURE_TAB_TIMEOUT_MS,
  FRAME_PATH_SEPARATOR,
  IMPORTED_PROFILE,
  LEGACY_FLATTENED_ACT_KEYS,
  LONG_COMMAND_TIMEOUT_MS,
  MAX_LOG_ENTRIES,
  normalizeNavigationUrl,
  normalizeSessionId,
  parseCommand,
  RegisteredTab,
  sanitizeErrorForModel,
  serializeError,
  TabWaiter,
  USER_LOCK_READ_ACTIONS,
} from './agent/browserAgentProtocol';
import { waitForBrowserGuestReady } from './agent/browserAgentReadiness';
import * as browserAgentSnapshots from './agent/browserAgentSnapshots';
import { type BrowserAgentSnapshotsContext } from './agent/browserAgentSnapshots';
import { BrowserFileChooser } from './agent/browserFileChooser';
import { BrowserIntervention } from './agent/browserIntervention';
import { BackgroundBrowserHost } from './backgroundBrowserHost';
import { isBrowserSessionPolicyGuest } from './browserSessionPolicy';
import {
  importChromeData,
  listChromeImportSources,
  listImportedBrowserProfiles,
  recordImportedBrowserProfile,
} from './data/browserDataImportService';
import { sanitizeBrowserUrl as sanitizeUrlForModel } from './data/browserDataSanitizers';
import { cancelBrowserAgentDownloadsForWebContents } from './downloads/browserAgentDownloadCoordinator';
import { RECORDING_NETWORK_BUFFER_OPTIONS } from './recording/browserRecordingBody';
import {
  BrowserRecordingFiles,
  parseRecordingFilesCommand,
  type RecordingWorkspaceBinding,
} from './recording/browserRecordingFiles';
import {
  BrowserRecordingNetworkObserver,
  parseRecordingNetworkCommand,
  type RecordingNetworkTarget,
} from './recording/browserRecordingNetworkObserver';

const AUTOMATIC_TAB_REFERENCE = /^(?:t[1-9]\d*|embedded-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu;

export class BrowserAgentBridge {
  private readonly executionScopes = new Map<string, BrowserExecutionScope>();
  private readonly runDisplayModes = new Map<string, { runId: string; headless: boolean }>();
  private readonly pendingBackgroundTabs = new Map<string, number>();
  private readonly intervention = new BrowserIntervention();
  private readonly interventionOwners = new Map<string, number>();
  private readonly tabsBySession = new Map<string, Map<string, RegisteredTab>>();
  private readonly activeTargets = new Map<string, { targetId: string; explicitlyFocused?: true }>();
  private readonly labelsBySession = new Map<string, Map<string, string>>();
  private readonly pendingTabLabels = new Map<string, Set<string>>();
  private readonly tabHandlesBySession = new Map<string, Map<string, string>>();
  private readonly nextTabHandleBySession = new Map<string, number>();
  private readonly startedSessions = new Set<string>();
  private readonly profiles = new Set<BrowserAgentProfile>([EMBEDDED_PROFILE, IMPORTED_PROFILE]);
  private readonly tabWaiters = new Map<string, Set<TabWaiter>>();
  private readonly snapshots = new Map<number, BrowserSnapshot>();
  private readonly snapshotLabelAnnotations = new Map<
    number,
    { snapshotId: string; visibleRefs: string[]; annotations: BrowserLabelAnnotation[] }
  >();
  private readonly snapshotDeltaState = new Map<
    number,
    Map<string, { url: string; keys: Set<string> }>
  >();
  private readonly commandQueues = new Map<number, Promise<void>>();
  private readonly pendingCommandRejectors = new Set<(error: Error) => void>();
  private readonly consoleLogs = new Map<number, BrowserLogEntry[]>();
  private readonly requestLogs = new Map<number, BrowserLogEntry[]>();
  private readonly errorLogs = new Map<number, BrowserLogEntry[]>();
  private readonly pendingNetworkRequests = new Map<number, Set<string>>();
  private readonly networkRequestsById = new Map<number, Map<string, BrowserLogEntry>>();
  private readonly lastNetworkActivity = new Map<number, number>();
  private readonly dialogs = new Map<number, BrowserDialogState>();
  private readonly armedDialogs = new Map<number, BrowserDialogResponse>();
  private readonly armedUploads = new Map<number, BrowserUploadResponse>();
  private readonly fileChoosers = new BrowserFileChooser(
    id => this.backgroundHost.has(id) || this.armedUploads.has(id),
    id => this.releaseAgentInteractionLease(id),
    id =>
      this.appendLog(this.errorLogs, id, {
        timestamp: Date.now(),
        level: 'error',
        text: 'File chooser interception could not be restored.',
      }),
    id => this.ownedDebuggerGuests.has(id),
  );
  private readonly runtimeCleanup = new Map<number, () => void>();
  private readonly ownedDebuggerGuests = new Set<number>();
  private readonly activeEvaluations = new Map<number, Electron.Debugger>();
  private readonly navigationGenerations = new Map<number, number>();
  private readonly userInteractionLocks = new Set<number>();
  private readonly recordingFiles: BrowserRecordingFiles;
  private readonly recordingNetwork = new BrowserRecordingNetworkObserver({
    isReserved: (ownerId, recordingId) => this.recordingFiles.isReserved(ownerId, recordingId),
    writeBody: (ownerId, recordingId, requestId, direction, body) =>
      this.recordingFiles.putBody(ownerId, recordingId, requestId, direction, body),
    writeObservation: (ownerId, recordingId, observation) =>
      this.recordingFiles.journalRequest(ownerId, recordingId, observation),
    writeCutoff: (ownerId, recordingId, cutoff) =>
      this.recordingFiles.journalCutoff(ownerId, recordingId, cutoff),
  });
  private readonly recordingNetworkReady = new Map<number, Promise<unknown>>();
  private readonly recordingNetworkBuffers = new Map<number, Promise<boolean>>();
  private readonly recordingLocks = new Map<
    string,
    {
      ownerId: number;
      sessionId: string;
      profile: BrowserAgentProfile;
      recordingId: string;
      release: () => void;
    }
  >();
  private readonly agentInteractionLeases = new Map<number, BrowserAgentInteractionLease>();
  private readonly panelInteractionLeases = new Map<string, BrowserAgentInteractionLease>();
  private readonly interactionAckWaiters = new Map<string, BrowserInteractionAckWaiter>();
  private readonly ariaRefState = new Map<
    number,
    {
      next: number;
      byNodeKey: Map<string, string>;
      refs: Set<string>;
      frameSelectors: Map<string, string>;
      worldFrameSelectors: Map<string, string>;
    }
  >();

  constructor(
    private readonly deliverToRenderer: (channel: string, payload: unknown) => void,
    private readonly isTrustedRenderer: (webContentsId: number) => boolean,
    private readonly getSessionWorkspace: (sessionId: string) => string | null = () => null,
    private readonly requireRendererInteractionAck = false,
    private readonly isAllowedBrowserHost: (ownerId: number, hostId: number) => boolean = (
      ownerId,
      hostId,
    ) => ownerId === hostId,
    private readonly getBrowserTabLimit: () => unknown = () => DEFAULT_BROWSER_TAB_LIMIT,
    private readonly backgroundHost = new BackgroundBrowserHost(),
    recordingStorage: {
      homeWorkspace?: () => string | null;
      getBinding?: (recordingId: string) => RecordingWorkspaceBinding | undefined;
      setBinding?: (recordingId: string, binding: RecordingWorkspaceBinding) => void;
      getLegacyRecordingId?: (identity: string) => string | undefined;
      setLegacyRecordingId?: (identity: string, recordingId: string) => void;
      getInterruptedRecordingId?: (sessionId: string) => string | undefined;
      setInterruptedRecordingId?: (sessionId: string, recordingId: string | undefined) => void;
    } = {},
  ) {
    this.recordingFiles = new BrowserRecordingFiles({
      workspaceForSession: sessionId => this.getSessionWorkspace(sessionId) ??
        (sessionId === '__home__' || /^temp-\d+$/u.test(sessionId)
          ? recordingStorage.homeWorkspace?.() ?? null : null),
      canTransfer: (from, to) => this.canTransferRecordingNetworkScope(from, to),
      getBinding: recordingStorage.getBinding,
      setBinding: recordingStorage.setBinding,
      getLegacyRecordingId: recordingStorage.getLegacyRecordingId,
      setLegacyRecordingId: recordingStorage.setLegacyRecordingId,
      getInterruptedRecordingId: recordingStorage.getInterruptedRecordingId,
      setInterruptedRecordingId: recordingStorage.setInterruptedRecordingId,
    });
    try {
      for (const profile of listImportedBrowserProfiles()) {
        if (isBrowserAgentProfile(profile)) this.profiles.add(profile);
      }
    } catch {
      // Profile persistence is advisory during early startup; built-ins remain available.
    }
  }

  private readonly sendToRenderer = (channel: string, payload: unknown): void => {
    const event = asRecord(payload);
    const resourceId = typeof event?.sessionId === 'string' ? event.sessionId : undefined;
    const ownerSessionId = resourceId
      ? this.executionScopes.get(resourceId)?.ownerSessionId
      : undefined;
    this.deliverToRenderer(
      channel,
      ownerSessionId && ownerSessionId !== resourceId ? { ...event, ownerSessionId } : payload,
    );
  };

  bindFirstTurnReference(
    sourceSessionId: string,
    destinationSessionId: string,
    workspaceRoot: string,
    reference: RecordingFileReference,
  ): Promise<boolean> {
    return this.recordingFiles.bindFirstTurnReference(
      sourceSessionId, destinationSessionId, workspaceRoot, reference,
    );
  }

  isAutomatingGuest(webContentsId: number): boolean {
    return this.agentInteractionLeases.has(webContentsId);
  }

  registerIpc(): void {
    ipcMain.handle(BrowserInterventionIpc, (event, value: unknown): BrowserInterventionResult => {
      if (!this.isTrustedIpcSender(event)) return { success: false, error: 'unavailable' };
      const reference = this.parseReference(value);
      const candidate = asRecord(value);
      const scope = reference ? this.resolveReferenceScope(reference, event.sender.id) : null;
      const tab =
        reference && scope ? this.tabsBySession.get(scope)?.get(reference.targetId) : null;
      if (!reference) return { success: false, error: 'unavailable' };
      const hold = this.intervention.read(reference.sessionId);
      const ownerId = this.interventionOwners.get(reference.sessionId);
      let ownsHold = ownerId === event.sender.id;
      const ownsLiveTab = Boolean(
        tab && tab.ownerId === event.sender.id && this.isRegisteredGuestAvailable(tab),
      );
      if (hold && !ownsHold && ownsLiveTab && ownerId !== undefined) {
        const previousOwner = webContents.fromId(ownerId);
        if (!previousOwner || previousOwner.isDestroyed()) {
          // macOS can recreate the window while the main process and hold survive.
          this.interventionOwners.set(reference.sessionId, event.sender.id);
          ownsHold = true;
        }
      }
      // A hold belongs to its renderer even when its last guest closes or crashes.
      // Reading an absent hold is harmless; existing holds remain owner-scoped.
      if (hold && !ownsHold) return { success: false, error: 'unavailable' };
      try {
        if (candidate?.action === BrowserInterventionAction.Read)
          return { success: true, value: hold };
        if (candidate?.action === BrowserInterventionAction.Begin) {
          if (!ownsLiveTab && !ownsHold) return { success: false, error: 'unavailable' };
          this.interventionOwners.set(reference.sessionId, event.sender.id);
          const snapshot = this.intervention.begin(
            reference.sessionId,
            ownsLiveTab ? reference.targetId : hold!.targetId,
          );
          this.clearInterventionActions(reference.sessionId);
          return { success: true, value: snapshot };
        }
        if (
          candidate?.action !== BrowserInterventionAction.ConfirmStop &&
          candidate?.action !== BrowserInterventionAction.Resume &&
          candidate?.action !== BrowserInterventionAction.Complete
        )
          return { success: false, error: 'unavailable' };
        if (!ownsHold) return { success: false, error: 'unavailable' };
        const next = this.intervention.change(
          reference.sessionId,
          typeof candidate.token === 'string' ? candidate.token : undefined,
          candidate.action,
        );
        if (candidate.action === BrowserInterventionAction.Resume)
          this.clearInterventionActions(reference.sessionId);
        if (candidate.action === BrowserInterventionAction.Complete)
          this.interventionOwners.delete(reference.sessionId);
        return { success: true, value: next };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error && error.message === 'busy' ? 'busy' : 'stale',
        };
      }
    });
    ipcMain.on(BrowserIpc.AgentRegisterTab, (event, value: unknown) => {
      const registration = this.validateRegistration(event, value);
      if (!registration) return;
      const scopeId = browserScopeId(registration.sessionId, registration.profile);
      const tabs = this.tabsBySession.get(scopeId) ?? new Map();
      const previous = tabs.get(registration.targetId);
      if (previous && previous.webContentsId !== registration.webContentsId) {
        this.discardTabRuntime(previous);
      }
      const tab = { ...registration, ownerId: event.sender.id };
      const isReregistration = previous && previous.webContentsId === registration.webContentsId;
      tabs.set(registration.targetId, tab);
      this.tabsBySession.set(scopeId, tabs);
      if (!isReregistration) {
        console.info(
          `[BrowserAgentBridge] Registered embedded browser tab (session=${registration.sessionId}, target=${registration.targetId}, guest=${registration.webContentsId})`,
        );
      }
      if (!this.activeTargets.has(scopeId)) {
        this.activeTargets.set(scopeId, { targetId: registration.targetId });
      }
      this.installGuestRuntime(tab);
      this.recordingNetwork.completeTransfer(tab.ownerId, tab.profile, () => this.resolveRecordingNetworkTarget(
        tab.ownerId, tab.profile,
        { resourceSessionId: tab.sessionId, targetId: tab.targetId, expectedWebContentsId: tab.webContentsId },
      ));
      this.startedSessions.add(scopeId);
      const handles = this.tabHandlesBySession.get(scopeId) ?? new Map();
      if (!handles.has(registration.targetId)) {
        const next = this.nextTabHandleBySession.get(scopeId) ?? 1;
        handles.set(registration.targetId, `t${next}`);
        this.nextTabHandleBySession.set(scopeId, next + 1);
        this.tabHandlesBySession.set(scopeId, handles);
      }
      this.tabWaiters.get(scopeId)?.forEach(waiter => {
        if (waiter.targetId === tab.targetId) waiter.resolve(tab);
      });
    });
    ipcMain.on(BrowserIpc.AgentTabCapacityRejected, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return;
      const reference = this.parseReference(value);
      if (!reference?.profile) return;
      const waiters = this.tabWaiters.get(browserScopeId(reference.sessionId, reference.profile));
      const waiter = [...(waiters ?? [])].find(candidate => candidate.targetId === reference.targetId);
      waiter?.reject(new Error(
        'The embedded browser panel is at its tab limit. Reuse an open tab or close an unneeded tab before opening another.',
      ));
    });
    ipcMain.on(BrowserIpc.AgentUnregisterTab, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return;
      const reference = this.parseReference(value);
      if (!reference) return;
      const scopeId = this.resolveReferenceScope(reference, event.sender.id);
      if (!scopeId) return;
      const tabs = this.tabsBySession.get(scopeId);
      const tab = tabs?.get(reference.targetId);
      if (!tab || tab.ownerId !== event.sender.id) return;
      this.discardTabRuntime(tab);
      this.removeRegisteredTab(scopeId, reference.targetId);
    });
    ipcMain.on(BrowserIpc.AgentSetActiveTab, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return;
      const reference = this.parseReference(value);
      const scopeId = reference ? this.resolveReferenceScope(reference, event.sender.id) : null;
      const tab =
        reference && scopeId ? this.tabsBySession.get(scopeId)?.get(reference.targetId) : null;
      if (
        scopeId && tab?.ownerId === event.sender.id &&
        this.activeTargets.get(scopeId)?.targetId !== tab.targetId
      ) {
        this.activeTargets.set(scopeId, { targetId: tab.targetId });
      }
    });
    ipcMain.handle(BrowserRecordingChannel.Lease, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return false;
      const v = asRecord(value);
      if (
        !v ||
        typeof v.recordingId !== 'string' ||
        v.recordingId.length > 80 ||
        typeof v.sessionId !== 'string' ||
        !isBrowserAgentProfile(v.profile) ||
        typeof v.acquire !== 'boolean'
      )
        return false;
      const profile = v.profile as BrowserAgentProfile;
      const key = `${event.sender.id}:${profile}`;
      const existing = this.recordingLocks.get(key);
      if (!v.acquire) {
        if (existing?.recordingId === v.recordingId && existing.sessionId === v.sessionId)
          existing.release();
        return true;
      }
      if (existing)
        return existing.recordingId === v.recordingId && existing.sessionId === v.sessionId;
      if ([...this.recordingLocks.values()].some(lock => lock.ownerId === event.sender.id))
        return false;
      if (
        !this.listLiveTabsForSession(v.sessionId).some(
          tab => tab.ownerId === event.sender.id && tab.profile === profile,
        )
      )
        return false;
      if (
        [...this.agentInteractionLeases.values(), ...this.panelInteractionLeases.values()].some(
          lease => lease.profile === profile,
        )
      )
        return false;
      const release = () => {
        if (this.recordingLocks.get(key)?.recordingId === v.recordingId) {
          this.recordingLocks.delete(key);
          this.recordingNetwork.release(event.sender.id, v.recordingId as string);
          this.recordingFiles.release(event.sender.id, v.recordingId as string);
        }
        event.sender.removeListener('destroyed', release);
        event.sender.removeListener('render-process-gone', release);
        event.sender.removeListener('did-start-navigation', release);
      };
      this.recordingLocks.set(key, {
        ownerId: event.sender.id,
        sessionId: v.sessionId,
        profile,
        recordingId: v.recordingId,
        release,
      });
      event.sender.once('destroyed', release);
      event.sender.once('render-process-gone', release);
      event.sender.once('did-start-navigation', release);
      return true;
    });
    ipcMain.handle(BrowserRecordingChannel.Network, async (event, value: unknown): Promise<RecordingNetworkReply> => {
      if (!this.isTrustedIpcSender(event)) return { status: 'denied' };
      const command = parseRecordingNetworkCommand(value);
      if (!command) return { status: 'denied' };
      const { sender: { id: ownerId } } = event;
      const { lease } = command;
      const lock = this.recordingLocks.get(`${ownerId}:${lease.profile}`);
      if (!lock || lock.recordingId !== lease.recordingId || lock.sessionId !== lease.sessionId) return { status: 'denied' };
      const resourceSession = this.recordingNetwork.resourceSession(ownerId, lease.recordingId) ?? lease.sessionId;
      const page = command.action === 'transferTarget' ? command.from
        : command.action === 'start' || command.action === 'setTarget' ? command.page : null;
      const target = page?.resourceSessionId === resourceSession
        ? this.resolveRecordingNetworkTarget(ownerId, lease.profile, page)
        : undefined;
      if (command.action === 'transferTarget' &&
          (!target || !this.canTransferRecordingNetworkScope(resourceSession, command.toSessionId))) {
        return { status: 'denied' };
      }
      const result = await this.recordingNetwork.apply(ownerId, command, target);
      if (command.action === 'transferTarget' && result.status === 'transferReady' &&
          this.recordingLocks.get(`${ownerId}:${lease.profile}`) === lock) {
        await this.recordingFiles.transfer(ownerId, lease.recordingId, command.toSessionId).catch(() => {});
      }
      return this.recordingLocks.get(`${ownerId}:${lease.profile}`) === lock
        ? result
        : { recordingId: lease.recordingId, sequence: command.sequence, status: 'stale' };
    });
    ipcMain.handle(BROWSER_RECORDING_FILES_CHANNEL, async (event, value: unknown): Promise<RecordingFilesReply> => {
      if (!this.isTrustedIpcSender(event)) return { status: 'unavailable' };
      const command = parseRecordingFilesCommand(value);
      if (!command) return { status: 'unavailable' };
      const ownerId = event.sender.id;
      if (command.action === 'reserve' || command.action === 'checkpoint' || command.action === 'archive') {
        const lock = [...this.recordingLocks.values()].find(item => item.ownerId === ownerId &&
          item.recordingId === command.captureId && item.sessionId === command.sessionId);
        if (!lock) return { status: 'unavailable' };
        if (command.action === 'reserve') return this.recordingFiles.request(ownerId, command, lock.profile);
        if (command.action === 'archive') {
          if (command.draft.profile !== lock.profile) return { status: 'unavailable' };
          const snapshot = await this.recordingNetwork.finishedSnapshot(ownerId, command.captureId);
          if (this.recordingLocks.get(`${ownerId}:${lock.profile}`) !== lock ||
              (snapshot && !command.association)) return { status: 'unavailable' };
          const association = command.association;
          const capturedNetwork = snapshot && association
            ? associateRecordingNetwork(command.draft, snapshot, association.actions, association.navigations,
                new Set(association.coverage), true)
            : undefined;
          return this.recordingFiles.request(ownerId, {
            ...command, draft: { ...command.draft, network: undefined, capturedNetwork },
          });
        }
      }
      return this.recordingFiles.request(ownerId, command);
    });
    ipcMain.on(BrowserIpc.UserInteractionState, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return;
      const state = asRecord(value);
      if (typeof state?.busy !== 'boolean') return;
      const reference = this.parseReference(value);
      const scopeId = reference ? this.resolveReferenceScope(reference, event.sender.id) : null;
      const tab =
        reference && scopeId ? this.tabsBySession.get(scopeId)?.get(reference.targetId) : null;
      if (!tab || tab.ownerId !== event.sender.id) return;
      if (state.busy) {
        this.userInteractionLocks.add(tab.webContentsId);
        const interactionError = new Error('The user started interacting with the browser.');
        this.rejectInteractionAcksForTab(tab.webContentsId, interactionError);
        this.rejectInteractionAcksForSession(tab.sessionId, interactionError);
      } else this.userInteractionLocks.delete(tab.webContentsId);
    });
    ipcMain.on(BrowserIpc.AgentInteractionReady, (event, value: unknown) => {
      if (!this.isTrustedIpcSender(event)) return;
      const candidate = asRecord(value);
      if (
        typeof candidate?.operationId !== 'string' ||
        typeof candidate.sessionId !== 'string' ||
        typeof candidate.targetId !== 'string'
      ) {
        return;
      }
      const waiter = this.interactionAckWaiters.get(candidate.operationId);
      if (!waiter) return;
      const candidateProfile =
        typeof candidate.profile === 'string' ? candidate.profile : EMBEDDED_PROFILE;
      if (
        candidate.sessionId !== waiter.sessionId ||
        candidate.targetId !== waiter.targetId ||
        candidateProfile !== waiter.profile
      ) {
        return;
      }
      if (waiter.webContentsId !== undefined) {
        const scopeId = browserScopeId(waiter.sessionId, waiter.profile);
        const tab = this.tabsBySession.get(scopeId)?.get(waiter.targetId);
        if (
          !tab ||
          tab.ownerId !== event.sender.id ||
          waiter.ownerId !== event.sender.id ||
          waiter.webContentsId !== tab.webContentsId
        ) {
          return;
        }
      }
      waiter.resolve();
    });
  }

  async stop(): Promise<void> {
    const stoppedError = new Error('The browser bridge is stopping.');
    for (const waiters of this.tabWaiters.values()) {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(stoppedError);
      }
    }
    for (const reject of this.pendingCommandRejectors) reject(stoppedError);
    this.backgroundHost.stop();
    this.executionScopes.clear();
    this.runDisplayModes.clear();
    this.pendingBackgroundTabs.clear();
    this.pendingCommandRejectors.clear();
    this.tabsBySession.clear();
    this.activeTargets.clear();
    this.labelsBySession.clear();
    this.pendingTabLabels.clear();
    this.tabHandlesBySession.clear();
    this.nextTabHandleBySession.clear();
    this.startedSessions.clear();
    this.tabWaiters.clear();
    this.snapshots.clear();
    this.snapshotLabelAnnotations.clear();
    this.snapshotDeltaState.clear();
    this.commandQueues.clear();
    for (const cleanup of this.runtimeCleanup.values()) cleanup();
    this.runtimeCleanup.clear();
    this.consoleLogs.clear();
    this.requestLogs.clear();
    this.errorLogs.clear();
    this.pendingNetworkRequests.clear();
    this.networkRequestsById.clear();
    this.lastNetworkActivity.clear();
    this.dialogs.clear();
    for (const response of this.armedDialogs.values()) clearTimeout(response.timer);
    for (const response of this.armedUploads.values()) {
      clearTimeout(response.timer);
      response.reject(stoppedError);
    }
    this.armedDialogs.clear();
    this.armedUploads.clear();
    this.fileChoosers.clearAll();
    this.ownedDebuggerGuests.clear();
    this.activeEvaluations.clear();
    this.navigationGenerations.clear();
    this.ariaRefState.clear();
    this.userInteractionLocks.clear();
    for (const lock of this.recordingLocks.values()) lock.release();
    this.recordingLocks.clear();
    this.recordingNetworkReady.clear();
    this.recordingNetworkBuffers.clear();
    ipcMain.removeHandler(BrowserRecordingChannel.Lease);
    ipcMain.removeHandler(BrowserRecordingChannel.Network);
    ipcMain.removeHandler(BROWSER_RECORDING_FILES_CHANNEL);
    for (const lease of this.agentInteractionLeases.values()) {
      lease.readyController.abort(stoppedError);
    }
    for (const lease of this.panelInteractionLeases.values()) {
      lease.readyController.abort(stoppedError);
    }
    this.agentInteractionLeases.clear();
    this.panelInteractionLeases.clear();
    for (const waiter of this.interactionAckWaiters.values()) {
      waiter.reject(stoppedError);
    }
    this.interactionAckWaiters.clear();
    await this.backgroundHost.waitForDrain();
  }

  private rejectInteractionAcksForTab(webContentsId: number, error: Error): void {
    for (const waiter of this.interactionAckWaiters.values()) {
      if (waiter.webContentsId !== webContentsId) continue;
      waiter.reject(error);
    }
  }

  private rejectInteractionAcksForSession(sessionId: string, error: Error): void {
    for (const waiter of this.interactionAckWaiters.values()) {
      if (waiter.sessionId !== sessionId) continue;
      waiter.reject(error);
    }
  }

  private async awaitInteractionLeaseReady(
    readyPromise: Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const handleAbort = () => {
        cleanup();
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error('Browser request was cancelled.'),
        );
      };
      const cleanup = () => signal.removeEventListener('abort', handleAbort);
      signal.addEventListener('abort', handleAbort, { once: true });
      readyPromise.then(
        () => {
          cleanup();
          resolve();
        },
        error => {
          cleanup();
          reject(error);
        },
      );
      if (signal.aborted) handleAbort();
    });
  }

  private waitForRendererInteractionAck(
    identity: {
      sessionId: string;
      targetId: string;
      profile: BrowserAgentProfile;
      webContentsId?: number;
      ownerId?: number;
    },
    operationId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (!operationId || !this.requireRendererInteractionAck) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const handleAbort = () =>
        finish(
          signal.reason instanceof Error
            ? signal.reason
            : new Error('Browser request was cancelled.'),
        );
      const finish = (error?: Error) => {
        const waiter = this.interactionAckWaiters.get(operationId);
        if (!waiter) return;
        this.interactionAckWaiters.delete(operationId);
        clearTimeout(waiter.timer);
        waiter.removeAbortListener();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(new Error('The browser panel did not acknowledge the interaction lock.')),
        BROWSER_AGENT_INTERACTION_ACK_TIMEOUT_MS,
      );
      this.interactionAckWaiters.set(operationId, {
        ...identity,
        resolve: () => finish(),
        reject: finish,
        timer,
        removeAbortListener: () => signal.removeEventListener('abort', handleAbort),
      });
      signal.addEventListener('abort', handleAbort, { once: true });
      if (signal.aborted) handleAbort();
    });
  }

  private async withAgentInteractionLease<T>(
    tab: RegisteredTab,
    sessionId: string,
    profile: BrowserAgentProfile,
    signal: AbortSignal,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    if (tab.headless) {
      signal.throwIfAborted();
      return await operation();
    }
    this.assertNoRecording(profile);
    if (this.userInteractionLocks.has(tab.webContentsId)) {
      throw new Error('The user is annotating the browser. Retry after they finish.');
    }
    let lease = this.agentInteractionLeases.get(tab.webContentsId);
    const createdLease = !lease;
    if (lease) {
      lease.count += 1;
    } else {
      const operationId = this.requireRendererInteractionAck ? randomUUID() : undefined;
      const readyController = new AbortController();
      const readyPromise = this.waitForRendererInteractionAck(
        {
          sessionId,
          targetId: tab.targetId,
          profile,
          webContentsId: tab.webContentsId,
          ownerId: tab.ownerId,
        },
        operationId,
        readyController.signal,
      );
      lease = {
        count: 1,
        sessionId,
        targetId: tab.targetId,
        profile,
        ...(operationId ? { operationId } : {}),
        readyPromise,
        readyController,
      };
      this.agentInteractionLeases.set(tab.webContentsId, lease);
    }
    try {
      if (createdLease) {
        this.sendToRenderer(BrowserIpc.AgentInteractionState, {
          sessionId,
          targetId: tab.targetId,
          profile,
          busy: true,
          ...(lease.operationId ? { operationId: lease.operationId } : {}),
        });
      }
      await this.awaitInteractionLeaseReady(lease.readyPromise, signal);
      signal.throwIfAborted();
      this.assertNoRecording(profile);
      if (this.userInteractionLocks.has(tab.webContentsId)) {
        throw new Error('The user is annotating the browser. Retry after they finish.');
      }
      return await operation();
    } finally {
      const armedUpload = this.armedUploads.get(tab.webContentsId);
      const armedDialog = this.armedDialogs.get(tab.webContentsId);
      if (armedUpload?.leaseOwner === 'current') armedUpload.leaseOwner = 'persistent';
      else if (armedDialog?.leaseOwner === 'current') armedDialog.leaseOwner = 'persistent';
      else if (!this.fileChoosers.retainLease(tab.webContentsId))
        this.releaseAgentInteractionLease(tab.webContentsId);
    }
  }

  private async withPanelInteractionLease<T>(
    sessionId: string,
    profile: BrowserAgentProfile,
    signal: AbortSignal,
    operation: () => Promise<T> | T,
  ): Promise<T> {
    this.assertNoRecording(profile);
    const scopeId = browserScopeId(sessionId, profile);
    if (
      this.listLiveTabsForSession(sessionId).some(tab =>
        this.userInteractionLocks.has(tab.webContentsId),
      )
    ) {
      throw new Error('The user is annotating the browser. Retry after they finish.');
    }
    let lease = this.panelInteractionLeases.get(scopeId);
    const createdLease = !lease;
    if (lease) {
      lease.count += 1;
    } else {
      const operationId = this.requireRendererInteractionAck ? randomUUID() : undefined;
      const readyController = new AbortController();
      const readyPromise = this.waitForRendererInteractionAck(
        {
          sessionId,
          targetId: BROWSER_AGENT_PANEL_TARGET_ID,
          profile,
        },
        operationId,
        readyController.signal,
      );
      lease = {
        count: 1,
        sessionId,
        targetId: BROWSER_AGENT_PANEL_TARGET_ID,
        profile,
        ...(operationId ? { operationId } : {}),
        readyPromise,
        readyController,
      };
      this.panelInteractionLeases.set(scopeId, lease);
    }
    try {
      if (createdLease) {
        this.sendToRenderer(BrowserIpc.AgentInteractionState, {
          sessionId,
          targetId: BROWSER_AGENT_PANEL_TARGET_ID,
          profile,
          busy: true,
          ...(lease.operationId ? { operationId: lease.operationId } : {}),
        });
      }
      await this.awaitInteractionLeaseReady(lease.readyPromise, signal);
      signal.throwIfAborted();
      this.assertNoRecording(profile);
      if (
        this.listLiveTabsForSession(sessionId).some(tab =>
          this.userInteractionLocks.has(tab.webContentsId),
        )
      ) {
        throw new Error('The user is annotating the browser. Retry after they finish.');
      }
      return await operation();
    } finally {
      this.releasePanelInteractionLease(scopeId);
    }
  }

  private assertNoRecording(profile: BrowserAgentProfile): void {
    if ([...this.recordingLocks.values()].some(lock => lock.profile === profile)) {
      throw new Error('The user is recording a browser demonstration. Retry after they finish.');
    }
  }

  private listLiveTabsForSession(sessionId: string): RegisteredTab[] {
    const tabs: RegisteredTab[] = [];
    for (const profileTabs of this.tabsBySession.values()) {
      for (const tab of profileTabs.values()) {
        if (tab.sessionId === sessionId && this.isRegisteredGuestAvailable(tab)) tabs.push(tab);
      }
    }
    return tabs;
  }

  private releasePanelInteractionLease(scopeId: string): void {
    const lease = this.panelInteractionLeases.get(scopeId);
    if (!lease) return;
    lease.count -= 1;
    if (lease.count > 0) return;
    this.panelInteractionLeases.delete(scopeId);
    lease.readyController.abort(new Error('The browser interaction lease was released.'));
    this.sendToRenderer(BrowserIpc.AgentInteractionState, {
      sessionId: lease.sessionId,
      targetId: lease.targetId,
      profile: lease.profile,
      busy: false,
      ...(lease.operationId ? { operationId: lease.operationId } : {}),
    });
  }

  private releaseAgentInteractionLease(webContentsId: number): void {
    const lease = this.agentInteractionLeases.get(webContentsId);
    if (!lease) return;
    lease.count -= 1;
    if (lease.count > 0) return;
    this.agentInteractionLeases.delete(webContentsId);
    lease.readyController.abort(new Error('The browser interaction lease was released.'));
    this.sendToRenderer(BrowserIpc.AgentInteractionState, {
      sessionId: lease.sessionId,
      targetId: lease.targetId,
      profile: lease.profile,
      busy: false,
      ...(lease.operationId ? { operationId: lease.operationId } : {}),
    });
  }

  private validateRegistration(
    event: IpcMainEvent,
    value: unknown,
  ): BrowserAgentTabRegistration | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    if (
      !this.isTrustedIpcSender(event) ||
      typeof candidate.sessionId !== 'string' ||
      !candidate.sessionId.trim() ||
      typeof candidate.targetId !== 'string' ||
      !candidate.targetId.trim() ||
      !isBrowserAgentProfile(candidate.profile) ||
      !this.profiles.has(candidate.profile) ||
      !Number.isInteger(candidate.webContentsId)
    ) {
      return null;
    }
    const guest = webContents.fromId(candidate.webContentsId as number);
    const expectedStoragePath = session.fromPartition(
      browserPartitionForProfile(candidate.profile as BrowserAgentProfile),
    ).storagePath;
    const actualStoragePath = guest?.session.storagePath;
    if (
      !guest ||
      guest.isDestroyed() ||
      guest.getType() !== 'webview' ||
      isBrowserSessionPolicyGuest(guest) ||
      !this.isAllowedBrowserHost(event.sender.id, guest.hostWebContents?.id ?? -1) ||
      !expectedStoragePath ||
      !actualStoragePath ||
      path.resolve(expectedStoragePath).toLowerCase() !==
        path.resolve(actualStoragePath).toLowerCase()
    ) {
      return null;
    }
    return {
      sessionId: candidate.sessionId.trim(),
      targetId: candidate.targetId.trim(),
      webContentsId: candidate.webContentsId as number,
      profile: candidate.profile as BrowserAgentProfile,
    };
  }

  private isTrustedIpcSender(event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>): boolean {
    const senderFrame = event.senderFrame;
    const mainFrame = event.sender.mainFrame;
    return (
      event.sender.getType() === 'window' &&
      senderFrame !== null &&
      senderFrame.processId === mainFrame.processId &&
      senderFrame.routingId === mainFrame.routingId &&
      this.isTrustedRenderer(event.sender.id)
    );
  }

  private parseReference(value: unknown): BrowserAgentTabReference | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.sessionId !== 'string' || typeof candidate.targetId !== 'string') {
      return null;
    }
    const sessionId = candidate.sessionId.trim();
    const targetId = candidate.targetId.trim();
    const profile = candidate.profile;
    if (profile !== undefined && !isBrowserAgentProfile(profile)) {
      return null;
    }
    return sessionId && targetId
      ? { sessionId, targetId, ...(profile ? { profile: profile as BrowserAgentProfile } : {}) }
      : null;
  }

  private resolveReferenceScope(
    reference: BrowserAgentTabReference,
    ownerId: number,
  ): string | null {
    if (reference.profile) return browserScopeId(reference.sessionId, reference.profile);
    for (const profile of this.profiles) {
      const scopeId = browserScopeId(reference.sessionId, profile);
      if (this.tabsBySession.get(scopeId)?.get(reference.targetId)?.ownerId === ownerId) {
        return scopeId;
      }
    }
    return null;
  }

  private removeRegisteredTab(sessionId: string, targetId: string): string | null {
    const tabs = this.tabsBySession.get(sessionId);
    if (!tabs?.has(targetId)) return this.activeTargets.get(sessionId)?.targetId ?? null;
    const orderedTargets = [...tabs.keys()];
    const closingIndex = orderedTargets.indexOf(targetId);
    tabs.delete(targetId);
    this.tabHandlesBySession.get(sessionId)?.delete(targetId);
    const labels = this.labelsBySession.get(sessionId);
    for (const [label, labeledTargetId] of labels ?? []) {
      if (labeledTargetId === targetId) labels?.delete(label);
    }
    if (!labels?.size) this.labelsBySession.delete(sessionId);
    if (!tabs.size) {
      this.tabsBySession.delete(sessionId);
      this.tabHandlesBySession.delete(sessionId);
      this.nextTabHandleBySession.delete(sessionId);
      this.activeTargets.delete(sessionId);
      return null;
    }
    const currentTarget = this.activeTargets.get(sessionId)?.targetId;
    if (currentTarget !== targetId && currentTarget && tabs.has(currentTarget)) {
      return currentTarget;
    }
    const remainingTargets = orderedTargets.filter(candidate => candidate !== targetId);
    const nextTarget =
      remainingTargets[Math.min(closingIndex, remainingTargets.length - 1)] ?? null;
    if (nextTarget) this.activeTargets.set(sessionId, { targetId: nextTarget });
    else this.activeTargets.delete(sessionId);
    return nextTarget;
  }

  async executeCommand(
    sessionKey: string,
    value: unknown,
    signal?: AbortSignal,
    executionScope?: BrowserExecutionScope,
  ): Promise<unknown> {
    const command = parseCommand(
      value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>), sessionKey }
        : null,
    );
    if (!command) throw new Error('Invalid browser command.');
    if (executionScope) {
      executionScope.assertCurrent?.();
      if (!executionScope.sessionId || !path.isAbsolute(executionScope.workspaceDir)) {
        throw new Error('The browser execution scope is invalid.');
      }
      // Status and tab listings observe the session without taking ownership of pending work.
      if (command.action !== 'status' && command.action !== 'tabs') {
        this.executionScopes.set(executionScope.sessionId, executionScope);
      }
    }
    try {
      return await this.execute(command, signal, executionScope);
    } catch (error) {
      throw new Error(sanitizeErrorForModel(error));
    }
  }

  releaseExecutionScope(sessionId: string, closeBackgroundPages: boolean): void {
    const delegated = Boolean(this.executionScopes.get(sessionId)?.ownerSessionId);
    for (const tab of this.listLiveTabsForSession(sessionId)) {
      this.clearArmedDialog(tab.webContentsId);
      this.clearArmedUpload(tab.webContentsId, webContents.fromId(tab.webContentsId) ?? undefined);
      this.fileChoosers.retire(tab.webContentsId);
      cancelBrowserAgentDownloadsForWebContents(
        tab.webContentsId,
        new Error('The native browser run has ended.'),
      );
      if (closeBackgroundPages && tab.headless) {
        this.discardTabRuntime(tab);
        this.removeRegisteredTab(browserScopeId(sessionId, tab.profile), tab.targetId);
      } else if (closeBackgroundPages && delegated) {
        this.sendToRenderer(BrowserIpc.AgentCloseTab, { sessionId, targetId: tab.targetId });
        this.discardTabRuntime(tab);
        this.removeRegisteredTab(browserScopeId(sessionId, tab.profile), tab.targetId);
      }
    }
    if (closeBackgroundPages) {
      this.backgroundHost.closeScope(sessionId);
      this.executionScopes.delete(sessionId);
      this.runDisplayModes.delete(sessionId);
    }
  }

  revokeBackgroundPages(): void {
    for (const sessionId of this.executionScopes.keys())
      this.releaseExecutionScope(sessionId, true);
    this.backgroundHost.stop();
  }

  private listLiveTabs(sessionId: string): RegisteredTab[] {
    const tabs = this.tabsBySession.get(sessionId);
    if (!tabs?.size) return [];
    for (const [targetId, tab] of tabs) {
      if (this.isRegisteredGuestAvailable(tab)) continue;
      this.discardTabRuntime(tab);
      tabs.delete(targetId);
    }
    if (!tabs.size) {
      this.tabsBySession.delete(sessionId);
      this.activeTargets.delete(sessionId);
      this.labelsBySession.delete(sessionId);
      return [];
    }
    return [...tabs.values()];
  }

  private resolveTab(
    sessionId: string,
    targetReference?: string,
    headless?: boolean,
    allowFocusedMode = false,
  ): RegisteredTab | null {
    const tabs = this.listLiveTabs(sessionId);
    if (!tabs.length) return null;
    const reference = targetReference?.trim();
    if (reference) {
      const exact = tabs.find(tab => tab.targetId === reference);
      if (exact) return exact;
      const labelTarget = this.labelsBySession.get(sessionId)?.get(reference);
      if (labelTarget) return tabs.find(tab => tab.targetId === labelTarget) ?? null;
      const handleTarget = [...(this.tabHandlesBySession.get(sessionId)?.entries() ?? [])].find(
        ([, handle]) => handle === reference,
      )?.[0];
      if (handleTarget) return tabs.find(tab => tab.targetId === handleTarget) ?? null;
      const prefixMatches = tabs.filter(tab => tab.targetId.startsWith(reference));
      return prefixMatches.length === 1 ? prefixMatches[0]! : null;
    }
    const matchesMode = (tab: RegisteredTab) =>
      headless === undefined || (tab.headless === true) === headless;
    const selection = this.activeTargets.get(sessionId);
    const active = tabs.find(tab => tab.targetId === selection?.targetId);
    if (active && (matchesMode(active) || (allowFocusedMode && selection?.explicitlyFocused))) {
      return active;
    }
    return tabs.find(matchesMode) ?? null;
  }

  private async withOpenTabLabel<T>(
    scopeId: string,
    label: string | undefined,
    open: () => Promise<T>,
  ): Promise<T> {
    if (!label) return open();
    const tabs = this.listLiveTabs(scopeId);
    if (AUTOMATIC_TAB_REFERENCE.test(label) || tabs.some(tab => tab.targetId === label)) {
      throw new Error(`Browser tab label is reserved for a tab identifier: ${label}`);
    }
    const pending = this.pendingTabLabels.get(scopeId) ?? new Set<string>();
    if (pending.has(label) || this.labelsBySession.get(scopeId)?.has(label)) {
      throw new Error(`Browser tab label already exists: ${label}`);
    }
    pending.add(label);
    this.pendingTabLabels.set(scopeId, pending);
    try {
      return await open();
    } finally {
      pending.delete(label);
      if (!pending.size && this.pendingTabLabels.get(scopeId) === pending) {
        this.pendingTabLabels.delete(scopeId);
      }
    }
  }

  private async getActiveTab(
    scopeId: string,
    rendererSessionId: string,
    profile: BrowserAgentProfile,
    signal?: AbortSignal,
    options: {
      label?: string;
      forceNew?: boolean;
      headless?: boolean;
      assertCurrent?: () => void;
      ownerSessionId?: string;
    } = {},
  ): Promise<{ tab: RegisteredTab; created: boolean }> {
    const ownerSessionId =
      options.ownerSessionId ?? this.executionScopes.get(rendererSessionId)?.ownerSessionId;
    signal?.throwIfAborted();
    options.assertCurrent?.();
    if (!options.headless) {
      await registerBrowserProxySession(session.fromPartition(browserPartitionForProfile(profile)));
    }
    options.assertCurrent?.();
    signal?.throwIfAborted();
    const existing = options.forceNew
      ? null
      : this.resolveTab(scopeId, undefined, options.headless === true);
    if (existing) return { tab: existing, created: false };
    const maximumTabs = normalizeBrowserTabLimit(this.getBrowserTabLimit());
    let occupiedTabs = this.pendingBackgroundTabs.get(rendererSessionId) ?? 0;
    for (const candidateProfile of this.profiles) {
      const candidateScope = browserScopeId(rendererSessionId, candidateProfile);
      occupiedTabs +=
        this.listLiveTabs(candidateScope).length + (this.tabWaiters.get(candidateScope)?.size ?? 0);
    }
    if (occupiedTabs >= maximumTabs) {
      throw new Error(
        [
          `The embedded browser supports at most ${maximumTabs} tabs per task.`,
          `Currently ${occupiedTabs} slots are occupied by open or pending pages across all profiles, including sidebar and headless pages.`,
          'Use action=tabs with the relevant profile to inspect existing pages; action=profiles lists other profiles.',
          'Prefer reusing a suitable target with action=navigate.',
          'Only close a page you know is no longer needed using action=close with its targetId and the same profile, then retry opening.',
          'Ask the user before closing a page whose state or ownership is uncertain. Do not blindly retry while capacity is full.',
        ].join(' '),
      );
    }

    const requestedTargetId = `embedded-${randomUUID()}`;

    if (options.headless) {
      this.pendingBackgroundTabs.set(
        rendererSessionId,
        (this.pendingBackgroundTabs.get(rendererSessionId) ?? 0) + 1,
      );
      let guest: Electron.WebContents | undefined;
      try {
        guest = await this.backgroundHost.create({
          scopeId,
          sessionId: rendererSessionId,
          profile,
          targetId: requestedTargetId,
          signal,
          assertCurrent: options.assertCurrent,
        });
        signal?.throwIfAborted();
        const tab: RegisteredTab = {
          sessionId: rendererSessionId,
          profile,
          targetId: requestedTargetId,
          webContentsId: guest.id,
          ownerId: -1,
          headless: true,
        };
        const tabs = this.tabsBySession.get(scopeId) ?? new Map<string, RegisteredTab>();
        tabs.set(tab.targetId, tab);
        this.tabsBySession.set(scopeId, tabs);
        this.startedSessions.add(scopeId);
        this.activeTargets.set(scopeId, { targetId: tab.targetId });
        const handles = this.tabHandlesBySession.get(scopeId) ?? new Map<string, string>();
        const next = this.nextTabHandleBySession.get(scopeId) ?? 1;
        handles.set(tab.targetId, `t${next}`);
        this.tabHandlesBySession.set(scopeId, handles);
        this.nextTabHandleBySession.set(scopeId, next + 1);
        this.installGuestRuntime(tab);
        guest.once('destroyed', () => {
          this.discardTabRuntime(tab);
          this.removeRegisteredTab(scopeId, tab.targetId);
        });
        await this.enableDebuggerDomains(tab, guest);
        signal?.throwIfAborted();
        options.assertCurrent?.();
        return { tab, created: true };
      } catch (error) {
        if (guest) this.backgroundHost.close(guest.id);
        throw error;
      } finally {
        const pending = (this.pendingBackgroundTabs.get(rendererSessionId) ?? 1) - 1;
        if (pending > 0) this.pendingBackgroundTabs.set(rendererSessionId, pending);
        else this.pendingBackgroundTabs.delete(rendererSessionId);
      }
    }

    const tab = await new Promise<RegisteredTab>((resolve, reject) => {
      const waiters = this.tabWaiters.get(scopeId) ?? new Set();
      const waiter = {} as TabWaiter;
      const cleanup = () => {
        clearTimeout(waiter.timer);
        signal?.removeEventListener('abort', handleAbort);
        waiters.delete(waiter);
        if (waiters.size === 0 && this.tabWaiters.get(scopeId) === waiters)
          this.tabWaiters.delete(scopeId);
      };
      const closeUnclaimedTarget = () => {
        if (ownerSessionId)
          // The scope may already have been released, or a successor may own
          // its resource ID. Route cleanup with the original display identity.
          this.deliverToRenderer(BrowserIpc.AgentCloseTab, {
            sessionId: rendererSessionId,
            ownerSessionId,
            targetId: requestedTargetId,
          });
      };
      const handleAbort = () => {
        cleanup();
        closeUnclaimedTarget();
        reject(new Error('Browser request was cancelled.'));
      };
      const timer = setTimeout(() => {
        cleanup();
        closeUnclaimedTarget();
        console.warn(
          `[BrowserAgentBridge] Timed out waiting for embedded browser tab (session=${rendererSessionId}, profile=${profile}, registered=${this.tabsBySession.get(scopeId)?.size ?? 0})`,
        );
        reject(new Error('The browser panel is not available for this task.'));
      }, ENSURE_TAB_TIMEOUT_MS);
      waiter.resolve = tab => {
        cleanup();
        resolve(tab);
      };
      waiter.reject = error => {
        cleanup();
        reject(error);
      };
      waiter.timer = timer;
      waiter.targetId = requestedTargetId;
      waiters.add(waiter);
      this.tabWaiters.set(scopeId, waiters);
      signal?.addEventListener('abort', handleAbort, { once: true });
      if (signal?.aborted) {
        handleAbort();
        return;
      }
      console.info(
        `[BrowserAgentBridge] Requesting embedded browser tab (session=${rendererSessionId}, profile=${profile}, target=${requestedTargetId})`,
      );
      this.sendToRenderer(BrowserIpc.AgentEnsureTab, {
        sessionId: rendererSessionId,
        profile,
        targetId: requestedTargetId,
        ...(options.label ? { label: options.label } : {}),
      });
    });
    const guest = this.resolveRegisteredGuest(tab);
    await waitForBrowserGuestReady(guest, signal);
    signal?.throwIfAborted();
    options.assertCurrent?.();
    return { tab: this.requireCurrentRegisteredGuest(tab, guest), created: true };
  }

  private async runInitialPageAction<T>(
    tab: RegisteredTab,
    created: boolean,
    action: () => Promise<T>,
  ): Promise<T> {
    if (!created || !tab.headless) return action();
    const rejectAuthBlockedPage = () => {
      const failure = this.backgroundHost.getFailure(tab.webContentsId);
      if (!failure) return;
      this.backgroundHost.close(tab.webContentsId);
      throw new Error(failure);
    };
    let result: T;
    try {
      result = await action();
    } catch (error) {
      rejectAuthBlockedPage();
      throw error;
    }
    rejectAuthBlockedPage();
    return result;
  }

  private async execute(
    command: AgentBrowserCommand,
    signal?: AbortSignal,
    executionScope?: BrowserExecutionScope,
  ): Promise<unknown> {
    let cancelled = false;
    let activeGuest: Electron.WebContents | null = null;
    let activeGuestId: number | null = null;
    const fileNavigationGuards = new Map<number, () => void>();
    let blockedFileNavigation = false;
    const operationController = new AbortController();
    const locksInteraction = AGENT_INTERACTION_ACTIONS.has(command.action);
    const nestedRequest =
      command.action === 'act' ? this.readActRequest(command) : asRecord(command.request);
    const nestedKind = typeof nestedRequest?.kind === 'string' ? nestedRequest.kind : undefined;
    const explicitTimeout =
      command.action === 'act' && typeof nestedRequest?.timeoutMs === 'number'
        ? nestedRequest.timeoutMs
        : typeof command.timeoutMs === 'number'
          ? command.timeoutMs
          : undefined;
    const usesLongTimeout =
      [
        'importprofile',
        'screenshot',
        'navigate',
        'emulate',
        'pdf',
        'download',
        'waitfordownload',
        'upload',
        'dialog',
      ].includes(command.action) ||
      (command.action === 'act' && ['batch', 'wait', 'evaluate'].includes(nestedKind ?? ''));
    const requestedTimeoutMs =
      typeof explicitTimeout === 'number' && Number.isInteger(explicitTimeout)
        ? Math.max(1, Math.min(LONG_COMMAND_TIMEOUT_MS, explicitTimeout))
        : usesLongTimeout
          ? LONG_COMMAND_TIMEOUT_MS
          : COMMAND_TIMEOUT_MS;
    const assertActive = (): void => {
      executionScope?.assertCurrent?.();
      signal?.throwIfAborted();
      if (cancelled) throw new Error('Browser command timed out.');
      if (
        locksInteraction &&
        activeGuestId !== null &&
        this.userInteractionLocks.has(activeGuestId)
      ) {
        throw new Error('The user is annotating the browser. Retry after they finish.');
      }
    };
    const interventionSessionId =
      executionScope?.sessionId ?? normalizeSessionId(command.sessionKey);
    const tracked = this.intervention.track(interventionSessionId);
    signal = signal ? AbortSignal.any([signal, tracked.signal]) : tracked.signal;
    const operation = (async () => {
      assertActive();
      const sessionId = interventionSessionId;
      if (!sessionId) throw new Error('This browser tool is only available in desktop tasks.');
      if (command.profile && !isBrowserAgentProfile(command.profile)) {
        throw new Error(`Browser profile not found: ${command.profile}`);
      }

      const profile = (command.profile?.trim() || EMBEDDED_PROFILE) as BrowserAgentProfile;
      if (!this.profiles.has(profile)) throw new Error(`Browser profile not found: ${profile}`);
      const scopeId = browserScopeId(sessionId, profile);
      const targetId =
        command.targetId?.trim() ||
        (command.action === 'act' && typeof nestedRequest?.targetId === 'string'
          ? nestedRequest.targetId.trim()
          : undefined);
      const currentMode = this.runDisplayModes.get(sessionId);
      const defaultHeadless =
        executionScope?.headlessOnly === true ||
        (command.headless ??
          (executionScope && currentMode?.runId === executionScope.runId
            ? currentMode.headless
            : false));
      const allowFocusedMode =
        command.headless === undefined &&
        !executionScope?.headlessOnly &&
        !['doctor', 'status', 'start', 'stop', 'profiles', 'importprofile', 'tabs'].includes(command.action);
      const selectedTab =
        command.action === 'open'
          ? null
          : this.resolveTab(scopeId, targetId, defaultHeadless, allowFocusedMode);
      if (
        command.headless !== undefined &&
        selectedTab &&
        command.headless !== (selectedTab.headless === true)
      ) {
        throw new Error(
          'The requested browser display mode differs from the existing page. Open a new page with the requested headless value.',
        );
      }
      if (
        executionScope?.headlessOnly &&
        (command.headless === false || (selectedTab && !selectedTab.headless))
      ) {
        throw new Error('Scheduled browser execution requires headless=true.');
      }
      const headless = selectedTab ? selectedTab.headless === true : defaultHeadless;
      if (
        executionScope?.allowLocalFiles === false &&
        (command.action === 'open' || command.action === 'navigate') &&
        new URL(command.targetUrl ?? command.url ?? 'about:blank').protocol === 'file:'
      ) {
        throw new Error('Local file pages are unavailable under this browser filesystem policy.');
      }
      if (
        executionScope &&
        (command.action === 'start' ||
          command.action === 'open' ||
          (command.action === 'navigate' && !selectedTab))
      ) {
        this.runDisplayModes.set(sessionId, { runId: executionScope.runId, headless });
      }
      const withPanelLease = <T>(operation: () => Promise<T> | T): Promise<T> =>
        headless
          ? Promise.resolve().then(() => {
              operationController.signal.throwIfAborted();
              assertActive();
              return operation();
            })
          : this.withPanelInteractionLease(sessionId, profile, operationController.signal, () => {
              assertActive();
              return operation();
            });
      const canAccessGuestUrl = (guest: Electron.WebContents): boolean =>
        executionScope?.allowLocalFiles !== false || !/^file:/iu.test(guest.getURL());
      const resolveGuest = (tab: RegisteredTab): Electron.WebContents => {
        const guest = this.resolveRegisteredGuest(tab);
        if (!canAccessGuestUrl(guest)) {
          throw new Error('Local file pages are unavailable under this browser filesystem policy.');
        }
        if (executionScope?.allowLocalFiles === false && !fileNavigationGuards.has(guest.id)) {
          const blockFileNavigation = (
            event: Electron.Event & { url?: string },
            url?: string,
          ): void => {
            if (/^file:/iu.test(url ?? event.url ?? '')) {
              blockedFileNavigation = true;
              event.preventDefault();
            }
          };
          guest.on('will-navigate', blockFileNavigation);
          guest.on('will-frame-navigate', blockFileNavigation);
          guest.on('will-redirect', blockFileNavigation);
          fileNavigationGuards.set(guest.id, () => {
            guest.off('will-navigate', blockFileNavigation);
            guest.off('will-frame-navigate', blockFileNavigation);
            guest.off('will-redirect', blockFileNavigation);
          });
        }
        return guest;
      };

      const describeTab = (tab: RegisteredTab, guest: Electron.WebContents) => {
        const label = [...(this.labelsBySession.get(scopeId)?.entries() ?? [])].find(
          ([, targetId]) => targetId === tab.targetId,
        )?.[0];
        const tabId = this.tabHandlesBySession.get(scopeId)?.get(tab.targetId) ?? tab.targetId;
        return {
          suggestedTargetId: label ?? tabId,
          tabId,
          ...(label ? { label } : {}),
          targetId: tab.targetId,
          title: guest.getTitle(),
          url: sanitizeUrlForModel(guest.getURL()),
          type: 'page',
          headless: tab.headless === true,
        };
      };
      const listInspectableTabs = (pageScope: string) =>
        this.listLiveTabs(pageScope).flatMap(tab => {
          if (tab.headless && this.backgroundHost.getFailure(tab.webContentsId)) return [];
          const guest = webContents.fromId(tab.webContentsId);
          return guest && canAccessGuestUrl(guest) ? [{ tab, guest }] : [];
        });
      const tabListResult = () => {
        const tabs = listInspectableTabs(scopeId).map(({ tab, guest }) => describeTab(tab, guest));
        return {
          ok: true,
          profile,
          running: this.startedSessions.has(scopeId),
          tabs,
          tabCount: tabs.length,
        };
      };

      const statusResult = (
        tabCount = listInspectableTabs(scopeId).length,
      ): Record<string, unknown> => ({
        enabled: true,
        running: this.startedSessions.has(scopeId),
        profile,
        driver: 'existing-session' as const,
        transport: 'cdp' as const,
        cdpReady: this.startedSessions.has(scopeId),
        cdpHttp: false,
        pageReady: tabCount > 0,
        pid: process.pid,
        cdpPort: null,
        cdpUrl: null,
        chosenBrowser: 'electron',
        detectedBrowser: 'electron',
        detectedExecutablePath: process.execPath,
        detectError: null,
        userDataDir: null,
        color: EMBEDDED_PROFILE_COLOR,
        headless,
        noSandbox: false,
        executablePath: process.execPath,
        attachOnly: true,
      });

      if (command.action === 'doctor' || command.action === 'status') {
        const tabCount = listInspectableTabs(scopeId).length;
        const status = statusResult(tabCount);
        if (command.action === 'status') return { ...status, tabCount };
        return {
          ok: true,
          profile,
          transport: 'cdp' as const,
          checks: [
            {
              id: 'plugin-enabled',
              label: 'Browser plugin',
              status: 'pass',
              summary: 'enabled',
            },
            {
              id: 'profile',
              label: 'Profile',
              status: 'pass',
              summary: `${profile} via cdp`,
            },
            {
              id: 'embedded-page',
              label: 'Embedded browser page',
              status: tabCount > 0 ? 'pass' : 'info',
              summary:
                tabCount > 0
                  ? `${tabCount} live page${tabCount === 1 ? '' : 's'}`
                  : 'No page is open; the first page will be created lazily.',
            },
          ],
          status,
        };
      }
      if (command.action === 'start') {
        const active = this.activeTargets.get(scopeId);
        if (command.headless !== undefined && active?.explicitlyFocused) {
          this.activeTargets.set(scopeId, { targetId: active.targetId });
        }
        this.startedSessions.add(scopeId);
        return {
          ok: true,
          enabled: true,
          running: true,
          ...statusResult(),
        };
      }
      if (command.action === 'stop') {
        return withPanelLease(() => {
          const tabs = this.listLiveTabs(scopeId).filter(
            tab => (tab.headless === true) === headless,
          );
          for (const tab of tabs) {
            if (tab.headless) this.backgroundHost.close(tab.webContentsId);
            else
              this.sendToRenderer(BrowserIpc.AgentCloseTab, {
                sessionId,
                targetId: tab.targetId,
              });
            this.discardTabRuntime(tab);
            this.removeRegisteredTab(scopeId, tab.targetId);
          }
          if (!this.listLiveTabs(scopeId).length) this.startedSessions.delete(scopeId);
          return { ...statusResult(), running: false };
        });
      }
      if (command.action === 'profiles') {
        return {
          ok: true,
          defaultProfile: EMBEDDED_PROFILE,
          profiles: [...this.profiles].map(profileName => ({
            name: profileName,
            driver: 'existing-session' as const,
            transport: 'cdp' as const,
            cdpPort: null as number | null,
            cdpUrl: null as string | null,
            color: profileName === EMBEDDED_PROFILE ? EMBEDDED_PROFILE_COLOR : '#7c3aed',
            running: this.startedSessions.has(browserScopeId(sessionId, profileName)),
            tabCount: listInspectableTabs(browserScopeId(sessionId, profileName)).length,
            isDefault: profileName === EMBEDDED_PROFILE,
            isRemote: false,
          })),
          systemProfiles: listChromeImportSources().map(source => ({
            browser: source.browser,
            id: source.profileId ?? source.id,
            name: source.name,
            hasCookies: source.hasCookies === true,
          })),
        };
      }
      if (command.action === 'importprofile') {
        if (headless)
          throw new Error('Browser profile import requires the visible browser settings.');
        const into = command.into?.trim() || IMPORTED_PROFILE;
        if (!isBrowserAgentProfile(into)) {
          throw new Error(`Browser profile not found: ${command.into}`);
        }
        const performImport = async () => {
          operationController.signal.throwIfAborted();
          const systemProfile = command.systemProfile?.trim() || 'Default';
          const requestedBrowser = command.browser?.trim().toLowerCase() || 'chrome';
          const source = listChromeImportSources().find(
            candidate =>
              candidate.browser === requestedBrowser &&
              (candidate.profileId ?? candidate.id) === systemProfile,
          );
          if (!source) throw new Error('The selected browser profile is unavailable.');
          const confirmation = await dialog.showMessageBox({
            type: 'question',
            buttons: [t('browserAgentImportConfirm'), t('browserAgentImportCancel')],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
            title: t('browserAgentImportTitle'),
            message: t('browserAgentImportMessage', { source: source.name }),
            detail: t('browserAgentImportDetail'),
          });
          operationController.signal.throwIfAborted();
          if (confirmation.response !== 0) throw new Error('Browser profile import was cancelled.');
          this.profiles.add(into);
          recordImportedBrowserProfile(into);
          const imported = await importChromeData(
            {
              sourceId: source.id,
              passwords: false,
              cookies: true,
              history: false,
              approved: true,
              domains: command.domains,
              destinationProfile: into,
            },
            operationController.signal,
          );
          operationController.signal.throwIfAborted();
          if (!imported.success)
            throw new Error(imported.error ?? 'Browser profile import failed.');
          return {
            ok: true,
            systemProfile,
            into,
            browser: source.browser,
            cookies: {
              total:
                (imported.imported?.cookies ?? 0) +
                (imported.skippedAppBound?.cookies ?? 0) +
                (imported.failed?.cookies ?? 0),
              imported: imported.imported?.cookies ?? 0,
              failed: imported.failed?.cookies ?? 0,
              skipped: imported.skippedAppBound?.cookies ?? 0,
            },
            domains: command.domains ?? [],
          };
        };
        return this.withPanelInteractionLease(
          sessionId,
          into,
          operationController.signal,
          performImport,
        );
      }
      if (command.action === 'tabs') return tabListResult();

      if (command.action === 'open') {
        const url = await normalizeNavigationUrl(command.targetUrl ?? command.url);
        const label = command.label?.trim();
        const open = () => withPanelLease(async () => {
          const { tab, created } = await this.getActiveTab(
            scopeId,
            sessionId,
            profile,
            operationController.signal,
            {
              ...(label ? { label } : {}),
              forceNew: true,
              headless,
              assertCurrent: assertActive,
              ownerSessionId: executionScope?.ownerSessionId,
            },
          );
          const openPage = async () => {
            assertActive();
            if (!headless) {
              this.assertNoRecording(profile);
              if (this.listLiveTabsForSession(sessionId).some(candidate =>
                this.userInteractionLocks.has(candidate.webContentsId),
              )) throw new Error('The user is annotating the browser. Retry after they finish.');
            }
            const guest = resolveGuest(tab);
            this.requireCurrentRegisteredGuest(tab, guest);
            if (label) {
              const labels = this.labelsBySession.get(scopeId) ?? new Map<string, string>();
              labels.set(label, tab.targetId);
              this.labelsBySession.set(scopeId, labels);
            }
            activeGuest = guest;
            activeGuestId = tab.webContentsId;
            if (guest.getURL() !== url) await guest.loadURL(url);
            assertActive();
            this.requireCurrentRegisteredGuest(tab, guest);
            this.activeTargets.set(scopeId, { targetId: tab.targetId });
            return { ok: true, ...describeTab(tab, resolveGuest(tab)) };
          };
          return this.enqueue(tab.webContentsId, () => this.runInitialPageAction(tab, created, openPage));
        });
        return this.withOpenTabLabel(scopeId, label, open);
      }

      const tab = selectedTab;
      if (command.action === 'focus' || command.action === 'close') {
        if (!tab)
          throw new Error(targetId ? `Browser tab not found: ${targetId}` : 'No browser tab.');
        if (command.action === 'focus') {
          return withPanelLease(() => {
            const guest = resolveGuest(tab);
            // Tool focus chooses this execution's default target. Presentation
            // stays with the user even when several executions share a sidebar.
            this.activeTargets.set(scopeId, { targetId: tab.targetId, explicitlyFocused: true });
            return { ok: true, ...describeTab(tab, guest) };
          });
        }
        return withPanelLease(() => {
          if (tab.headless) this.backgroundHost.close(tab.webContentsId);
          else this.sendToRenderer(BrowserIpc.AgentCloseTab, { sessionId, targetId: tab.targetId });
          this.discardTabRuntime(tab);
          this.removeRegisteredTab(scopeId, tab.targetId);
          return { ok: true, targetId: tab.targetId };
        });
      }

      if (!tab && targetId) throw new Error(`Browser tab not found: ${targetId}`);
      if (!tab && command.action === 'navigate') {
        return withPanelLease(async () => {
          const { tab: target, created } = await this.getActiveTab(
            scopeId,
            sessionId,
            profile,
            operationController.signal,
            {
              headless,
              assertCurrent: assertActive,
              ownerSessionId: executionScope?.ownerSessionId,
            },
          );
          const navigatePage = async () => {
            const guest = resolveGuest(target);
            activeGuest = guest;
            activeGuestId = target.webContentsId;
            return this.executeOnGuest(
              command,
              target,
              guest,
              assertActive,
              sessionId,
              profile,
              operationController.signal,
            );
          };
          return this.enqueue(target.webContentsId, () => this.runInitialPageAction(target, created, navigatePage));
        });
      }
      if (!tab) throw new Error('No browser tab is open. Use action=open first.');
      const assertUserInteractionAllowsCommand = () => {
        if (USER_LOCK_READ_ACTIONS.has(command.action)) return;
        if (this.userInteractionLocks.has(tab.webContentsId)) {
          throw new Error('The user is annotating the browser. Retry after they finish.');
        }
        if (this.listLiveTabs(scopeId).some(candidate =>
          this.userInteractionLocks.has(candidate.webContentsId),
        )) {
          throw new Error('The user is annotating another browser tab. Retry after they finish.');
        }
      };
      assertUserInteractionAllowsCommand();
      return this.enqueue(tab.webContentsId, async () => {
        if (cancelled) throw new Error('Browser command timed out.');
        assertUserInteractionAllowsCommand();
        const guest = resolveGuest(tab);
        activeGuest = guest;
        activeGuestId = tab.webContentsId;
        const executeOnGuest = async () => {
          assertActive();
          const generation = this.navigationGenerations.get(tab.webContentsId) ?? 0;
          const assertChooserCurrent = () => {
            assertActive();
            if (
              this.resolveRegisteredGuest(tab) !== guest ||
              !this.ownedDebuggerGuests.has(tab.webContentsId) ||
              this.tabsBySession.get(browserScopeId(sessionId, profile))?.get(tab.targetId)
                ?.webContentsId !== tab.webContentsId ||
              (this.navigationGenerations.get(tab.webContentsId) ?? 0) !== generation ||
              (executionScope &&
                this.executionScopes.get(sessionId)?.runId !== executionScope.runId)
            ) {
              throw new Error('The file chooser page or native run changed.');
            }
          };
          const needsCapture = command.action === 'act' || command.action === 'upload';
          const finishCapture = needsCapture
            ? await (async () => {
                await this.enableDebuggerDomains(tab, guest);
                return this.fileChoosers.begin({
                  tab,
                  guest,
                  runId: executionScope?.runId,
                  signal,
                  assertCurrent: assertChooserCurrent,
                });
              })()
            : undefined;
          try {
            const pending = this.blockedFileChooserResult(tab.webContentsId);
            const observing = command.action === 'act' && nestedKind === 'wait';
            const result =
              pending &&
              locksInteraction &&
              !observing &&
              !['upload', 'close', 'navigate'].includes(command.action)
                ? pending
                : await this.executeOnGuest(
                    command,
                    tab,
                    guest,
                    assertActive,
                    sessionId,
                    profile,
                    operationController.signal,
                  );
            const sendsInput =
              command.action === 'act' &&
              [
                'click',
                'clickCoords',
                'type',
                'press',
                'hover',
                'drag',
                'select',
                'fill',
                'batch',
              ].includes(nestedKind ?? '');
            if (sendsInput && !guest.isDestroyed() && !this.dialogs.has(tab.webContentsId))
              await this.fileChoosers.settle(guest, signal);
            assertActive();
            await finishCapture?.();
            const chooser = this.blockedFileChooserResult(tab.webContentsId);
            if (!chooser) return result;
            const envelope = asRecord(result);
            if (Array.isArray(envelope?.content) && asRecord(envelope?.details)) {
              return {
                ...envelope,
                content: [...envelope.content, { type: 'text', text: JSON.stringify(chooser) }],
                details: { ...asRecord(envelope.details), ...chooser },
              };
            }
            return { ...envelope, ...chooser };
          } finally {
            await finishCapture?.();
          }
        };
        return locksInteraction
          ? withPanelLease(() => {
              if (!tab.headless) this.requireCurrentRegisteredGuest(tab, guest);
              return this.withAgentInteractionLease(
                tab,
                sessionId,
                profile,
                operationController.signal,
                () => {
                  this.requireCurrentRegisteredGuest(tab, guest);
                  return executeOnGuest();
                },
              );
            })
          : executeOnGuest();
      });
    })().finally(() => {
      try {
        if (blockedFileNavigation)
          throw new Error('Local file navigation was blocked by the browser filesystem policy.');
        if (
          activeGuest &&
          !activeGuest.isDestroyed() &&
          executionScope?.allowLocalFiles === false &&
          /^file:/iu.test(activeGuest.getURL())
        ) {
          throw new Error('Local file pages are unavailable under this browser filesystem policy.');
        }
        if (
          this.intervention.read(interventionSessionId)?.phase === BrowserInterventionPhase.Stopping
        )
          this.clearInterventionActions(interventionSessionId);
      } finally {
        for (const removeGuard of fileNavigationGuards.values()) removeGuard();
        tracked.finish();
      }
    });
    return this.withCommandDeadline(
      operation,
      error => {
        cancelled = true;
        operationController.abort(error);
        const guestDebugger =
          activeGuestId === null ? undefined : this.activeEvaluations.get(activeGuestId);
        if (guestDebugger) {
          void guestDebugger.sendCommand('Runtime.terminateExecution').catch((): void => undefined);
        }
        if (typeof activeGuest?.stop === 'function') activeGuest.stop();
        if (activeGuest) this.snapshots.delete(activeGuest.id);
        if (activeGuestId !== null && this.backgroundHost.has(activeGuestId)) {
          this.backgroundHost.close(activeGuestId);
        }
        return error;
      },
      signal,
      requestedTimeoutMs,
    );
  }

  private clearInterventionActions(sessionId: string): void {
    for (const tabs of this.tabsBySession.values()) {
      for (const tab of tabs.values()) {
        if (tab.sessionId !== sessionId) continue;
        this.clearArmedDialog(tab.webContentsId);
        this.clearArmedUpload(
          tab.webContentsId,
          webContents.fromId(tab.webContentsId) ?? undefined,
        );
        this.fileChoosers.retire(tab.webContentsId);
        cancelBrowserAgentDownloadsForWebContents(tab.webContentsId);
        this.snapshots.delete(tab.webContentsId);
        this.ariaRefState.delete(tab.webContentsId);
        this.snapshotLabelAnnotations.delete(tab.webContentsId);
        this.snapshotDeltaState.delete(tab.webContentsId);
      }
    }
  }

  private withCommandDeadline<T>(
    operation: Promise<T>,
    onCancel: (error: Error) => Error,
    signal?: AbortSignal,
    timeoutMs = COMMAND_TIMEOUT_MS,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', handleAbort);
        this.pendingCommandRejectors.delete(rejectPending);
        callback();
      };
      const rejectPending = (error: Error) => finish(() => reject(onCancel(error)));
      const handleAbort = () => rejectPending(new Error('Browser request was cancelled.'));
      const timer = setTimeout(
        () => rejectPending(new Error('Browser command timed out.')),
        timeoutMs,
      );
      this.pendingCommandRejectors.add(rejectPending);
      if (signal?.aborted) handleAbort();
      else signal?.addEventListener('abort', handleAbort, { once: true });
      operation.then(
        value => finish(() => resolve(value)),
        error => finish(() => reject(error)),
      );
    });
  }

  private executeInBrowserWorld<T>(guest: Electron.WebContents, code: string): Promise<T> {
    return guest.executeJavaScriptInIsolatedWorld(
      BROWSER_AGENT_WORLD_ID,
      [{ code }],
      false,
    ) as Promise<T>;
  }

  private async executeInDebuggerWorld<T>(
    guestDebugger: Electron.Debugger,
    frameId: string,
    code: string,
  ): Promise<T> {
    const world = (await guestDebugger.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: 'browser-agent-frame',
      grantUniveralAccess: false,
    })) as { executionContextId?: number };
    if (!world.executionContextId) throw new Error('The frame execution context is unavailable.');
    const response = (await guestDebugger.sendCommand('Runtime.evaluate', {
      expression: code,
      contextId: world.executionContextId,
      awaitPromise: true,
      returnByValue: true,
    })) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          'Browser frame evaluation failed.',
      );
    }
    return response.result?.value as T;
  }

  private async executeInTargetWorld<T>(
    tab: RegisteredTab,
    guest: Electron.WebContents,
    frameSelector: string,
    code: string,
  ): Promise<T> {
    if (!frameSelector) return this.executeInBrowserWorld<T>(guest, code);
    const guestDebugger = await this.enableDebuggerDomains(tab, guest);
    const { frameId } = await this.resolveBrowserFrameContext(guestDebugger, frameSelector);
    return this.executeInDebuggerWorld<T>(guestDebugger, frameId, code);
  }

  private async resolveBrowserFrameContext(
    guestDebugger: Electron.Debugger,
    frameSelector = '',
    requireDocumentNode = false,
  ): Promise<{ frameId: string; documentNodeId: number; offsetX: number; offsetY: number }> {
    const frameTree = (await guestDebugger.sendCommand('Page.getFrameTree')) as {
      frameTree?: { frame?: { id?: string } };
    };
    const rootFrameId = frameTree.frameTree?.frame?.id;
    if (!rootFrameId) throw new Error('The page execution context is unavailable.');
    if (!frameSelector && !requireDocumentNode) {
      return { frameId: rootFrameId, documentNodeId: 0, offsetX: 0, offsetY: 0 };
    }
    const documentNode = (await guestDebugger.sendCommand('DOM.getDocument', {
      depth: 1,
      pierce: true,
    })) as { root?: { nodeId?: number } };
    const rootNodeId = documentNode.root?.nodeId;
    if (!rootNodeId) throw new Error('The page document is unavailable.');
    if (!frameSelector) {
      return { frameId: rootFrameId, documentNodeId: rootNodeId, offsetX: 0, offsetY: 0 };
    }
    const selectors = frameSelector.split(FRAME_PATH_SEPARATOR).filter(Boolean);
    let currentDocumentNodeId = rootNodeId;
    let currentFrameId = rootFrameId;
    let offsetX = 0;
    let offsetY = 0;
    for (const [index, selector] of selectors.entries()) {
      const frameNode = (await guestDebugger.sendCommand('DOM.querySelector', {
        nodeId: currentDocumentNodeId,
        selector,
      })) as { nodeId?: number };
      if (!frameNode.nodeId) throw new Error('The snapshot frame is no longer available.');
      const described = (await guestDebugger.sendCommand('DOM.describeNode', {
        nodeId: frameNode.nodeId,
        depth: 1,
        pierce: true,
      })) as {
        node?: {
          frameId?: string;
          contentDocument?: { nodeId?: number; frameId?: string };
        };
      };
      const nextFrameId = described.node?.frameId ?? described.node?.contentDocument?.frameId;
      const nextDocumentNodeId = described.node?.contentDocument?.nodeId;
      if (!nextFrameId || (index < selectors.length - 1 && !nextDocumentNodeId)) {
        throw new Error('The snapshot frame is no longer available.');
      }
      const box = (await guestDebugger.sendCommand('DOM.getBoxModel', {
        nodeId: frameNode.nodeId,
      })) as { model?: { content?: number[] } };
      const content = box.model?.content;
      offsetX = Number(content?.[0]) || 0;
      offsetY = Number(content?.[1]) || 0;
      currentFrameId = nextFrameId;
      currentDocumentNodeId = nextDocumentNodeId ?? 0;
    }
    if (requireDocumentNode && !currentDocumentNodeId) {
      throw new Error('The snapshot frame is no longer available.');
    }
    return {
      frameId: currentFrameId,
      documentNodeId: currentDocumentNodeId,
      offsetX,
      offsetY,
    };
  }

  private async resolveTargetFrameOffset(
    tab: RegisteredTab,
    guest: Electron.WebContents,
    frameSelector: string,
  ): Promise<{ x: number; y: number }> {
    if (!frameSelector) return { x: 0, y: 0 };
    const guestDebugger = await this.enableDebuggerDomains(tab, guest);
    const context = await this.resolveBrowserFrameContext(guestDebugger, frameSelector);
    return { x: context.offsetX, y: context.offsetY };
  }

  private async evaluateWithDebugger(
    tab: RegisteredTab,
    guest: Electron.WebContents,
    fn: string,
    timeoutMs: number,
    ref?: {
      expression: string;
      frameSelector: string;
      worldFrameSelector: string;
      aria: boolean;
    },
    assertActive: () => void = () => undefined,
  ): Promise<unknown> {
    const marker = ref ? `browser-agent-evaluate-${randomBytes(12).toString('hex')}` : null;
    if (ref) {
      const marked = await this.executeInTargetWorld<boolean>(
        tab,
        guest,
        ref.worldFrameSelector,
        `(() => {
          const element = ${ref.expression};
          if (!element?.isConnected) return false;
          const autocompleteTokens = (element.getAttribute('autocomplete') || '')
            .toLowerCase()
            .split(/\\s+/)
            .filter(Boolean);
          if (
            element.matches('input[type="password"], input[type="hidden"]') ||
            autocompleteTokens.some(token =>
              ['current-password', 'new-password', 'one-time-code'].includes(token),
            )
          ) return false;
          element.setAttribute('data-browser-agent-evaluate', ${JSON.stringify(marker)});
          return true;
        })()`,
      );
      if (!marked) throw new Error('The element ref is stale. Take a new snapshot.');
    }
    const guestDebugger = await this.enableDebuggerDomains(tab, guest);
    try {
      const { frameId } = await this.resolveBrowserFrameContext(
        guestDebugger,
        ref?.frameSelector ?? '',
      );
      const world = (await guestDebugger.sendCommand('Page.createIsolatedWorld', {
        frameId,
        worldName: 'browser-agent-evaluate',
        grantUniveralAccess: false,
      })) as { executionContextId?: number };
      if (!world.executionContextId) throw new Error('The page execution context is unavailable.');
      const expression = `(async () => {
        const fnSource = ${JSON.stringify(fn)};
        let callable;
        try { callable = (0, eval)('(' + fnSource + ')'); }
        catch { callable = new Function('el', 'return (async () => {' + fnSource + '})()'); }
        if (typeof callable !== 'function') throw new Error('fn must evaluate to a function.');
        const element = ${marker ? `document.querySelector('[data-browser-agent-evaluate="${marker}"]')` : 'undefined'};
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Browser evaluation timed out.')), ${timeoutMs}));
        return await Promise.race([Promise.resolve(callable(element)), timeout]);
      })()`;
      this.activeEvaluations.set(tab.webContentsId, guestDebugger);
      assertActive();
      const response = (await guestDebugger.sendCommand('Runtime.evaluate', {
        expression,
        contextId: world.executionContextId,
        awaitPromise: true,
        returnByValue: true,
        timeout: timeoutMs,
        userGesture: false,
      })) as {
        result?: { value?: unknown; unserializableValue?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      };
      if (response.exceptionDetails) {
        throw new Error(
          response.exceptionDetails.exception?.description ??
            response.exceptionDetails.text ??
            'Browser evaluation failed.',
        );
      }
      return response.result?.value ?? response.result?.unserializableValue ?? null;
    } catch (error) {
      if (/timed out|timeout|execution was terminated/i.test(serializeError(error))) {
        await guestDebugger.sendCommand('Runtime.terminateExecution').catch((): void => undefined);
      }
      throw error;
    } finally {
      if (this.activeEvaluations.get(tab.webContentsId) === guestDebugger) {
        this.activeEvaluations.delete(tab.webContentsId);
      }
      if (marker && !guest.isDestroyed()) {
        await this.executeInTargetWorld(
          tab,
          guest,
          ref?.worldFrameSelector ?? '',
          `(${ref?.expression ?? 'null'})?.removeAttribute('data-browser-agent-evaluate')`,
        ).catch((): void => undefined);
      }
    }
  }

  private resolveRegisteredGuest(tab: RegisteredTab): Electron.WebContents {
    const guest = webContents.fromId(tab.webContentsId);
    if (!guest || !this.isRegisteredGuestAvailable(tab)) {
      throw new Error('The browser tab is no longer available.');
    }
    const failure = tab.headless ? this.backgroundHost.getFailure(tab.webContentsId) : null;
    if (failure) throw new Error(failure);
    return guest;
  }

  private requireCurrentRegisteredGuest(
    tab: RegisteredTab,
    guest: Electron.WebContents,
  ): RegisteredTab {
    const current = this.tabsBySession.get(browserScopeId(tab.sessionId, tab.profile))?.get(tab.targetId);
    if (
      !current ||
      current.webContentsId !== tab.webContentsId ||
      current.ownerId !== tab.ownerId ||
      this.resolveRegisteredGuest(current) !== guest
    ) throw new Error('The browser page is no longer available.');
    return current;
  }

  private isRegisteredGuestAvailable(tab: RegisteredTab): boolean {
    const guest = webContents.fromId(tab.webContentsId);
    if (guest && isBrowserSessionPolicyGuest(guest)) return false;
    if (tab.headless) return Boolean(guest && this.backgroundHost.owns(tab, guest));
    // Ownership and webContents type are stable across Electron wrapper
    // recreation; Session object identity is not.
    return Boolean(
      guest &&
      !guest.isDestroyed() &&
      guest.getType() === 'webview' &&
      this.isAllowedBrowserHost(tab.ownerId, guest.hostWebContents?.id ?? -1) &&
      this.isTrustedRenderer(tab.ownerId),
    );
  }

  private canTransferRecordingNetworkScope(fromSessionId: string, toSessionId: string): boolean {
    const isTemporary = (id: string): boolean => /^temp-\d+$/u.test(id);
    if (this.executionScopes.get(toSessionId)?.ownerSessionId) return false;
    if (fromSessionId === '__home__') return isTemporary(toSessionId) || this.getSessionWorkspace(toSessionId) !== null;
    return isTemporary(fromSessionId) &&
      (toSessionId === '__home__' || this.getSessionWorkspace(toSessionId) !== null);
  }

  private resolveRecordingNetworkTarget(
    ownerId: number,
    profile: BrowserAgentProfile,
    page: RecordingNetworkPageRef,
  ): RecordingNetworkTarget | undefined {
    const scope = browserScopeId(page.resourceSessionId, profile);
    const registered = (): RegisteredTab | undefined => this.tabsBySession.get(scope)?.get(page.targetId);
    const tab = registered();
    if (!tab || tab.headless || tab.ownerId !== ownerId || tab.webContentsId !== page.expectedWebContentsId ||
        !this.isRegisteredGuestAvailable(tab)) return;
    const guest = webContents.fromId(tab.webContentsId);
    if (!guest) return;
    const isCurrent = (): boolean => {
      const latest = registered();
      return Boolean(latest && !latest.headless && latest.ownerId === ownerId && latest.webContentsId === tab.webContentsId &&
        !guest.isDestroyed() && webContents.fromId(tab.webContentsId) === guest &&
        this.isAllowedBrowserHost(ownerId, guest.hostWebContents?.id ?? -1));
    };
    return {
      page, guest, isCurrent,
      prepare: async () => {
        if (!isCurrent()) return;
        const guestDebugger = this.ensureOwnedDebugger(tab, guest);
        let ready = this.recordingNetworkReady.get(tab.webContentsId);
        if (!ready) {
          ready = Promise.all([
            this.enableObservedNetwork(tab.webContentsId, guestDebugger),
            guestDebugger.sendCommand('Page.enable'),
          ]).then(() => guestDebugger.sendCommand('Page.setLifecycleEventsEnabled', { enabled: true }).catch((): undefined => undefined));
          this.recordingNetworkReady.set(tab.webContentsId, ready);
          void ready.catch(() => {
            if (this.recordingNetworkReady.get(tab.webContentsId) === ready) this.recordingNetworkReady.delete(tab.webContentsId);
          });
        }
        await ready;
        if (!isCurrent() || !this.ownedDebuggerGuests.has(tab.webContentsId) ||
            this.recordingNetworkReady.get(tab.webContentsId) !== ready) return;
        return guestDebugger.sendCommand('Page.getFrameTree');
      },
      readResponseBody: async requestId => {
        const buffers = this.recordingNetworkBuffers.get(tab.webContentsId);
        if (!buffers || !(await buffers) || !isCurrent() ||
            this.recordingNetworkBuffers.get(tab.webContentsId) !== buffers ||
            !this.ownedDebuggerGuests.has(tab.webContentsId)) return undefined;
        return guest.debugger.sendCommand('Network.getResponseBody', { requestId });
      },
    };
  }

  private ensureOwnedDebugger(tab: RegisteredTab, guest: Electron.WebContents): Electron.Debugger {
    const guestDebugger = guest.debugger;
    if (guestDebugger.isAttached()) {
      if (!this.ownedDebuggerGuests.has(tab.webContentsId)) {
        throw new Error(
          'Browser diagnostics are unavailable because another debugger is attached to this tab.',
        );
      }
      return guestDebugger;
    }
    this.recordingNetworkBuffers.delete(tab.webContentsId);
    guestDebugger.attach('1.3');
    this.ownedDebuggerGuests.add(tab.webContentsId);
    return guestDebugger;
  }

  private enableObservedNetwork(webContentsId: number, guestDebugger: Electron.Debugger): Promise<boolean> {
    const existing = this.recordingNetworkBuffers.get(webContentsId);
    if (existing) return existing;
    const ready = guestDebugger.sendCommand('Network.enable', RECORDING_NETWORK_BUFFER_OPTIONS).then(
      () => true,
      async () => {
        if (this.recordingNetworkBuffers.get(webContentsId) !== ready) return false;
        await guestDebugger.sendCommand('Network.enable');
        return false;
      },
    );
    this.recordingNetworkBuffers.set(webContentsId, ready);
    void ready.catch(() => {
      if (this.recordingNetworkBuffers.get(webContentsId) === ready)
        this.recordingNetworkBuffers.delete(webContentsId);
    });
    return ready;
  }

  private async enableDebuggerDomains(
    tab: RegisteredTab,
    guest: Electron.WebContents,
  ): Promise<Electron.Debugger> {
    const guestDebugger = this.ensureOwnedDebugger(tab, guest);
    await Promise.all([
      tab.headless ? guestDebugger.sendCommand('Network.enable') :
        this.enableObservedNetwork(tab.webContentsId, guestDebugger),
      guestDebugger.sendCommand('Runtime.enable'),
      guestDebugger.sendCommand('Page.enable'),
      guestDebugger.sendCommand('DOM.enable'),
      ...(tab.headless
        ? [guestDebugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })]
        : []),
    ]);
    return guestDebugger;
  }

  private clearArmedDialog(webContentsId: number): BrowserDialogResponse | undefined {
    const armed = this.armedDialogs.get(webContentsId);
    if (armed) {
      clearTimeout(armed.timer);
      if (armed.leaseOwner === 'persistent') this.releaseAgentInteractionLease(webContentsId);
    }
    this.armedDialogs.delete(webContentsId);
    return armed;
  }

  private blockedDialogResult(webContentsId: number): Record<string, unknown> | null {
    const pending = this.dialogs.get(webContentsId);
    if (!pending) return null;
    return {
      blockedByDialog: true,
      browserState: {
        dialogs: {
          pending: [
            {
              id: pending.id,
              type: pending.type,
              message: pending.message,
              ...(pending.defaultPrompt !== undefined
                ? { defaultPrompt: pending.defaultPrompt }
                : {}),
            },
          ],
          recent: [],
        },
      },
    };
  }

  private clearArmedUpload(
    webContentsId: number,
    guest?: Electron.WebContents,
    error = new Error('The pending file chooser was cancelled.'),
  ): BrowserUploadResponse | undefined {
    const armed = this.armedUploads.get(webContentsId);
    if (armed) {
      clearTimeout(armed.timer);
      armed.reject(error);
      if (armed.leaseOwner === 'persistent') this.releaseAgentInteractionLease(webContentsId);
    }
    this.armedUploads.delete(webContentsId);
    if (guest && !guest.isDestroyed() && guest.debugger.isAttached()) {
      void this.fileChoosers.sync(guest).catch((): void => undefined);
    }
    return armed;
  }

  private async armUpload(
    tab: RegisteredTab,
    guest: Electron.WebContents,
    files: string[],
    assertActive: () => void = () => undefined,
  ): Promise<{ completion: Promise<void> }> {
    assertActive();
    this.clearArmedUpload(tab.webContentsId, guest);
    const guestDebugger = await this.enableDebuggerDomains(tab, guest);
    assertActive();
    let resolveCompletion!: () => void;
    let rejectCompletion!: (error: Error) => void;
    const completion = new Promise<void>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    void completion.catch((): void => undefined);
    const timer = setTimeout(() => {
      this.clearArmedUpload(
        tab.webContentsId,
        guest,
        new Error('Timed out waiting for a file chooser.'),
      );
    }, ARMED_INTERACTION_TIMEOUT_MS);
    timer.unref?.();
    this.armedUploads.set(tab.webContentsId, {
      files,
      timer,
      resolve: resolveCompletion,
      reject: rejectCompletion,
      leaseOwner: 'current',
      assertActive,
    });
    try {
      assertActive();
      await guestDebugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
      assertActive();
    } catch (error) {
      this.clearArmedUpload(tab.webContentsId, guest);
      throw error;
    }
    return { completion };
  }

  private blockedFileChooserResult(webContentsId: number): Record<string, unknown> | null {
    const fileChooser = this.fileChoosers.read(webContentsId);
    return fileChooser
      ? {
          blockedByFileChooser: true,
          fileChooser,
          message:
            'A file chooser is waiting on this target. Use upload with paths and targetId to complete this same selection; no further click is needed.',
        }
      : null;
  }

  private appendLog(
    store: Map<number, BrowserLogEntry[]>,
    id: number,
    entry: BrowserLogEntry,
  ): void {
    const entries = store.get(id) ?? [];
    entries.push(entry);
    if (entries.length > MAX_LOG_ENTRIES) entries.splice(0, entries.length - MAX_LOG_ENTRIES);
    store.set(id, entries);
  }

  private installGuestRuntime(tab: RegisteredTab): void {
    if (this.runtimeCleanup.has(tab.webContentsId)) return;
    const guest = webContents.fromId(tab.webContentsId);
    if (!guest || guest.isDestroyed()) return;

    const handleConsole = (details: { level: string; message: string; sourceId?: string }) => {
      const level = details.level;
      const text = details.message.slice(0, 4_000);
      if (!text) return;
      const entry = {
        timestamp: Date.now(),
        level,
        text,
        ...(details.sourceId ? { url: sanitizeUrlForModel(details.sourceId) } : {}),
      };
      this.appendLog(this.consoleLogs, tab.webContentsId, entry);
      if (level === 'error') this.appendLog(this.errorLogs, tab.webContentsId, entry);
    };
    const canObserveConsole = typeof guest.on === 'function' && typeof guest.off === 'function';
    if (canObserveConsole) guest.on('console-message', handleConsole);

    const handleDebuggerMessage = (
      _event: Electron.Event,
      method: string,
      params: Record<string, unknown>,
      debuggerSessionId?: string,
    ) => {
      if (!tab.headless) this.recordingNetwork.observe(guest, method, params, debuggerSessionId);
      if (method === 'Page.fileChooserOpened' && debuggerSessionId) {
        this.clearArmedUpload(
          tab.webContentsId,
          guest,
          new Error('The file chooser belongs to an unsupported debugger frame session.'),
        );
        this.fileChoosers.retire(tab.webContentsId);
        this.appendLog(this.errorLogs, tab.webContentsId, {
          timestamp: Date.now(),
          level: 'error',
          text: 'The file chooser belongs to an unsupported debugger frame session.',
        });
        return;
      }
      if (method === 'Page.frameNavigated' || method === 'Page.frameDetached')
        this.fileChoosers.retire(tab.webContentsId);
      if (method === 'Network.requestWillBeSent') {
        const request = params.request as Record<string, unknown> | undefined;
        const url = typeof request?.url === 'string' ? sanitizeUrlForModel(request.url) : '';
        const type = typeof params.type === 'string' ? params.type : 'Other';
        const requestId = typeof params.requestId === 'string' ? params.requestId : null;
        if (url) {
          const entry: BrowserLogEntry = {
            timestamp: Date.now(),
            level: type,
            text: url,
            url,
            ...(typeof request?.method === 'string' ? { method: request.method } : {}),
          };
          this.appendLog(this.requestLogs, tab.webContentsId, entry);
          if (requestId) {
            const entries = this.networkRequestsById.get(tab.webContentsId) ?? new Map();
            entries.set(requestId, entry);
            this.networkRequestsById.set(tab.webContentsId, entries);
          }
        }
        if (requestId) {
          const pending = this.pendingNetworkRequests.get(tab.webContentsId) ?? new Set<string>();
          pending.add(requestId);
          this.pendingNetworkRequests.set(tab.webContentsId, pending);
          this.lastNetworkActivity.set(tab.webContentsId, Date.now());
        }
      } else if (method === 'Network.responseReceived') {
        const requestId = typeof params.requestId === 'string' ? params.requestId : null;
        const response = asRecord(params.response);
        const entry = requestId
          ? this.networkRequestsById.get(tab.webContentsId)?.get(requestId)
          : undefined;
        if (entry && typeof response?.status === 'number') {
          entry.status = response.status;
          entry.ok = response.status >= 200 && response.status < 400;
        }
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        const requestId = typeof params.requestId === 'string' ? params.requestId : null;
        if (requestId) this.pendingNetworkRequests.get(tab.webContentsId)?.delete(requestId);
        if (method === 'Network.loadingFailed' && requestId) {
          const entry = this.networkRequestsById.get(tab.webContentsId)?.get(requestId);
          if (entry) {
            entry.ok = false;
            entry.failureText =
              typeof params.errorText === 'string' ? params.errorText.slice(0, 1_000) : 'failed';
          }
        }
        this.lastNetworkActivity.set(tab.webContentsId, Date.now());
      } else if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails as Record<string, unknown> | undefined;
        const exception = asRecord(details?.exception);
        const text =
          typeof exception?.description === 'string'
            ? exception.description.slice(0, 4_000)
            : typeof details?.text === 'string'
              ? details.text.slice(0, 4_000)
              : 'Page exception';
        this.appendLog(this.errorLogs, tab.webContentsId, {
          timestamp: Date.now(),
          level: 'error',
          text,
          url: sanitizeUrlForModel(guest.getURL()),
        });
      } else if (method === 'Page.javascriptDialogOpening') {
        const dialogState = {
          id: randomUUID(),
          type: typeof params.type === 'string' ? params.type : 'alert',
          message: typeof params.message === 'string' ? params.message.slice(0, 4_000) : '',
          ...(typeof params.defaultPrompt === 'string'
            ? { defaultPrompt: params.defaultPrompt.slice(0, 4_000) }
            : {}),
        };
        this.dialogs.set(tab.webContentsId, dialogState);
        const armed = this.armedDialogs.get(tab.webContentsId);
        if (armed) {
          clearTimeout(armed.timer);
          this.armedDialogs.delete(tab.webContentsId);
          void Promise.resolve()
            .then(() => {
              armed.assertActive?.();
              return guest.debugger.sendCommand('Page.handleJavaScriptDialog', {
                accept: armed.accept,
                ...(armed.accept && dialogState.type === 'prompt' && armed.promptText !== undefined
                  ? { promptText: armed.promptText }
                  : {}),
              });
            })
            .then(() => {
              armed.assertActive?.();
              this.dialogs.delete(tab.webContentsId);
            })
            .catch(error =>
              this.appendLog(this.errorLogs, tab.webContentsId, {
                timestamp: Date.now(),
                level: 'error',
                text: sanitizeErrorForModel(error),
              }),
            )
            .finally(() => {
              if (armed.leaseOwner === 'persistent') {
                this.releaseAgentInteractionLease(tab.webContentsId);
              }
            });
        }
      } else if (method === 'Page.javascriptDialogClosed') {
        this.dialogs.delete(tab.webContentsId);
      } else if (method === 'Page.fileChooserOpened') {
        const armed = this.armedUploads.get(tab.webContentsId);
        if (armed) clearTimeout(armed.timer);
        this.armedUploads.delete(tab.webContentsId);
        if (armed) {
          const backendNodeId = params.backendNodeId;
          void (async () => {
            try {
              armed.assertActive?.();
              if (typeof backendNodeId !== 'number') {
                throw new Error('The file chooser did not identify its input element.');
              }
              const files = this.resolveUploadPaths(tab.sessionId, armed.files);
              armed.assertActive?.();
              await guest.debugger.sendCommand('DOM.setFileInputFiles', {
                files,
                backendNodeId,
              });
              armed.assertActive?.();
              armed.resolve();
            } catch (error) {
              armed.reject(new Error(sanitizeErrorForModel(error)));
            } finally {
              await this.fileChoosers.sync(guest).catch((): void => undefined);
              if (armed.leaseOwner === 'persistent') {
                this.releaseAgentInteractionLease(tab.webContentsId);
              }
            }
          })();
        } else if (this.fileChoosers.capture(tab, guest, params)) {
          // Retained until a later admitted upload on this exact page and native run.
        } else if (tab.headless) {
          this.appendLog(this.errorLogs, tab.webContentsId, {
            timestamp: Date.now(),
            level: 'error',
            text: 'The background file chooser was blocked. Use action=upload with an authorized workspace file.',
          });
          if (typeof params.backendNodeId === 'number') {
            void guest.debugger
              .sendCommand('DOM.setFileInputFiles', {
                files: [],
                backendNodeId: params.backendNodeId,
              })
              .catch((): void => undefined);
          }
        }
      }
    };

    const handleDebuggerDetach = () => {
      this.recordingNetworkReady.delete(tab.webContentsId);
      this.recordingNetworkBuffers.delete(tab.webContentsId);
      this.recordingNetwork.detach(guest, true);
      this.fileChoosers.retire(tab.webContentsId);
      this.ownedDebuggerGuests.delete(tab.webContentsId);
      this.pendingNetworkRequests.delete(tab.webContentsId);
      this.networkRequestsById.delete(tab.webContentsId);
    };
    const handleRecordingGuestGone = () => {
      this.recordingNetworkReady.delete(tab.webContentsId);
      this.recordingNetworkBuffers.delete(tab.webContentsId);
      this.recordingNetwork.detach(guest);
    };
    const handleRecordingGuestProcessGone = () => {
      this.recordingNetworkReady.delete(tab.webContentsId);
      this.recordingNetworkBuffers.delete(tab.webContentsId);
      this.recordingNetwork.detach(guest, true);
    };
    const handleRecordingDebuggerAvailable = () => this.recordingNetwork.recover(guest);
    if (canObserveConsole) {
      guest.on('destroyed', handleRecordingGuestGone);
      guest.on('render-process-gone', handleRecordingGuestProcessGone);
      guest.on('devtools-closed', handleRecordingDebuggerAvailable);
      guest.on('did-finish-load', handleRecordingDebuggerAvailable);
    }
    const handleNavigation = (...args: unknown[]) => {
      this.fileChoosers.retire(tab.webContentsId);
      const isMainFrame = typeof args[3] === 'boolean' ? args[3] : true;
      if (!isMainFrame) return;
      this.navigationGenerations.set(
        tab.webContentsId,
        (this.navigationGenerations.get(tab.webContentsId) ?? 0) + 1,
      );
      this.snapshots.delete(tab.webContentsId);
      this.ariaRefState.delete(tab.webContentsId);
      this.clearArmedDialog(tab.webContentsId);
      this.clearArmedUpload(tab.webContentsId, guest);
    };
    if (canObserveConsole) guest.on('did-start-navigation', handleNavigation);

    const guestDebugger = guest.debugger;
    guestDebugger.on('detach', handleDebuggerDetach);
    guestDebugger.on('message', handleDebuggerMessage);
    try {
      void this.enableDebuggerDomains(tab, guest).catch((): void => undefined);
    } catch (error) {
      console.warn(
        `[BrowserAgentBridge] Failed to initialize guest diagnostics (guest=${tab.webContentsId}): ${serializeError(error)}`,
      );
    }

    this.runtimeCleanup.set(tab.webContentsId, () => {
      this.recordingNetworkReady.delete(tab.webContentsId);
      this.recordingNetworkBuffers.delete(tab.webContentsId);
      this.recordingNetwork.detach(guest);
      this.fileChoosers.retire(tab.webContentsId);
      if (canObserveConsole) guest.off('console-message', handleConsole);
      if (canObserveConsole) guest.off('did-start-navigation', handleNavigation);
      if (canObserveConsole) {
        guest.off('destroyed', handleRecordingGuestGone);
        guest.off('render-process-gone', handleRecordingGuestProcessGone);
        guest.off('devtools-closed', handleRecordingDebuggerAvailable);
        guest.off('did-finish-load', handleRecordingDebuggerAvailable);
      }
      try {
        guestDebugger.off('message', handleDebuggerMessage);
        guestDebugger.off('detach', handleDebuggerDetach);
        if (this.ownedDebuggerGuests.has(tab.webContentsId) && guestDebugger.isAttached()) {
          guestDebugger.detach();
        }
      } catch {
        // The guest may already be destroyed.
      } finally {
        this.ownedDebuggerGuests.delete(tab.webContentsId);
      }
    });
  }

  private discardTabRuntime(tab: RegisteredTab): void {
    const operationId = this.agentInteractionLeases.get(tab.webContentsId)?.operationId;
    const waiter = operationId ? this.interactionAckWaiters.get(operationId) : undefined;
    if (
      waiter?.sessionId === tab.sessionId &&
      waiter.targetId === tab.targetId &&
      waiter.profile === tab.profile &&
      waiter.ownerId === tab.ownerId &&
      waiter.webContentsId === tab.webContentsId
    ) {
      waiter.reject(new Error('The browser page is no longer available.'));
    }
    this.userInteractionLocks.delete(tab.webContentsId);
    cancelBrowserAgentDownloadsForWebContents(tab.webContentsId);
    const activeEvaluation = this.activeEvaluations.get(tab.webContentsId);
    if (activeEvaluation) {
      void activeEvaluation.sendCommand('Runtime.terminateExecution').catch((): void => undefined);
      this.activeEvaluations.delete(tab.webContentsId);
    }
    this.snapshots.delete(tab.webContentsId);
    this.snapshotLabelAnnotations.delete(tab.webContentsId);
    this.snapshotDeltaState.delete(tab.webContentsId);
    this.runtimeCleanup.get(tab.webContentsId)?.();
    this.runtimeCleanup.delete(tab.webContentsId);
    this.consoleLogs.delete(tab.webContentsId);
    this.requestLogs.delete(tab.webContentsId);
    this.errorLogs.delete(tab.webContentsId);
    this.pendingNetworkRequests.delete(tab.webContentsId);
    this.networkRequestsById.delete(tab.webContentsId);
    this.lastNetworkActivity.delete(tab.webContentsId);
    this.navigationGenerations.delete(tab.webContentsId);
    this.ariaRefState.delete(tab.webContentsId);
    this.dialogs.delete(tab.webContentsId);
    this.clearArmedDialog(tab.webContentsId);
    const guest = webContents.fromId(tab.webContentsId) ?? undefined;
    this.clearArmedUpload(tab.webContentsId, guest);
    this.fileChoosers.retire(tab.webContentsId);
    // Keep an in-flight queue barrier until its operation settles. A session
    // promotion can unregister and immediately re-register the same guest;
    // dropping the barrier here would allow two commands to mutate it at once.
  }

  private async enqueue<T>(webContentsId: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.commandQueues.get(webContentsId) ?? Promise.resolve();
    const queued = previous.catch((): void => undefined).then(operation);
    const settled = queued.then(
      (): void => undefined,
      (): void => undefined,
    );
    this.commandQueues.set(webContentsId, settled);
    try {
      return await queued;
    } finally {
      if (this.commandQueues.get(webContentsId) === settled) {
        this.commandQueues.delete(webContentsId);
      }
    }
  }

  private resolveManagedOutputPath(
    sessionId: string,
    requestedPath: string | undefined,
    defaultName: string,
  ): string {
    const workspace =
      this.executionScopes.get(sessionId)?.workspaceDir ?? this.getSessionWorkspace(sessionId);
    if (!workspace || !path.isAbsolute(workspace)) {
      throw new Error('The task workspace is unavailable.');
    }
    const workspaceReal = fs.realpathSync(workspace);
    const candidate = requestedPath?.trim()
      ? path.resolve(workspaceReal, requestedPath)
      : path.join(workspaceReal, TASK_WORKSPACE_DIRECTORY, 'browser-artifacts', defaultName);
    const lexicalRelative = path.relative(workspaceReal, candidate);
    if (
      lexicalRelative.startsWith('..') ||
      path.isAbsolute(lexicalRelative) ||
      lexicalRelative === ''
    ) {
      throw new Error('The output path must stay inside the task workspace.');
    }
    const parent = path.dirname(candidate);
    const parentReal = this.ensureManagedOutputDirectory(workspaceReal, parent);
    const relativeToWorkspace = path.relative(
      workspaceReal,
      path.join(parentReal, path.basename(candidate)),
    );
    if (
      relativeToWorkspace.startsWith('..') ||
      path.isAbsolute(relativeToWorkspace) ||
      relativeToWorkspace === ''
    ) {
      throw new Error('The output path must stay inside the task workspace.');
    }
    const outputPath = path.join(parentReal, path.basename(candidate));
    if (fs.existsSync(outputPath)) {
      throw new Error('The output path already exists. Choose a new path.');
    }
    return outputPath;
  }

  private ensureManagedOutputDirectory(workspaceReal: string, directory: string): string {
    const lexicalRelative = path.relative(workspaceReal, directory);
    if (lexicalRelative.startsWith('..') || path.isAbsolute(lexicalRelative)) {
      throw new Error('The output path must stay inside the task workspace.');
    }
    const missingSegments: string[] = [];
    let existingAncestor = directory;
    while (!fs.existsSync(existingAncestor)) {
      const parent = path.dirname(existingAncestor);
      if (parent === existingAncestor) {
        throw new Error('The output path must stay inside the task workspace.');
      }
      missingSegments.unshift(path.basename(existingAncestor));
      existingAncestor = parent;
    }
    let current = fs.realpathSync(existingAncestor);
    const existingRelative = path.relative(workspaceReal, current);
    if (existingRelative.startsWith('..') || path.isAbsolute(existingRelative)) {
      throw new Error('The output path must stay inside the task workspace.');
    }
    for (const segment of missingSegments) {
      current = path.join(current, segment);
      fs.mkdirSync(current);
      const createdReal = fs.realpathSync(current);
      const createdRelative = path.relative(workspaceReal, createdReal);
      if (createdRelative.startsWith('..') || path.isAbsolute(createdRelative)) {
        throw new Error('The output path must stay inside the task workspace.');
      }
      current = createdReal;
    }
    if (!fs.statSync(current).isDirectory()) {
      throw new Error('The output path parent must be a directory.');
    }
    return current;
  }

  private assertManagedOutputPath(sessionId: string, outputPath: string): void {
    const workspace =
      this.executionScopes.get(sessionId)?.workspaceDir ?? this.getSessionWorkspace(sessionId);
    if (!workspace || !path.isAbsolute(workspace)) {
      throw new Error('The task workspace is unavailable.');
    }
    const workspaceReal = fs.realpathSync(workspace);
    const parentReal = fs.realpathSync(path.dirname(outputPath));
    const relative = path.relative(workspaceReal, path.join(parentReal, path.basename(outputPath)));
    if (relative.startsWith('..') || path.isAbsolute(relative) || relative === '') {
      throw new Error('The output path must stay inside the task workspace.');
    }
    if (fs.existsSync(outputPath)) {
      throw new Error('The output path already exists. Choose a new path.');
    }
  }

  private resolveUploadPaths(sessionId: string, requestedPaths: unknown): string[] {
    if (!Array.isArray(requestedPaths) || requestedPaths.length < 1 || requestedPaths.length > 20) {
      throw new Error('paths required.');
    }
    const workspace =
      this.executionScopes.get(sessionId)?.workspaceDir ?? this.getSessionWorkspace(sessionId);
    if (!workspace || !path.isAbsolute(workspace)) {
      throw new Error('The task workspace is unavailable.');
    }
    const workspaceReal = fs.realpathSync(workspace);
    return requestedPaths.map(rawPath => {
      if (typeof rawPath !== 'string' || !rawPath.trim()) throw new Error('Invalid upload path.');
      const resolved = path.resolve(workspaceReal, rawPath);
      const real = fs.realpathSync(resolved);
      const relative = path.relative(workspaceReal, real);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Upload files must stay inside the task workspace.');
      }
      if (!fs.statSync(real).isFile())
        throw new Error('Upload paths must reference regular files.');
      return real;
    });
  }

  private readActRequest(command: AgentBrowserCommand): Record<string, unknown> {
    const flattenedKey = LEGACY_FLATTENED_ACT_KEYS.find(key => Object.hasOwn(command, key));
    if (flattenedKey) {
      throw new Error(
        `action=act does not accept top-level ${flattenedKey}; put every act parameter inside request.`,
      );
    }
    const nested = asRecord(command.request);
    if (!nested || typeof nested.kind !== 'string') {
      throw new Error('action=act requires request.kind and nested act parameters.');
    }
    return { ...nested };
  }

  private captureAriaSnapshot(
    command: AgentBrowserCommand,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    snapshotId: string,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; details: Record<string, unknown> }> {
    return browserAgentSnapshots.captureAriaSnapshot.call(
      this.browserAgentSnapshotsContext,
      command,
      tab,
      guest,
      snapshotId,
    );
  }

  private captureSnapshot(
    command: AgentBrowserCommand,
    tab: RegisteredTab,
    guest: Electron.WebContents,
  ): Promise<{
    content: Array<
      { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
    >;
    details: Record<string, unknown>;
  }> {
    return browserAgentSnapshots.captureSnapshot.call(
      this.browserAgentSnapshotsContext,
      command,
      tab,
      guest,
    );
  }

  private normalizeScreenshotData(
    data: string,
    imageType: 'png' | 'jpeg',
  ): { data: string; width: number; height: number } {
    return browserAgentSnapshots.normalizeScreenshotData.call(
      this.browserAgentSnapshotsContext,
      data,
      imageType,
    );
  }

  private captureScreenshot(
    command: AgentBrowserCommand,
    tab: RegisteredTab,
    guest: Electron.WebContents,
  ): Promise<Record<string, unknown>> {
    return browserAgentSnapshots.captureScreenshot.call(
      this.browserAgentSnapshotsContext,
      command,
      tab,
      guest,
    );
  }

  private assertCurrentRef(
    request: Record<string, unknown>,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    key = 'ref',
  ): {
    ref: string;
    index: number;
    snapshotId: string;
    expression: string;
    aria: boolean;
    frameSelector: string;
    worldFrameSelector: string;
  } {
    return browserAgentSnapshots.assertCurrentRef.call(
      this.browserAgentSnapshotsContext,
      request,
      tab,
      guest,
      key,
    );
  }

  private resolveActElement(
    request: Record<string, unknown>,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    refKey = 'ref',
    selectorKey = 'selector',
  ): { expression: string; label: string; frameSelector: string } {
    return browserAgentSnapshots.resolveActElement.call(
      this.browserAgentSnapshotsContext,
      request,
      tab,
      guest,
      refKey,
      selectorKey,
    );
  }

  private waitWhileActive(milliseconds: number, assertActive: () => void): Promise<void> {
    return browserAgentActions.waitWhileActive.call(
      this.browserAgentActionsContext,
      milliseconds,
      assertActive,
    );
  }

  private waitForPossibleNavigation(
    guest: Electron.WebContents,
    beforeGeneration: number,
    beforeUrl = guest.getURL(),
    assertActive: () => void = () => undefined,
  ): Promise<'navigation' | 'closed' | 'dialog' | null> {
    return browserAgentActions.waitForPossibleNavigation.call(
      this.browserAgentActionsContext,
      guest,
      beforeGeneration,
      beforeUrl,
      assertActive,
    );
  }

  private executeAct(
    request: Record<string, unknown>,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    sessionId: string,
    profile: BrowserAgentProfile,
    preserveSnapshot = false,
    assertActive: () => void = () => undefined,
  ): Promise<Record<string, unknown>> {
    return browserAgentActions.executeAct.call(
      this.browserAgentActionsContext,
      request,
      tab,
      guest,
      sessionId,
      profile,
      preserveSnapshot,
      assertActive,
    );
  }

  private setFileInputFiles(
    command: AgentBrowserCommand,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    files: string[],
    sessionId: string,
    profile: BrowserAgentProfile,
    assertActive: () => void,
  ): Promise<{ armed: boolean; completed: boolean }> {
    return browserAgentActions.setFileInputFiles.call(
      this.browserAgentActionsContext,
      command,
      tab,
      guest,
      files,
      sessionId,
      profile,
      assertActive,
    );
  }

  private async executeOnGuest(
    command: AgentBrowserCommand,
    tab: RegisteredTab,
    guest: Electron.WebContents,
    assertActive: () => void,
    sessionId: string,
    profile: BrowserAgentProfile,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (command.action === 'navigate' && !tab.headless) {
      const initialUrl = guest.getURL();
      if (!initialUrl || initialUrl === 'about:blank') {
        await waitForBrowserGuestReady(guest, signal);
        signal?.throwIfAborted();
        assertActive();
        this.requireCurrentRegisteredGuest(tab, guest);
      }
    }
    return browserAgentActions.executeOnGuest.call(
      this.browserAgentActionsContext,
      command,
      tab,
      guest,
      assertActive,
      sessionId,
      profile,
      signal,
    );
  }

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly browserAgentSnapshotsContext: BrowserAgentSnapshotsContext =
    createPropertyContext<BrowserAgentSnapshotsContext>({
      enableDebuggerDomains: { get: () => this.enableDebuggerDomains.bind(this) },
      resolveBrowserFrameContext: { get: () => this.resolveBrowserFrameContext.bind(this) },
      ariaRefState: { get: () => this.ariaRefState },
      executeInDebuggerWorld: { get: () => this.executeInDebuggerWorld.bind(this) },
      executeInBrowserWorld: { get: () => this.executeInBrowserWorld.bind(this) },
      snapshots: { get: () => this.snapshots },
      dialogs: { get: () => this.dialogs },
      snapshotLabelAnnotations: { get: () => this.snapshotLabelAnnotations },
      captureAriaSnapshot: { get: () => this.captureAriaSnapshot.bind(this) },
      executeInTargetWorld: { get: () => this.executeInTargetWorld.bind(this) },
      resolveTargetFrameOffset: { get: () => this.resolveTargetFrameOffset.bind(this) },
      snapshotDeltaState: { get: () => this.snapshotDeltaState },
      navigationGenerations: { get: () => this.navigationGenerations },
      captureScreenshot: { get: () => this.captureScreenshot.bind(this) },
      captureSnapshot: { get: () => this.captureSnapshot.bind(this) },
      assertCurrentRef: { get: () => this.assertCurrentRef.bind(this) },
      normalizeScreenshotData: { get: () => this.normalizeScreenshotData.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly browserAgentActionsContext: BrowserAgentActionsContext =
    createPropertyContext<BrowserAgentActionsContext>({
      resolveTab: { get: () => this.resolveTab.bind(this) },
      navigationGenerations: { get: () => this.navigationGenerations },
      executeAct: { get: () => this.executeAct.bind(this) },
      blockedDialogResult: { get: () => this.blockedDialogResult.bind(this) },
      waitForPossibleNavigation: { get: () => this.waitForPossibleNavigation.bind(this) },
      snapshots: { get: () => this.snapshots },
      resolveActElement: { get: () => this.resolveActElement.bind(this) },
      executeInTargetWorld: { get: () => this.executeInTargetWorld.bind(this) },
      resolveTargetFrameOffset: { get: () => this.resolveTargetFrameOffset.bind(this) },
      waitWhileActive: { get: () => this.waitWhileActive.bind(this) },
      enableDebuggerDomains: { get: () => this.enableDebuggerDomains.bind(this) },
      assertCurrentRef: { get: () => this.assertCurrentRef.bind(this) },
      executeInBrowserWorld: { get: () => this.executeInBrowserWorld.bind(this) },
      evaluateWithDebugger: { get: () => this.evaluateWithDebugger.bind(this) },
      pendingNetworkRequests: { get: () => this.pendingNetworkRequests },
      lastNetworkActivity: { get: () => this.lastNetworkActivity },
      sendToRenderer: { get: () => this.sendToRenderer },
      closeTab: { get: () => (tab: RegisteredTab) => this.backgroundHost.close(tab.webContentsId) },
      discardTabRuntime: { get: () => this.discardTabRuntime.bind(this) },
      removeRegisteredTab: { get: () => this.removeRegisteredTab.bind(this) },
      armUpload: { get: () => this.armUpload.bind(this) },
      clearArmedUpload: { get: () => this.clearArmedUpload.bind(this) },
      blockedFileChooserResult: { get: () => this.blockedFileChooserResult.bind(this) },
      isFileChooserCaptureActive: { get: () => this.fileChoosers.isActive.bind(this.fileChoosers) },
      consumePendingUpload: { get: () => this.fileChoosers.consume.bind(this.fileChoosers) },
      resolveUploadPaths: { get: () => this.resolveUploadPaths.bind(this) },
      captureSnapshot: { get: () => this.captureSnapshot.bind(this) },
      captureScreenshot: { get: () => this.captureScreenshot.bind(this) },
      consoleLogs: { get: () => this.consoleLogs },
      requestLogs: { get: () => this.requestLogs },
      errorLogs: { get: () => this.errorLogs },
      resolveManagedOutputPath: { get: () => this.resolveManagedOutputPath.bind(this) },
      assertManagedOutputPath: { get: () => this.assertManagedOutputPath.bind(this) },
      setFileInputFiles: { get: () => this.setFileInputFiles.bind(this) },
      dialogs: { get: () => this.dialogs },
      clearArmedDialog: { get: () => this.clearArmedDialog.bind(this) },
      armedDialogs: { get: () => this.armedDialogs },
      readActRequest: { get: () => this.readActRequest.bind(this) },
    });
}
