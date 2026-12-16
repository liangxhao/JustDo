import { createHash } from 'node:crypto';
import fs from 'node:fs';

import type { BuiltinModelAuthConfig } from '../../config/builtinModelAuth';
import { type ServiceDiagnosticResult, ServiceDiagnosticStatus } from '../../shared/app/serviceDiagnostics';
import { type BuiltinModelAuthIssue, BuiltinModelRefreshErrorCode } from '../../shared/providers/builtinModels';
import { isMtokenExpired, parseMtokenExpiry } from '../core/app/auth/mtokenExpiry';
import { getMacAddress } from '../core/network/macAddress';
import { ResponseLimitError } from '../core/network/responseLimitError';
import {
  BuiltinModelAuthDiagnosticEvent,
  BuiltinModelAuthDiagnosticReason,
  type BuiltinModelAuthErrorCode,
  getBuiltinModelAuthErrorCode,
  writeBuiltinModelAuthDiagnostic,
} from './builtinModelAuthDiagnostics';
import {
  BUILTIN_TOKEN_CLOCK_SKEW_SECONDS,
  BUILTIN_TOKEN_MIN_REMAINING_SECONDS,
  type BuiltinModelCredential,
  BuiltinModelCredentialFailureCode,
  clearActiveBuiltinModelCredential,
  getActiveBuiltinModelCredential,
  getBuiltinModelCredentialRefreshAtSeconds,
  inspectBuiltinModelCredential,
  setActiveBuiltinModelCredential,
  setActiveBuiltinModelDevelopmentApiKey,
} from './builtinModelCredential';

const MAX_RESPONSE_BYTES = 32_768;
const EXCHANGE_TIMEOUT_MS = 15_000;
const EXCHANGE_STAGE_REASONS = {
  url: BuiltinModelAuthDiagnosticReason.UrlInvalid,
  device: BuiltinModelAuthDiagnosticReason.DeviceUnavailable,
  request: BuiltinModelAuthDiagnosticReason.NetworkFailure,
  response: BuiltinModelAuthDiagnosticReason.ResponseUnreadable,
  credential: BuiltinModelAuthDiagnosticReason.CredentialInvalid,
  identity: BuiltinModelAuthDiagnosticReason.IdentityUnavailable,
} as const;
type ExchangeStage = keyof typeof EXCHANGE_STAGE_REASONS;

type ExchangeFailure = {
  stage: ExchangeStage;
  reason: BuiltinModelAuthDiagnosticReason;
  httpStatus?: number;
  networkCode?: BuiltinModelAuthErrorCode;
  credentialCode?: BuiltinModelCredentialFailureCode;
  issuedAheadSeconds?: number;
};

type ExchangeRequestResult =
  | { credential: NonNullable<ReturnType<typeof inspectBuiltinModelCredential>['credential']>; httpStatus: number }
  | { failure: ExchangeFailure };

const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'EACCES', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

// Fetch wraps transport errors in cause; connection attempts may use AggregateError.
// Only exact allowlisted codes may leave this bounded traversal, never raw error fields.
const resolveNetworkErrorCode = (error: unknown): BuiltinModelAuthErrorCode | undefined => {
  const pending = [error];
  const visited = new Set<object>();
  for (let index = 0; index < pending.length && index < 16; index += 1) {
    const value = pending[index];
    if (!value || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    const candidate = value as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof candidate.code === 'string' && NETWORK_ERROR_CODES.has(candidate.code)) return candidate.code as BuiltinModelAuthErrorCode;
    pending.push(candidate.cause);
    if (Array.isArray(candidate.errors)) pending.push(...candidate.errors.slice(0, 4));
  }
  return undefined;
};

class TokenExchangeError extends Error {
  constructor(readonly diagnosticReason: BuiltinModelAuthDiagnosticReason) {
    super(diagnosticReason);
  }
}

export class BuiltinModelTokenExchangeError extends Error {
  constructor(
    readonly reason: BuiltinModelAuthDiagnosticReason,
    readonly httpStatus?: number,
  ) {
    super('Model authentication token exchange failed.');
    this.name = 'BuiltinModelTokenExchangeError';
  }
}

