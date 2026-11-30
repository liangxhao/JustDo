import { describe, expect, it } from 'vitest';

import { collectNativeLanguageProviders, resolveNativeLanguageModelReference } from './nativeLanguageProviders';
import { managedProviderSecretRef } from './providerSecretFile';

describe('native language provider source', () => {
  const chat = {
    api: 'openai-completions',
    apiKey: 'test-key',
    baseUrl: 'http://127.0.0.1:8000/v1',
    request: { allowPrivateNetwork: true },
    models: [{ id: 'team/chat', name: 'Team Model', input: ['image', 'text'] }],
  };

  it('preserves each valid source row and resolves the complete model ID', () => {
    const providers = collectNativeLanguageProviders({ models: { providers: { 'External-Chat': chat } } });

    expect(providers.get('external-chat')).toMatchObject({
      providerId: 'external-chat', configKey: 'External-Chat', models: [{ id: 'team/chat' }],
    });
    expect(providers.get('external-chat')?.config).toBe(chat);
    expect(resolveNativeLanguageModelReference({ primary: 'External-Chat/team/chat' }, providers))
      .toBe('external-chat/team/chat');
    expect(resolveNativeLanguageModelReference('external-chat/TEAM/chat', providers)).toBeUndefined();
  });

  it('limits the native catalog to disjoint direct chat routes using literal credentials', () => {
    const providers = collectNativeLanguageProviders({ models: { providers: {
      external: chat,
      'Internal-Chat': chat,
      builtin_models: chat,
      'image-openai': chat,
      'video-openai': chat,
      ref: { ...chat, apiKey: managedProviderSecretRef('ref') },
      env: { ...chat, apiKey: '${LOCAL_API_KEY}' },
      responses: { ...chat, api: 'openai-responses' },
      override: { ...chat, models: [{ id: 'chat', api: 'openai-responses' }] },
      unsafe: { ...chat, baseUrl: 'file:///model-data' },
    } } }, new Set(['internal-chat']));

    expect([...providers.keys()]).toEqual(['external']);
  });

  it('accepts numeric provider IDs and requires the default API key authentication', () => {
    const auth = { mode: 'provider-default' };
    const requestHeaders = { headers: { AuTHorIzation: 'fixture-user-override' } };
    const bearer = { auth: { mode: 'authorization-bearer', token: 'fixture-token' } };
    const model = chat.models[0];
    const providers = collectNativeLanguageProviders({ models: { providers: {
      '123service': { ...chat, request: { ...chat.request, auth }, models: [{ ...model, request: { auth } }] },
      providerBearer: { ...chat, request: bearer },
      modelBearer: { ...chat, models: [{ ...model, request: bearer }] },
      providerRequestHeader: { ...chat, request: requestHeaders },
      modelRequestHeader: { ...chat, models: [{ ...model, request: requestHeaders }] },
      providerHeader: { ...chat, ...requestHeaders },
      modelHeader: { ...chat, models: [{ ...model, ...requestHeaders }] },
    } } });

    expect([...providers.keys()]).toEqual(['123service']);
  });
});
