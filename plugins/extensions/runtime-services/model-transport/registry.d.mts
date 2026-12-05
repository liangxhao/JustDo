import type { ProviderPlugin } from 'openclaw/plugin-sdk/plugin-entry';

export interface TransportModel {
  readonly api: string;
  readonly provider: string;
  readonly id?: string;
  readonly baseUrl?: string;
}

interface TransportRequest {
  readonly model: TransportModel;
  readonly input: Request | string | URL;
  readonly method?: string;
  readonly body?: unknown;
}

type TransportProgress =
  | { phase: 'starting_model' }
  | { phase: 'retrying'; retryAttempt: number; maxRetries: number; delayMs: number };

export interface TransportDiagnostic {
  phase: 'waiting' | 'finished' | 'corrected';
  reason: string;
  evidence?: string;
  retryAttempt?: number;
  maxRetries?: number;
  delayMs?: number;
  resendCalls?: number;
  status?: number;
  outcome?: 'aborted' | 'exhausted' | 'failed' | 'forwarded' | 'retired';
}

interface NativeTransportContext {
  signal?: AbortSignal;
  eligible?: () => boolean;
  assertCurrent?: () => void;
  onActivity?: (progress?: boolean) => void;
  publishProgress?: (progress: TransportProgress) => void;
  recordDiagnostic?: (event: TransportDiagnostic) => void;
  refreshProgress?: () => void;
}

export type TransportHeaderEditor = (headers: Headers) => void;

export interface ModelRequestMetadataFacts {
  readonly provider: string;
  readonly api: string;
  readonly purpose: 'agent' | 'context_compaction' | 'exec_review';
  readonly sessionId: string;
  readonly parentSessionId?: string;
  readonly userInitiated: boolean;
}

type PrepareMetadata = (facts: ModelRequestMetadataFacts, existing: unknown) => Record<string, unknown> | undefined;
type Inspect = (response: Response) => Promise<Response>;
type Next = (inspect?: Inspect, editHeaders?: TransportHeaderEditor) => Promise<Response>;

interface ModelTransportCall {
  requiresManagedTransport(api: string): boolean;
  handleRequest(request: TransportRequest, context: NativeTransportContext, next: Next): Promise<Response>;
}

interface RequestFacts {
  readonly protocol: 'completions' | 'responses' | 'anthropic' | 'google';
  readonly n?: unknown;
  readonly tool_choice?: unknown;
  readonly tools: readonly Record<string, unknown>[];
}

interface ResponseObservation {
  signal?: AbortSignal;
  onActivity?: (progress?: boolean) => void;
  corrected: () => void;
}

interface ResponsePolicy {
  reason: string;
  requiresManagedTransport?: (api: string, canRetry: boolean) => boolean;
  prepare(request: RequestFacts, canRetry: boolean):
    ((response: Response, observation: ResponseObservation) => { response: Response; evidence?: string } |
      Promise<{ response: Response; evidence?: string }>) | undefined;
}

interface ProviderPolicy {
  provider: ProviderPlugin;
  prepareMetadata?: PrepareMetadata;
  readReplayPreparation?: (model: TransportModel) =>
    ((input: string | URL, signal?: AbortSignal) => Promise<TransportHeaderEditor>) | undefined;
}

interface TransportRegistry {
  open(config: unknown): ModelTransportCall;
  prepareMetadata: PrepareMetadata;
  providerRegistration(id: string): ProviderPlugin & { modelTransport: Pick<TransportRegistry, 'open' | 'prepareMetadata'> };
}

export const modelResponsePolicies: readonly ResponsePolicy[];
export function createModelTransportRegistry(options: {
  providerPolicies?: readonly ProviderPolicy[];
  responsePolicies: readonly ResponsePolicy[];
  policy?: { defaultMaxContinuations: number; maxContinuations: number; delayScheduleMs: readonly number[] };
}): TransportRegistry;
