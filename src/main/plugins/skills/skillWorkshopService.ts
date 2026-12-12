import { createHash } from 'node:crypto';

import { MAIN_USER_AGENT_ID } from '../../../shared/agents/agents';
import {
  SkillWorkshopAction,
  SkillWorkshopActor,
  type SkillWorkshopApplyDraftInput,
  type SkillWorkshopArchiveInput,
  type SkillWorkshopChange,
  type SkillWorkshopChangesInput,
  type SkillWorkshopDraft,
  type SkillWorkshopDraftInput,
  type SkillWorkshopDraftPreview,
  type SkillWorkshopDraftPreviewContext,
  type SkillWorkshopDraftPreviewInput,
  type SkillWorkshopFile,
  type SkillWorkshopInventory,
  SkillWorkshopMode,
  type SkillWorkshopReadInput,
  type SkillWorkshopRestoreInput,
} from '../../../shared/plugins/skillWorkshop';
import type { GatewayRequestOptions } from '../../engine/types';
import { sanitizeInstallationFailureReason } from '../installation/installationFailureReason';

type Request = <T>(method: string, params?: unknown, options?: GatewayRequestOptions) => Promise<T>;
type CaptureGateway = () => (() => boolean) | undefined;
type WorkshopFileRequest = Omit<SkillWorkshopReadInput, 'filePath'> & { filePath: string; draftId?: string };
type DraftFileRequest = SkillWorkshopDraftInput & { filePath: string };
type ComparedDraftFile = SkillWorkshopFile & { before: string | null };
type DraftContext = {
  root: string;
  draft: SkillWorkshopDraft;
  liveFiles: ReadonlySet<string> | undefined;
};
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = (value: unknown): value is number => timestamp(value) && Number.isInteger(value);
const files = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const draftId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9-]{5,120}$/.test(value);
const skillFile = 'SKILL.md';
const isFingerprint = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validFilePath = (value: unknown): value is string =>
  text(value) &&
  value.length <= 1024 &&
  !/[\\:\0]/.test(value) &&
  !value.split('/').some(part => !part || part === '..' || part === '.');
const action = (value: unknown) =>
  Object.values(SkillWorkshopAction).includes(value as SkillWorkshopAction);
const assertResponse: (condition: unknown) => asserts condition = condition => {
  if (!condition) throw new Error('skillWorkshopInvalidResponse');
};

export class SkillWorkshopMutationError extends Error {
  readonly detail?: string;

  constructor(cause: unknown, stage?: 'draft-preflight') {
    const { gatewayCode, code, requestSent } = object(cause) ? cause : {};
    let message = 'skillWorkshopChangeFailed';
    if (stage === 'draft-preflight') message = 'skillWorkshopDraftReviewNotSent';
    else if (gatewayCode === 'FORBIDDEN') message = 'skillWorkshopChangeRejected';
    else if (typeof gatewayCode !== 'string') {
      if (requestSent === false) message = 'skillWorkshopChangeNotSent';
      else if (code === 'CLIENT_TIMEOUT') message = 'skillWorkshopChangeTimedOut';
      else if (code === 'CLIENT_CLOSED') message = 'skillWorkshopChangeDisconnected';
    }
    super(message, { cause });
    if (typeof gatewayCode === 'string' && cause instanceof Error)
      this.detail = sanitizeInstallationFailureReason(cause.message);
  }
}

class SkillWorkshopDraftStaleError extends Error {
  constructor() {
    super('skillWorkshopDraftStale');
  }
}

function isDraft(value: unknown): value is SkillWorkshopDraft {
  return object(value) && draftId(value.id) && text(value.skillName) &&
    typeof value.summary === 'string' && timestamp(value.createdAtMs);
}

function isDraftPreviewContext(value: unknown): value is SkillWorkshopDraftPreviewContext {
  return object(value) && typeof value.live === 'boolean' && typeof value.summary === 'string' &&
    files(value.files) && files(value.liveFiles) && isFingerprint(value.revision);
}

