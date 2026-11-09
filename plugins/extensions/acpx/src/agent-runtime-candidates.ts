import type { OpenClawPluginApi } from '../runtime-api.js';
import type { registerManagedAgentHarnesses } from './agent-runtime-registration.js';

export const AGENT_RUNTIMES_LIST_METHOD = 'acpx.agentRuntimes.list';
export const RUNTIME_NOT_VERIFIED_REASON = 'runtime-not-verified';

/** Adding a managed transport here makes it discoverable without changes in Team. */
export const MANAGED_AGENT_DEFINITIONS = [
  { target: 'claude', label: 'Claude Code', catalogModelIds: undefined, discussionDefaultModelId: 'sonnet' },
  { target: 'codex', label: 'Codex', catalogModelIds: ['gpt-5.4'], discussionDefaultModelId: 'gpt-5.4' },
  { target: 'opencode', label: 'OpenCode' },
  { target: 'deepseek-harness', label: 'DeepSeek Harness' },
  { target: 'hermes', label: 'Hermes' },
] as const;

type ManagedUseCase = 'conversation' | 'collaboration' | 'discussion' | 'organizer';
type ManagedPermission = 'ask' | 'auto' | 'full';

export interface ManagedAgentRuntimeDescriptor {
  runtimeId: string;
  target: string;
  registered: boolean;
  verifiedUseCases: readonly ManagedUseCase[];
  permissionModes: readonly ManagedPermission[];
  /** Exact native models qualified for discussion in the current backend and config. */
  verifiedDiscussionModelIds?: readonly string[];
  /** Supported policy paths that require an actual adapter/model check on selection. */
  potentialUseCases?: readonly ManagedUseCase[];
  potentialPermissionModes?: readonly ManagedPermission[];
  /** Model used for newly composed automatic members of a discussion. */
  discussionDefaultModelId?: string;
  reason?: string;
}

/** Candidates are configuration choices, never evidence that an executor is admitted. */
export function listManagedAgentRuntimeCandidates(): ManagedAgentRuntimeDescriptor[] {
  return MANAGED_AGENT_DEFINITIONS.map(({ target }) => ({
    runtimeId: `acp-${target}`,
    target,
    registered: false,
    verifiedUseCases: [],
    permissionModes: [],
    reason: RUNTIME_NOT_VERIFIED_REASON,
  }));
}

/** This read must not initialize ACP, probe a login, or activate a harness. */
export function registerAgentRuntimeCandidates(
  api: OpenClawPluginApi,
  registry?: ReturnType<typeof registerManagedAgentHarnesses>,
): void {
  api.registerGatewayMethod(
    AGENT_RUNTIMES_LIST_METHOD,
    ({ params, respond }) => {
      if (
        !params ||
        typeof params !== 'object' ||
        Array.isArray(params) ||
        Object.keys(params).length
      ) {
        respond(false, undefined, {
          code: 'INVALID_REQUEST',
          message: 'acpx.agentRuntimes.list takes an empty object.',
        });
        return;
      }
      respond(true, { runtimes: registry?.list() ?? listManagedAgentRuntimeCandidates() });
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    'acpx.agentRuntimes.describeRun',
    ({ params, respond }) => {
      const value = params as Record<string, unknown>;
      const keys = ['runtimeId', 'sessionKey', 'sessionId', 'runId'] as const;
      if (
        !value ||
        Array.isArray(value) ||
        Object.keys(value).length !== keys.length ||
        keys.some(
          key =>
            typeof value[key] !== 'string' ||
            !String(value[key]).trim() ||
            String(value[key]).length > 1024,
        )
      ) {
        respond(false, undefined, {
          code: 'INVALID_REQUEST',
          message: 'An exact managed runtime and run identity are required.',
        });
        return;
      }
      const request = value as {
        runtimeId: string;
        sessionKey: string;
        sessionId: string;
        runId: string;
      };
      respond(
        true,
        registry?.describeRun(request) ?? {
          ...request,
          lifecycleRevision: null,
          active: false,
          proven: false,
        },
      );
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    'acpx.agentRuntimes.resolve',
    async ({ params, respond }) => {
      const value = params as Record<string, unknown>;
      const model = value?.model as Record<string, unknown> | undefined;
      if (
        !value ||
        Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'model,runtimeId' ||
        typeof value.runtimeId !== 'string' ||
        !model ||
        Array.isArray(model) ||
        !(
          (model.kind === 'runtime-default' && Object.keys(model).length === 1) ||
          (model.kind === 'native' &&
            Object.keys(model).sort().join(',') === 'id,kind' &&
            typeof model.id === 'string' &&
            model.id.length > 0 &&
            model.id.length <= 512 &&
            model.id.trim() === model.id)
        )
      ) {
        respond(false, undefined, {
          code: 'INVALID_REQUEST',
          message: 'A managed runtime and explicit native model selection are required.',
        });
        return;
      }
      try {
        if (!registry) throw new Error('The managed runtime registry is unavailable.');
        respond(
          true,
          await registry.resolve(
            value as {
              runtimeId: string;
              model: { kind: 'native'; id: string } | { kind: 'runtime-default' };
            },
          ),
        );
      } catch {
        respond(false, undefined, {
          code: 'UNAVAILABLE',
          message:
            'The managed agent model could not be resolved. Verify its runtime, login and native model selection.',
        });
      }
    },
    { scope: 'operator.read' },
  );
}