export function requiresBuiltinModelUserAction(error: unknown): error is BuiltinModelTokenExchangeError {
  return error instanceof BuiltinModelTokenExchangeError && (
    error.reason === BuiltinModelAuthDiagnosticReason.DeviceUnavailable ||
    (error.reason === BuiltinModelAuthDiagnosticReason.HttpRejected &&
      (error.httpStatus === 401 || error.httpStatus === 403))
  );
}

export function describeBuiltinModelAuthIssue(error: unknown): BuiltinModelAuthIssue | null {
  if (!requiresBuiltinModelUserAction(error)) return null;
  return error.reason === BuiltinModelAuthDiagnosticReason.DeviceUnavailable
    ? { errorCode: BuiltinModelRefreshErrorCode.DeviceUnavailable }
    : { errorCode: BuiltinModelRefreshErrorCode.ExchangeHttpError, httpStatus: error.httpStatus };
}

type Login = { mtoken: string; account: string; identity: string };
type Dependencies = {
  userInfoPath: string;
  getConfig: () => BuiltinModelAuthConfig;
  getDevelopmentApiKey?: (config: BuiltinModelAuthConfig) => string;
  fetch: (url: string, init: RequestInit, beforeDispatch?: () => void) => Promise<Response>;
  onInvalidated?: () => void;
};

const readLogin = (
  file: string,
  onUnavailable?: (reason: BuiltinModelAuthDiagnosticReason, error?: unknown) => void,
): Login | null => {
  try {
    if (fs.statSync(file).size > 256 * 1024) {
      onUnavailable?.(BuiltinModelAuthDiagnosticReason.LoginTooLarge);
      return null;
    }
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mtoken = typeof value?.mtoken === 'string' ? value.mtoken.trim() : '';
    const account = typeof value?.['X-User-Account'] === 'string'
      ? value['X-User-Account'].trim() : '';
    if (!mtoken || mtoken.length > 32_768 || !account || account.length > 512) {
      onUnavailable?.(BuiltinModelAuthDiagnosticReason.LoginInvalidFields);
      return null;
    }
    if (isMtokenExpired(parseMtokenExpiry(value.mtokenExpiresAt))) {
      onUnavailable?.(BuiltinModelAuthDiagnosticReason.LoginExpired);
      return null;
    }
    return { mtoken, account, identity: createHash('sha256').update(JSON.stringify([mtoken, account])).digest('hex') };
  } catch (error) {
    const errorCode = getBuiltinModelAuthErrorCode(error);
    onUnavailable?.(error instanceof SyntaxError ? BuiltinModelAuthDiagnosticReason.LoginInvalidJson
      : errorCode === 'ENOENT' ? BuiltinModelAuthDiagnosticReason.LoginMissing
        : BuiltinModelAuthDiagnosticReason.LoginReadFailed, error);
    return null;
  }
};

const readResponse = async (response: Response): Promise<unknown> => {
  if (!response.body) throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.ResponseEmpty);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.ResponseTooLarge);
      chunks.push(chunk.value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.ResponseInvalidJson);
    }
  } finally {
    await reader.cancel().catch((): void => undefined);
    reader.releaseLock();
  }
};

const diagnosticSkipped = (reason: string): ServiceDiagnosticResult =>
  ({ status: ServiceDiagnosticStatus.Skipped, reason });

/** Only Main exchanges the login mtoken; diagnostics exclude credentials and raw errors. */
export class BuiltinModelTokenExchange {
  private identity: string | null = null;
  private generation = 0;
  private suspendedIdentity: string | null = null;
  private unavailableReason: BuiltinModelAuthDiagnosticReason | null = null;
  private pending: { identity: string; controller: AbortController; promise: Promise<BuiltinModelCredential | null> } | null = null;
  private testController: AbortController | null = null;

  constructor(private readonly dependencies: Dependencies) {}

  invalidate(): void {
    this.generation += 1;
    this.pending?.controller.abort();
    this.pending = null;
    this.testController?.abort();
    this.identity = null;
    clearActiveBuiltinModelCredential();
    this.dependencies.onInvalidated?.();
  }

