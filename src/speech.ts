export type SpeechKind = 'input' | 'output';
export type SpeechEndpoint = { baseURL: string; model: string; voice?: string };
export type SpeechSettings = Partial<Record<SpeechKind, SpeechEndpoint & { hasKey: boolean }>>;
export type SpeechUpdate = Partial<Record<SpeechKind, (SpeechEndpoint & { apiKey?: string }) | null>>;
export const speechTextLimit = 4096;

export interface SpeechBridge {
  settings(update?: SpeechUpdate): Promise<SpeechSettings>;
  microphone(): Promise<void>;
  transcribe(wav: ArrayBuffer): Promise<string | undefined>;
  synthesize(text: string): Promise<Uint8Array | undefined>;
  stop(kind: SpeechKind): Promise<void>;
}
