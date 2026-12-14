export type SpeechKind = 'input' | 'output';
export type SpeechEndpoint = { baseURL: string; model: string; voice?: string };
export type SpeechSettings = Partial<Record<SpeechKind, SpeechEndpoint & { hasKey: boolean }>>;
export interface SpeechVoice {
  id: string;
  name: string;
}

export interface SpeechModel {
  id: string;
  model: string;
  name: string;
  voices: SpeechVoice[];
}

export interface SpeechProvider {
  id: string;
  name: string;
  baseURL: string;
  hasKey: boolean;
  models: SpeechModel[];
}

export type SpeechProviderInput = Omit<SpeechProvider, 'hasKey'> & { apiKey?: string };

export interface SpeechChoice {
  enabled: boolean;
  providerId?: string;
  modelId?: string;
  voice?: string;
}

export interface SpeechRouting {
  input: SpeechChoice;
  output: SpeechChoice;
  inputDeviceId: string;
  inputLanguage: string;
  maxRecordingSeconds: number;
}

export const speechRecordingLimits = { min: 10, max: 120, initial: 120 } as const;
export const speechInputLanguages = ['', 'zh', 'en', 'ja', 'ko', 'yue', 'fr', 'de', 'es', 'ru'] as const;

export interface SpeechCatalog {
  providers: Record<SpeechKind, SpeechProvider[]>;
  routing: SpeechRouting;
  settings: SpeechSettings;
}

export type SpeechCatalogAction =
  | { type: 'save-provider'; kind: SpeechKind; provider: SpeechProviderInput }
  | { type: 'remove-provider'; kind: SpeechKind; id: string }
  | { type: 'route'; routing: SpeechRouting };

export const speechTextLimit = 4096;

export interface SpeechBridge {
  catalog(action?: SpeechCatalogAction): Promise<SpeechCatalog>;
  microphone(scope?: 'diagnostic'): Promise<void>;
  transcribe(wav: ArrayBuffer): Promise<string | undefined>;
  synthesize(text: string): Promise<Uint8Array | undefined>;
  stop(kind: SpeechKind): Promise<void>;
}