  suspend(): void {
    this.suspendedIdentity = readLogin(this.dependencies.userInfoPath)?.identity ?? null;
    this.invalidate();
  }

  resume(): void {
    this.suspendedIdentity = null;
  }

  async refresh(): Promise<BuiltinModelCredential | null> {
    let config: BuiltinModelAuthConfig;
    try {
      config = this.dependencies.getConfig();
    } catch {
      this.logUnavailable(BuiltinModelAuthDiagnosticReason.ConfigInvalid);
      this.invalidate();
      throw new Error('Invalid model authentication configuration.');
    }
    const developmentApiKey = this.dependencies.getDevelopmentApiKey?.(config) ?? '';
    if (developmentApiKey) {
      const identity = createHash('sha256').update(developmentApiKey).digest('hex');
      if (this.identity !== identity || getActiveBuiltinModelCredential()?.authType !== 'api-key') {
        this.invalidate();
        this.identity = identity;
        return setActiveBuiltinModelDevelopmentApiKey(developmentApiKey);
      }
      return getActiveBuiltinModelCredential();
    }
    const login = readLogin(this.dependencies.userInfoPath, (reason, error) => this.logUnavailable(reason, error));
    if (!login || !config.tokenExchangeUrl) {
      if (login && !config.tokenExchangeUrl) this.logUnavailable(BuiltinModelAuthDiagnosticReason.EndpointMissing);
      this.invalidate();
      return null;
    }
    if (login.identity === this.suspendedIdentity) {
      this.logUnavailable(BuiltinModelAuthDiagnosticReason.LoginSuspended);
      return null;
    }
    this.unavailableReason = null;
    const identity = JSON.stringify([login.identity, config]);
    if (this.identity !== identity) {
      this.invalidate();
      this.identity = identity;
    }
    if (this.pending?.identity === identity) return this.pending.promise;
    const active = getActiveBuiltinModelCredential();
    if (active && getBuiltinModelCredentialRefreshAtSeconds(active) > Date.now() / 1000) return active;

    // A scheduled renewal keeps its normal deadline even if a diagnostic is running.
    this.testController?.abort();
    const generation = this.generation;
    const controller = new AbortController();
    const promise = this.exchange(login, config, identity, controller.signal, generation);
    this.pending = { identity, controller, promise };
    try {
      return await promise;
    } finally {
      if (this.pending?.promise === promise) this.pending = null;
    }
  }

