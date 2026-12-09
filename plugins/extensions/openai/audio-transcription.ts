import type {
  AudioTranscriptionConfigContext,
  AudioTranscriptionRequest,
  MediaUnderstandingProvider,
} from 'openclaw/plugin-sdk/media-understanding';
import { transcribeOpenAiCompatibleAudio } from 'openclaw/plugin-sdk/media-understanding';

import {
  normalizeSpeechServiceBaseUrl,
  SPEECH_PROTOCOL_IDS,
} from '../../sdk/speech-protocols/index.js';
import {
  requireServiceBaseUrl,
  requireSpeechIdentifier,
  resolveServiceApiKey,
} from './intranet-config.js';

function resolveAudioSettings(baseUrl: unknown, model: unknown, apiKey: unknown) {
  return {
    baseUrl: normalizeSpeechServiceBaseUrl(requireServiceBaseUrl(baseUrl, 'Audio transcription'), {
      protocolId: SPEECH_PROTOCOL_IDS.TRANSCRIPTION_HTTP,
    }),
    model: requireSpeechIdentifier(model, 'audio transcription model'),
    apiKey: resolveServiceApiKey(apiKey, 'models.providers.openai.apiKey') ?? '',
  };
}

function resolveContextAudioSettings(context: AudioTranscriptionConfigContext) {
  if (context.profile) {
    throw new Error(
      'Configure the audio service credential directly; account profiles are not supported.',
    );
  }
  const provider = context.cfg.models?.providers?.openai;
  return resolveAudioSettings(context.baseUrl ?? provider?.baseUrl, context.model, provider?.apiKey);
}

function sendAudio(
  params: Omit<AudioTranscriptionRequest, 'apiKey' | 'auth'>,
  { baseUrl, model, apiKey }: ReturnType<typeof resolveAudioSettings>,
) {
  const usesGptTranscribe = /(?:^|\/)gpt-transcribe(?:-[^/]*)?$/.test(model);
  return transcribeOpenAiCompatibleAudio({
    ...params,
    provider: 'openai',
    baseUrl,
    defaultBaseUrl: baseUrl,
    model,
    defaultModel: model,
    apiKey,
    languageField: usesGptTranscribe ? 'languages[]' : undefined,
    responseFormat: usesGptTranscribe ? 'json' : undefined,
    auth: { kind: 'api-key', apiKey },
  });
}

export async function transcribeOpenAiAudio(params: AudioTranscriptionRequest) {
  return sendAudio(params, resolveAudioSettings(params.baseUrl, params.model, params.apiKey));
}

export const isOpenAiAudioConfigured: NonNullable<
  MediaUnderstandingProvider['isAudioConfigured']
> = context => {
  try {
    resolveContextAudioSettings(context);
    return true;
  } catch {
    return false;
  }
};

export const transcribeOpenAiAudioWithContext: NonNullable<
  MediaUnderstandingProvider['transcribeAudioWithContext']
> = async context => {
  let settings: ReturnType<typeof resolveContextAudioSettings>;
  try {
    settings = resolveContextAudioSettings(context);
  } catch (error) {
    return { ok: false, error };
  }
  // Once uploading starts, failures throw; they must not send audio to another provider.
  return {
    ok: true,
    value: await sendAudio(context, settings),
  };
};
