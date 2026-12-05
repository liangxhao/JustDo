import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { BUILTIN_MODEL_PROVIDER_ID, BUILTIN_SECRET_ID } from '../contracts/model-auth';
import { buildBuiltinModelAuthProvider, readBuiltinModelReplayPreparation, replaceBuiltinAuthHeaders } from '../model-auth';
import { createModelTransportRegistry, modelResponsePolicies } from './registry.mjs';
import { projectBuiltinModelRequestMetadata } from './request-metadata';

export function registerModelTransport(api: Pick<OpenClawPluginApi, 'registerProvider'>): void {
  const registry = createModelTransportRegistry({
    providerPolicies: [{
      provider: buildBuiltinModelAuthProvider(),
      prepareMetadata: projectBuiltinModelRequestMetadata,
      readReplayPreparation(model) {
        const readCredential = readBuiltinModelReplayPreparation(model);
        if (!readCredential) return;
        return async (input, signal) => {
          const { token, jwt } = await readCredential(input, signal);
          const replacements = replaceBuiltinAuthHeaders(undefined, token, jwt);
          return headers => {
            headers.delete(BUILTIN_SECRET_ID);
            for (const [name, value] of Object.entries(replacements)) headers.set(name, value);
          };
        };
      },
    }],
    responsePolicies: modelResponsePolicies,
  });
  api.registerProvider(registry.providerRegistration(BUILTIN_MODEL_PROVIDER_ID));
}
