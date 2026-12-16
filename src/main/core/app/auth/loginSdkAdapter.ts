import type { BrowserWindow } from 'electron';

import type { AuthProfile } from '../../../../shared/app/auth';

/** Main-only result, returned AFTER the SDK has verified the identity. */
export type AuthenticatedLogin = Readonly<{
  account: string;
  mtoken: string;
  /** Trusted absolute deadline after which this account must sign in again. */
  mtokenExpiresAt?: number | string;
  displayName?: string;
  avatarUrl?: string;
  headerValues?: Readonly<Record<string, string>>;
}>;

export const LoginSdkStatus = {
  Authenticated: 'authenticated',
  Canceled: 'canceled',
} as const;

export type LoginSdkResult =
  | { status: typeof LoginSdkStatus.Authenticated; session: AuthenticatedLogin }
  | { status: typeof LoginSdkStatus.Canceled };

export type CredentialUpdate = Readonly<{
  mtoken?: string;
  mtokenExpiresAt?: number | string;
  headerValues?: Readonly<Record<string, string>>;
}>;

export const LoginSdkRestoreStatus = {
  Retryable: 'retryable',
  Recovered: 'recovered',
} as const;

/** Return only after the identity service confirms the account must sign in again. */
export const LOGIN_SDK_SESSION_EXPIRED = 'expired';

export type LoginSdkRestoreResult =
  | boolean
  | typeof LOGIN_SDK_SESSION_EXPIRED
  | Readonly<{ status: typeof LoginSdkRestoreStatus.Retryable }>
  | Readonly<{ status: typeof LoginSdkRestoreStatus.Recovered; account: string; cookie: string }>;

export type LoginSdkRefreshResult = CredentialUpdate | typeof LOGIN_SDK_SESSION_EXPIRED;

export interface LoginSdkAdapter {
  readonly available: boolean;
  /** Own the popup. Notify after submission actually hides it, before authentication settles. Abort closes it and removes listeners. */
  login: (options: { signal: AbortSignal; onDialogSubmitted: () => void }) => Promise<LoginSdkResult>;
  /** Verify the saved identity and settle on abort. Recovered requires a new Cookie verified for that account. */
  restoreSession?: (options: {
    signal: AbortSignal;
    profile: AuthProfile;
    mtoken: string;
    cookie?: string;
  }) => Promise<LoginSdkRestoreResult>;
  logout?: (options: { signal: AbortSignal }) => Promise<void>;
  /** Opt into Main scheduling. Settle on abort and return X-Cookie in headerValues. */
  refreshCredentials?: (options: { signal: AbortSignal }) => Promise<LoginSdkRefreshResult>;
  /** Remove session listeners and stop SDK-owned renewal when the app shuts down. */
  dispose?: () => void;
}

/** Replace this factory with the real SDK adapter; no simulated production login. */
export function createLoginSdkAdapter(_context: {
  getParentWindow: () => BrowserWindow | null;
}): LoginSdkAdapter {
  return {
    available: false,
    login: async () => {
      throw new Error('Login SDK is unavailable.');
    },
  };
}