  /** Requests and inspects a fresh JWT without applying the result to the current login. */
  async testExchange(signal: AbortSignal): Promise<ServiceDiagnosticResult> {
    if (signal.aborted) return diagnosticSkipped('cancelled');
    if (this.pending || this.testController) return diagnosticSkipped('busy');

    let config: BuiltinModelAuthConfig;
    try {
      config = this.dependencies.getConfig();
      if (this.dependencies.getDevelopmentApiKey?.(config)) return diagnosticSkipped('api-key-mode');
    } catch {
      return { status: ServiceDiagnosticStatus.Failed, reason: BuiltinModelAuthDiagnosticReason.ConfigInvalid };
    }
    let loginFailure = diagnosticSkipped(BuiltinModelAuthDiagnosticReason.LoginMissing);
    const login = readLogin(this.dependencies.userInfoPath, (reason, error) => {
      loginFailure = {
        ...diagnosticSkipped(reason),
        ...(error === undefined ? {} : { errorCode: getBuiltinModelAuthErrorCode(error) }),
      };
    });
    if (!login) return loginFailure;
    if (!config.tokenExchangeUrl) return diagnosticSkipped(BuiltinModelAuthDiagnosticReason.EndpointMissing);
    if (login.identity === this.suspendedIdentity) return diagnosticSkipped(BuiltinModelAuthDiagnosticReason.LoginSuspended);

    const generation = this.generation;
    const expectedConfig = JSON.stringify(config);
    const isCurrent = () => {
      if (generation !== this.generation || readLogin(this.dependencies.userInfoPath)?.identity !== login.identity) {
        return false;
      }
      try {
        return JSON.stringify(this.dependencies.getConfig()) === expectedConfig;
      } catch {
        return false;
      }
    };
    const controller = new AbortController();
    this.testController = controller;
    try {
      const result = await this.requestCredential(login, config, AbortSignal.any([signal, controller.signal]), () => {
        if (!isCurrent()) throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.IdentityUnavailable);
      });
      if (signal.aborted) return diagnosticSkipped('cancelled');
      if (!isCurrent() || ('failure' in result && result.failure.reason === BuiltinModelAuthDiagnosticReason.IdentityUnavailable)) {
        return diagnosticSkipped(BuiltinModelAuthDiagnosticReason.IdentityUnavailable);
      }
      if (controller.signal.aborted) return diagnosticSkipped('cancelled');
      if ('credential' in result) return { status: ServiceDiagnosticStatus.Success, httpStatus: result.httpStatus };

      const { stage, issuedAheadSeconds, ...failure } = result.failure;
      return {
        status: ServiceDiagnosticStatus.Failed,
        phase: stage,
        ...failure,
        ...(issuedAheadSeconds === undefined ? {} : {
          issuedAheadSeconds,
          clockSkewLimitSeconds: BUILTIN_TOKEN_CLOCK_SKEW_SECONDS,
        }),
      };
    } finally {
      if (this.testController === controller) this.testController = null;
    }
  }

  private logUnavailable(reason: BuiltinModelAuthDiagnosticReason, error?: unknown): void {
    if (reason === this.unavailableReason) return;
    this.unavailableReason = reason;
    writeBuiltinModelAuthDiagnostic('warn', BuiltinModelAuthDiagnosticEvent.ExchangeUnavailable, {
      generation: this.generation,
      reason,
      ...(error !== undefined ? { errorCode: getBuiltinModelAuthErrorCode(error) } : {}),
    });
  }

  private async exchange(
    login: Login,
    config: BuiltinModelAuthConfig,
    identity: string,
    signal: AbortSignal,
    generation: number,
  ): Promise<BuiltinModelCredential | null> {
    const startedAt = Date.now();
    const ownsLogin = (): boolean => {
      if (generation !== this.generation) return false;
      if (readLogin(this.dependencies.userInfoPath)?.identity === login.identity) return true;
      try { this.invalidate(); } catch {
        // Snapshot revocation logs its own failure. Still discard the old exchange.
      }
      return false;
    };
    const hasCurrentConfig = () => JSON.stringify([login.identity, this.dependencies.getConfig()]) === identity;
    const result = await this.requestCredential(login, config, signal);
    // Re-read identity after the request before applying success or revoking on rejection.
    if (!ownsLogin()) return null;

    let failure: ExchangeFailure;
    if ('failure' in result) {
      failure = result.failure;
    } else {
      try {
        if (!hasCurrentConfig()) {
          this.invalidate();
          return null;
        }
        const { credential } = result;
        if (!setActiveBuiltinModelCredential(credential)) return null;
        writeBuiltinModelAuthDiagnostic('info', BuiltinModelAuthDiagnosticEvent.ExchangeSucceeded, {
          generation, elapsedMs: Date.now() - startedAt,
          expiresInSeconds: Math.floor(credential.expiresAt - Date.now() / 1000),
          refreshInMs: Math.max(0, getBuiltinModelCredentialRefreshAtSeconds(credential) * 1000 - Date.now()),
        });
        return getActiveBuiltinModelCredential();
      } catch {
        if (!ownsLogin()) return null;
        failure = { stage: 'identity', reason: EXCHANGE_STAGE_REASONS.identity };
      }
    }

    const { stage, reason, networkCode, credentialCode } = failure;
    const httpStatus = reason === BuiltinModelAuthDiagnosticReason.HttpRejected ? failure.httpStatus : undefined;
    if (httpStatus === 400 || httpStatus === 401 || httpStatus === 403) {
      clearActiveBuiltinModelCredential();
      try { this.dependencies.onInvalidated?.(); } catch {
        // Snapshot revocation logs its own failure. Preserve the HTTP rejection.
      }
    }
    writeBuiltinModelAuthDiagnostic('error', BuiltinModelAuthDiagnosticEvent.ExchangeFailed, {
      generation, elapsedMs: Date.now() - startedAt, stage, reason, httpStatus, networkCode, credentialCode,
    });
    try {
      if (!hasCurrentConfig()) this.invalidate();
    } catch {
      this.invalidate();
    }
    // Clear locally expired credentials even when the exchange server is unavailable.
    getActiveBuiltinModelCredential();
    throw new BuiltinModelTokenExchangeError(reason, httpStatus);
  }

  private async requestCredential(
    login: Login,
    config: BuiltinModelAuthConfig,
    signal: AbortSignal,
    beforeDispatch?: () => void,
  ): Promise<ExchangeRequestResult> {
    let stage: ExchangeStage = 'url';
    let httpStatus: number | undefined;
    let credentialCode: BuiltinModelCredentialFailureCode | undefined;
    let issuedAheadSeconds: number | undefined;
    let timeoutSignal: AbortSignal | undefined;
    try {
      const endpoint = new URL(config.tokenExchangeUrl);
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) {
        throw new TokenExchangeError(EXCHANGE_STAGE_REASONS.url);
      }
      stage = 'device';
      const deviceId = getMacAddress();
      stage = 'request';
      timeoutSignal = AbortSignal.timeout(EXCHANGE_TIMEOUT_MS);
      const requestSignal = AbortSignal.any([signal, timeoutSignal]);
      const request: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mtoken: login.mtoken,
          deviceId,
        }),
        redirect: 'error',
        signal: requestSignal,
      };
      const response = beforeDispatch
        ? await this.dependencies.fetch(endpoint.href, request, () => {
          requestSignal.throwIfAborted();
          beforeDispatch();
        })
        : await this.dependencies.fetch(endpoint.href, request);
      httpStatus = response.status;
      if (!response.ok) {
        await response.body?.cancel().catch((): void => undefined);
        throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.HttpRejected);
      }
      stage = 'response';
      const value = await readResponse(response) as Record<string, unknown> | null;
      if (!value || typeof value.token_type !== 'string' || value.token_type.toLowerCase() !== 'bearer' ||
        typeof value.expires_in !== 'number' || !Number.isInteger(value.expires_in) ||
        value.expires_in <= BUILTIN_TOKEN_MIN_REMAINING_SECONDS ||
        (value.uid !== undefined && value.uid !== login.account)) {
        throw new TokenExchangeError(BuiltinModelAuthDiagnosticReason.ResponseInvalidShape);
      }
      stage = 'credential';
      const receivedAt = Math.floor(Date.now() / 1000);
      const validation = inspectBuiltinModelCredential(value.access_token, login.account, receivedAt, config.maxJwtLifetimeSeconds);
      const credential = validation.credential;
      if (!credential) {
        credentialCode = validation.failureCode;
        if ('issuedAheadSeconds' in validation) issuedAheadSeconds = validation.issuedAheadSeconds;
        throw new TokenExchangeError(EXCHANGE_STAGE_REASONS.credential);
      }
      // expires_in describes the response lifetime; request latency must not consume the clock tolerance.
      if (credential.expiresAt > receivedAt + value.expires_in + BUILTIN_TOKEN_CLOCK_SKEW_SECONDS) {
        credentialCode = BuiltinModelCredentialFailureCode.ResponseLifetime;
        throw new TokenExchangeError(EXCHANGE_STAGE_REASONS.credential);
      }
      return { credential, httpStatus };
    } catch (error) {
      if (!timeoutSignal?.aborted && error instanceof ResponseLimitError) {
        return { failure: {
          stage: 'response', reason: BuiltinModelAuthDiagnosticReason.ResponseTooLarge, httpStatus: error.httpStatus,
        } };
      }
      const networkCode = stage === 'request' && !(error instanceof TokenExchangeError) && !timeoutSignal?.aborted
        ? resolveNetworkErrorCode(error) : undefined;
      const reason = error instanceof TokenExchangeError
        ? error.diagnosticReason
        : timeoutSignal?.aborted ? BuiltinModelAuthDiagnosticReason.RequestTimeout : EXCHANGE_STAGE_REASONS[stage];
      return { failure: { stage, reason, httpStatus, networkCode, credentialCode, issuedAheadSeconds } };
    }
  }
}
