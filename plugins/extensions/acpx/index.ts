/**
 * ACPX runtime plugin entry. It registers the embedded ACP backend service and
 * wires reply-dispatch hooks into the plugin SDK runtime.
 */
import { tryDispatchAcpReplyHook } from 'openclaw/plugin-sdk/acp-runtime-backend';

import { createAcpxRuntimeService } from './register.runtime.js';
import type { OpenClawPluginApi } from './runtime-api.js';
import { getAcpRuntimeBackend } from './runtime-api.js';
import { registerAgentRuntimeCandidates } from './src/agent-runtime-candidates.js';
import { registerManagedAgentHarnesses } from './src/agent-runtime-registration.js';
import { registerPiSessionCatalog } from './src/pi-session-catalog-plugin.js';
import { registerRunToolProgress } from './src/register-run-tool-progress.js';
import type { CaptureAcpTurnProgress } from './src/runtime-proxy.js';

function resolveDoctorAgentIds(pluginConfig?: Record<string, unknown>): ReadonlySet<string> {
  const configuredAgents = Array.isArray(pluginConfig?.diagnosticAgents)
    ? pluginConfig.diagnosticAgents
    : [];
  return new Set(
    configuredAgents.filter(
      (agentId): agentId is string =>
        typeof agentId === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(agentId),
    ),
  );
}

const plugin = {
  id: 'acpx',
  name: 'ACPX Runtime',
  description: 'Embedded ACP runtime backend with plugin-owned session and transport management.',
  register(api: OpenClawPluginApi) {
    const doctorAgentIds = resolveDoctorAgentIds(api.pluginConfig);
    registerPiSessionCatalog(api);
    let captureProgress: CaptureAcpTurnProgress | undefined;
    const service = createAcpxRuntimeService({
      pluginConfig: api.pluginConfig,
      getAllowedAgents: () => api.runtime.config.current().acp?.allowedAgents,
      openKeyedStore: options => api.runtime.state.openKeyedStore(options),
      captureProgress: (owner, input, agent) => captureProgress?.(owner, input, agent),
    });
    api.registerService(service);
    const backendOwner = () => getAcpRuntimeBackend('acpx')?.runtime;
    const agentRuntimes = registerManagedAgentHarnesses(
      api,
      () => service.getRuntime({
        config: structuredClone(api.runtime.config.current()) as Parameters<
          typeof service.getRuntime
        >[0]['config'],
        stateDir: api.runtime.state.resolveStateDir(),
        logger: api.logger,
      }),
      backendOwner,
    );
    registerAgentRuntimeCandidates(api, agentRuntimes);
    captureProgress = registerRunToolProgress(
      api, backendOwner, agentRuntimes.readRunToolProgress, agentRuntimes.isProgressEnabled,
    );
    api.registerGatewayMethod(
      'acpx.agent.doctor',
      async ({ params, respond }) => {
        const agentId = typeof params.agentId === 'string' ? params.agentId.trim() : '';
        if (!doctorAgentIds.has(agentId)) {
          respond(false, undefined, {
            code: 'INVALID_REQUEST',
            message: 'The ACP agent is not available for diagnostics.',
          });
          return;
        }
        const runtime = getAcpRuntimeBackend('acpx')?.runtime;
        if (!runtime || !('doctorAgent' in runtime)) {
          respond(false, undefined, {
            code: 'UNAVAILABLE',
            message: 'ACPX runtime is not available.',
          });
          return;
        }
        try {
          const report = await (
            runtime as { doctorAgent: (id: string) => Promise<unknown> }
          ).doctorAgent(agentId);
          respond(true, report);
        } catch (error) {
          const security = await import('openclaw/plugin-sdk/security-runtime').catch(
            () => undefined,
          );
          const message =
            security && error instanceof Error
              ? security.redactSensitiveText(error.message).slice(0, 2_000)
              : 'ACP agent test failed.';
          respond(false, undefined, {
            code: 'UNAVAILABLE',
            message,
          });
        }
      },
      { scope: 'operator.read' },
    );
    api.on('reply_dispatch', tryDispatchAcpReplyHook, { eligibleDispatchKinds: ['acp'] });
  },
};

export default plugin;