function hasSamePaths(actual: readonly string[], expected: ReadonlySet<string>): boolean {
  return actual.length === expected.size && actual.every(path => expected.has(path));
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function draftRevision(agentId: string, context: DraftContext, paths: readonly string[]): string {
  const { draft, root, liveFiles } = context;
  const affected = paths.slice().sort().map(filePath => [filePath, liveFiles?.has(filePath) ?? false]);
  return hash(JSON.stringify([agentId, root, draft.id, draft.skillName, draft.createdAtMs, !!liveFiles, affected]));
}

function fileFingerprint(revision: string, file: ComparedDraftFile): string {
  // Hash the bodies directly instead of copying them into a combined serialized payload.
  return hash(JSON.stringify([
    revision, file.filePath, hash(file.content), file.before === null ? null : hash(file.before),
  ]));
}

function isChange(value: unknown): value is SkillWorkshopChange {
  return (
    object(value) &&
    text(value.id) &&
    text(value.agentId) &&
    text(value.skillName) &&
    action(value.action) &&
    Object.values(SkillWorkshopActor).includes(value.actor as SkillWorkshopActor) &&
    typeof value.summary === 'string' &&
    timestamp(value.createdAtMs) &&
    ['versionId', 'sessionKey', 'runId'].every(key => value[key] === undefined || text(value[key]))
  );
}

/** Native Workshop owns files, saved versions and the change feed. No local ledger or retries. */
export class SkillWorkshopService {
  private readonly mutations = new Set<string>();
  constructor(
    private readonly request: Request,
    private readonly captureGateway?: CaptureGateway,
  ) {}

  private checkAgent(agentId: unknown): void {
    if (agentId !== MAIN_USER_AGENT_ID) throw new Error('skillWorkshopMainOnly');
  }
  private checkName(name: unknown): asserts name is string {
    // Native existing-name rules include legacy names longer than 63 characters.
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,254}$/.test(name))
      throw new Error('skillWorkshopInvalidInput');
  }
  private checkVersion(versionId: unknown): asserts versionId is string {
    if (!text(versionId) || versionId.length > 256 || /[\\/\0]/.test(versionId))
      throw new Error('skillWorkshopInvalidInput');
  }

  async list(agentId: string): Promise<SkillWorkshopInventory> {
    this.checkAgent(agentId);
    return this.readInventory(agentId, this.request);
  }

  private async readInventory(agentId: string, request: Request): Promise<SkillWorkshopInventory> {
    const result = await request<unknown>('skills.workshop.list', { agentId });
    assertResponse(
      object(result) &&
        result.agentId === agentId &&
        Object.values(SkillWorkshopMode).includes(result.mode as SkillWorkshopMode) &&
        text(result.root) &&
        (result.drafts === undefined ||
          (Array.isArray(result.drafts) && result.drafts.every(isDraft) &&
            new Set(result.drafts.map(draft => draft.id)).size === result.drafts.length)) &&
        Array.isArray(result.skills) &&
        result.skills.every(
          skill =>
            object(skill) &&
            text(skill.name) &&
            typeof skill.description === 'string' &&
            timestamp(skill.updatedAtMs) &&
            count(skill.sizeBytes) &&
            files(skill.files) &&
            (skill.useCount === undefined || count(skill.useCount)) &&
            (skill.lastUsedAtMs === undefined || timestamp(skill.lastUsedAtMs)),
        ) &&
        Array.isArray(result.archived) &&
        result.archived.every(
          skill =>
            object(skill) &&
            text(skill.name) &&
            typeof skill.live === 'boolean' &&
            Array.isArray(skill.versions) &&
            skill.versions.every(
              version =>
                object(version) &&
                text(version.id) &&
                action(version.action) &&
                timestamp(version.createdAtMs),
            ),
        ),
    );
    return result as unknown as SkillWorkshopInventory;
  }

  async changes(input: SkillWorkshopChangesInput): Promise<SkillWorkshopChange[]> {
    this.checkAgent(input?.agentId);
    if (
      (input.limit !== undefined &&
        (!count(input.limit) || input.limit < 1 || input.limit > 500)) ||
      (input.beforeMs !== undefined && !timestamp(input.beforeMs))
    )
      throw new Error('skillWorkshopInvalidInput');
    const result = await this.request<unknown>('skills.workshop.changes', {
      agentId: input.agentId,
      limit: input.limit ?? 200,
      ...(input.beforeMs !== undefined ? { beforeMs: input.beforeMs } : {}),
    });
    assertResponse(
      object(result) &&
        Array.isArray(result.changes) &&
        result.changes.every(change => isChange(change) && change.agentId === input.agentId),
    );
    return result.changes as SkillWorkshopChange[];
  }

  async read(input: SkillWorkshopReadInput): Promise<SkillWorkshopFile> {
    this.checkAgent(input?.agentId);
    this.checkName(input?.name);
    if (input.versionId !== undefined) this.checkVersion(input.versionId);
    const filePath = input.filePath ?? skillFile;
    if (!validFilePath(filePath)) throw new Error('skillWorkshopInvalidInput');
    return this.readFile({
      agentId: input.agentId,
      name: input.name,
      filePath,
      ...(input.versionId !== undefined ? { versionId: input.versionId } : {}),
    }, this.request);
  }

  private async readFile(
    input: WorkshopFileRequest,
    request: Request,
  ): Promise<SkillWorkshopFile> {
    const result = await request<unknown>('skills.workshop.read', input);
    assertResponse(
      object(result) &&
        text(result.name) &&
        result.filePath === input.filePath &&
        typeof result.content === 'string' &&
        files(result.files) &&
        result.files.includes(input.filePath),
    );
    if (input.draftId && result.name !== input.name) throw new SkillWorkshopDraftStaleError();
    assertResponse(result.name === input.name);
    return result as unknown as SkillWorkshopFile;
  }

  private draftInput(input: SkillWorkshopDraftInput): SkillWorkshopDraftInput {
    this.checkAgent(input?.agentId);
    if (!text(input.name) || !draftId(input.draftId)) throw new Error('skillWorkshopInvalidInput');
    return { agentId: input.agentId, name: input.name, draftId: input.draftId };
  }

  private draftRequest(): Request {
    const capture = this.captureGateway;
    if (!capture) return this.request;
    let isCurrent: (() => boolean) | undefined;
    const assertBeforeSend = () => {
      // The first call can establish the shared Gateway connection. Capture it at dispatch.
      isCurrent ??= capture();
      if (isCurrent && !isCurrent()) throw new SkillWorkshopDraftStaleError();
    };
    return async <T>(method: string, params?: unknown): Promise<T> => {
      const result = await this.request<T>(method, params, { assertBeforeSend });
      if ((method === 'skills.workshop.list' || method === 'skills.workshop.read') && !isCurrent?.())
        throw new SkillWorkshopDraftStaleError();
      return result;
    };
  }

  private async readDraftContext(input: SkillWorkshopDraftInput, request: Request): Promise<DraftContext> {
    const result = await request<unknown>('skills.workshop.list', { agentId: input.agentId });
    assertResponse(object(result) && result.agentId === input.agentId && text(result.root) &&
      Array.isArray(result.skills));
    const drafts = result.drafts;
    if (drafts === undefined) throw new SkillWorkshopDraftStaleError();
    assertResponse(Array.isArray(drafts));
    const draft = drafts.find(item => object(item) && item.id === input.draftId);
    if (!draft) throw new SkillWorkshopDraftStaleError();
    assertResponse(isDraft(draft));
    if (draft.skillName !== input.name) throw new SkillWorkshopDraftStaleError();
    const live = result.skills.find(skill => object(skill) && skill.name === input.name);
    let liveFiles: ReadonlySet<string> | undefined;
    if (live) {
      const paths: unknown = live.files;
      assertResponse(files(paths));
      liveFiles = new Set(paths);
    }
    return { root: result.root, draft, liveFiles };
  }

  async previewDraft(input: SkillWorkshopDraftPreviewInput): Promise<SkillWorkshopDraftPreview> {
    const prepared = this.draftInput(input);
    const filePath = input.filePath ?? skillFile;
    if (!text(filePath)) throw new Error('skillWorkshopInvalidInput');
    const target = { ...prepared, filePath };
    const request = this.draftRequest();
    let context = input.context;
    let file: ComparedDraftFile;
    if (context === undefined) {
      const source = await this.readDraftContext(prepared, request);
      file = await this.compareDraftFile(target, source.liveFiles?.has(filePath) ?? false, request);
      context = {
        live: !!source.liveFiles,
        summary: source.draft.summary,
        files: file.files,
        liveFiles: file.files.filter(path => source.liveFiles?.has(path)),
        revision: draftRevision(prepared.agentId, source, file.files),
      };
    } else {
      if (!isDraftPreviewContext(context)) throw new Error('skillWorkshopInvalidInput');
      const expected = new Set(context.files);
      if (!expected.has(filePath)) throw new SkillWorkshopDraftStaleError();
      // Preview hints avoid scanning the whole Workshop on every file switch.
      // Apply never uses these hints. It rebuilds the revision using a fresh native inventory.
      file = await this.compareDraftFile(target, context.liveFiles.includes(filePath), request);
      if (!hasSamePaths(file.files, expected)) throw new SkillWorkshopDraftStaleError();
    }
    return {
      context,
      filePath,
      content: file.content,
      before: file.before,
      fingerprint: fileFingerprint(context.revision, file),
    };
  }

  private async compareDraftFile(
    input: DraftFileRequest,
    hasLiveFile: boolean,
    request: Request,
  ): Promise<ComparedDraftFile> {
    const { agentId, name, filePath } = input;
    const [proposed, before] = await Promise.all([
      this.readFile(input, request),
      hasLiveFile ? this.readFile({ agentId, name, filePath }, request) : null,
    ]);
    return { ...proposed, before: before?.content ?? null };
  }

  private async verifyReviewedFiles(
    input: SkillWorkshopDraftInput,
    observations: ReadonlyMap<string, string>,
    request: Request,
  ): Promise<void> {
    const context = await this.readDraftContext(input, request);
    const main = await this.compareDraftFile(
      { ...input, filePath: skillFile }, context.liveFiles?.has(skillFile) ?? false, request,
    );
    const revision = draftRevision(input.agentId, context, main.files);
    if (fileFingerprint(revision, main) !== observations.get(skillFile))
      throw new SkillWorkshopDraftStaleError();
    const paths = new Set(main.files);
    for (const [filePath, fingerprint] of observations) {
      if (filePath === skillFile) continue;
      if (!paths.has(filePath)) throw new SkillWorkshopDraftStaleError();
      const file = await this.compareDraftFile(
        { ...input, filePath }, context.liveFiles?.has(filePath) ?? false, request,
      );
      if (!hasSamePaths(file.files, paths) || fileFingerprint(revision, file) !== fingerprint)
        throw new SkillWorkshopDraftStaleError();
    }
  }

  async applyDraft(input: SkillWorkshopApplyDraftInput): Promise<SkillWorkshopChange[]> {
    const prepared = this.draftInput(input);
    if (!Array.isArray(input.files)) throw new Error('skillWorkshopInvalidInput');
    const observations = new Map<string, string>();
    for (const file of input.files) {
      if (!text(file?.filePath) || !isFingerprint(file.fingerprint) || observations.has(file.filePath))
        throw new Error('skillWorkshopInvalidInput');
      observations.set(file.filePath, file.fingerprint);
    }
    if (!observations.has(skillFile)) throw new Error('skillWorkshopInvalidInput');
    return this.reviewDraft('applyDraft', prepared, request => this.verifyReviewedFiles(prepared, observations, request));
  }

  async discardDraft(input: SkillWorkshopDraftInput): Promise<SkillWorkshopChange[]> {
    const prepared = this.draftInput(input);
    // Native discard takes a draft ID. Read that exact draft to confirm its name before sending.
    return this.reviewDraft('discardDraft', prepared, request =>
      this.readFile({ ...prepared, filePath: skillFile }, request));
  }

  private reviewDraft(
    kind: 'applyDraft' | 'discardDraft',
    input: SkillWorkshopDraftInput,
    preflight: (request: Request) => Promise<unknown>,
  ): Promise<SkillWorkshopChange[]> {
    const keys = [input.agentId + ':draft:' + input.draftId];
    if (kind === 'applyDraft') keys.push(input.agentId + ':skill:' + input.name);
    return this.withMutation(keys, async () => {
      const request = this.draftRequest();
      try {
        await preflight(request);
      } catch (error) {
        if (error instanceof SkillWorkshopDraftStaleError) throw error;
        throw new SkillWorkshopMutationError(error, 'draft-preflight');
      }
      const result = await this.sendMutation(request, kind, input);
      assertResponse(
        object(result) && Array.isArray(result.changes) &&
        result.changes.length <= (kind === 'applyDraft' ? 1 : 0) &&
        result.changes.every(change =>
          isChange(change) && change.agentId === input.agentId && change.skillName === input.name &&
          change.actor === SkillWorkshopActor.User &&
          (change.action === SkillWorkshopAction.Create || change.action === SkillWorkshopAction.WriteFile)),
      );
      return result.changes as SkillWorkshopChange[];
    });
  }

  async archive(input: SkillWorkshopArchiveInput): Promise<SkillWorkshopChange> {
    this.checkAgent(input?.agentId);
    this.checkName(input?.name);
    if (input.reason !== undefined && (!text(input.reason) || input.reason.length > 1000))
      throw new Error('skillWorkshopInvalidInput');
    return this.mutate('archive', {
      agentId: input.agentId,
      name: input.name,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
  }

  async restore(input: SkillWorkshopRestoreInput): Promise<SkillWorkshopChange> {
    this.checkAgent(input?.agentId);
    this.checkName(input?.name);
    this.checkVersion(input?.versionId);
    return this.mutate('restore', {
      agentId: input.agentId,
      name: input.name,
      versionId: input.versionId,
    });
  }

  private mutate(
    kind: 'archive' | 'restore',
    input: SkillWorkshopArchiveInput | SkillWorkshopRestoreInput,
  ): Promise<SkillWorkshopChange> {
    return this.withMutation([input.agentId + ':skill:' + input.name], async () => {
      const result = await this.sendMutation(this.request, kind, input);
      assertResponse(
        object(result) &&
          isChange(result.change) &&
          result.change.agentId === input.agentId &&
          result.change.skillName === input.name &&
          result.change.action === kind &&
          result.change.actor === 'user',
      );
      return result.change;
    });
  }

  private async sendMutation(
    request: Request,
    kind: 'archive' | 'restore' | 'applyDraft' | 'discardDraft',
    input: SkillWorkshopArchiveInput | SkillWorkshopRestoreInput | SkillWorkshopDraftInput,
  ): Promise<unknown> {
    try {
      return await request<unknown>('skills.workshop.' + kind, input);
    } catch (error) {
      if (error instanceof SkillWorkshopDraftStaleError) throw error;
      // A failed write can already have published files. Preserve the native cause and never replay.
      throw new SkillWorkshopMutationError(error);
    }
  }

  private async withMutation<T>(
    keys: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> {
    if (keys.some(key => this.mutations.has(key))) throw new Error('skillWorkshopBusy');
    for (const key of keys) this.mutations.add(key);
    try {
      return await operation();
    } finally {
      for (const key of keys) this.mutations.delete(key);
    }
  }
}
