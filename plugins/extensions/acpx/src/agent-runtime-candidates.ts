import type { OpenClawPluginApi } from '../runtime-api.js';
import type { registerManagedAgentHarnesses } from './agent-runtime-registration.js';

/** This read must not initialize ACP, probe a login, or activate a harness. */
export const AGENT_RUNTIMES_LIST_METHOD = 'acpx.agentRuntimes.list';
const AGENT_RUNTIMES_MODELS_METHOD = 'acpx.agentRuntimes.models';

const USE_CASES = ['conversation', 'collaboration', 'discussion', 'organizer'] as const;
export type ManagedUseCase = typeof USE_CASES[number];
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

export function registerAgentRuntimeCandidates(
  api: OpenClawPluginApi,
  registry: ReturnType<typeof registerManagedAgentHarnesses>,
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
      respond(true, { runtimes: registry.list() });
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    AGENT_RUNTIMES_MODELS_METHOD,
    async ({ params, respond }) => {
      const runtimeId = params?.runtimeId;
      if (typeof runtimeId !== 'string') {
        respond(false, undefined, {
          code: 'INVALID_REQUEST',
          message: 'A managed runtime ID is required.',
        });
        return;
      }
      try {
        respond(true, { models: await registry.listModels(runtimeId) });
      } catch {
        respond(false, undefined, {
          code: 'UNAVAILABLE',
          message: 'The managed agent model catalog is unavailable.',
        });
      }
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
      respond(true, registry.describeRun(request));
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
        Object.keys(value).some(key => key !== 'model' && key !== 'runtimeId' && key !== 'reuseVerifiedModelFor') ||
        typeof value.runtimeId !== 'string' ||
        !model ||
        Array.isArray(model) ||
        (value.reuseVerifiedModelFor !== undefined &&
          (model.kind !== 'native' || !USE_CASES.includes(value.reuseVerifiedModelFor as ManagedUseCase))) ||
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
        respond(
          true,
          await registry.resolve(
            value as {
              runtimeId: string;
              model: { kind: 'native'; id: string } | { kind: 'runtime-default' };
              reuseVerifiedModelFor?: ManagedUseCase;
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
