import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { LOGIN_STORAGE_CONFIG } from '../../../../config/loginStorage';
import type { AuthState } from '../../../../shared/app/auth';
import { AuthErrorCode, AuthLoginPhase, AuthOperation, AuthStatus, AuthSyncStatus } from '../../../../shared/app/auth';
import { OutboundCookieRefreshStatus } from '../../../../shared/network/network';
import { BuiltinModelAuthDiagnosticReason } from '../../../providers/builtinModelAuthDiagnostics';
import { BuiltinModelTokenExchangeError } from '../../../providers/builtinModelTokenExchange';
import {
  getOutboundCookieBinding,
  getOutboundCookieRefreshStatus,
  getOutboundHeaderUserInfo,
  invalidateOutboundCookieRefresh,
  publishOutboundHeaderUserInfoCache,
} from '../../network/outboundHeaderPolicyConfig';
import {
  type AuthenticatedLogin,
  type CredentialUpdate,
  LOGIN_SDK_SESSION_EXPIRED,
  type LoginSdkAdapter,
  type LoginSdkRefreshResult,
  type LoginSdkRestoreResult,
  LoginSdkRestoreStatus,
  type LoginSdkResult,
} from './loginSdkAdapter';
import { LoginService } from './loginService';
import { LoginUserInfoStore } from './loginUserInfoStore';

const directories: string[] = [];
const session: AuthenticatedLogin = {
  account: 'alice',
  mtoken: 'synthetic-long-mtoken',
  displayName: 'Alice',
  headerValues: { 'X-Cookie': 'synthetic-cookie', 'X-Tool-Token': 'synthetic-tool-token' },
};
const seedLogin = (store: LoginUserInfoStore) => store.writeLogin(session);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

function setup(
  { seedStore, waitForLogoutCatalog, onCookieRefreshFailed, ...adapterOverrides }: Partial<LoginSdkAdapter> & {
    seedStore?: (store: LoginUserInfoStore, file: string) => void;
    waitForLogoutCatalog?: () => Promise<void>;
    onCookieRefreshFailed?: (expectedBinding?: string | null) => void;
  } = {},
  publishCommittedHeaders?: (
    values: Readonly<Record<string, unknown>>,
    options?: { cookieRefreshed: true },
  ) => void,
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-login-'));
  directories.push(directory);
  const file = path.join(
    directory,
    LOGIN_STORAGE_CONFIG.directoryName,
    LOGIN_STORAGE_CONFIG.userInfoFileName,
  );
  const store = new LoginUserInfoStore(file);
  seedStore?.(store, file);
  const adapter: LoginSdkAdapter = {
    available: true,
    login: vi.fn(async (): Promise<LoginSdkResult> => ({ status: 'authenticated', session })),
    ...adapterOverrides,
  };
  const onLoginCommitted = vi.fn(async (): Promise<boolean | void> => undefined);
  const onLogoutCommitted = vi.fn(async () => undefined);
  const onHeadersCommitted = vi.fn<() => void>();
  const changes: AuthState[] = [];
  const service = new LoginService({
    store,
    adapter,
    onLoginCommitted,
    onLogoutCommitted,
    waitForLogoutCatalog,
    onCookieRefreshFailed,
    ...(publishCommittedHeaders ? { publishCommittedHeaders } : { onHeadersCommitted }),
    onStateChanged: state => changes.push(state),
  });
  return {
    file,
    store,
    adapter,
    service,
    onLoginCommitted,
    onLogoutCommitted,
    onHeadersCommitted,
    changes,
  };
}

test('an unavailable SDK cannot simulate a login or enable models', async () => {
  const context = setup({ available: false });
  expect((await context.service.login()).errorCode).toBe(AuthErrorCode.SdkUnavailable);
  expect(context.adapter.login).not.toHaveBeenCalled();
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  expect(fs.existsSync(context.file)).toBe(false);
});

test('the first account query shows saved credentials before SDK or model startup', () => {
  const context = setup({ available: false, seedStore: seedLogin });

  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
  expect(context.service.getState().profile?.displayName).toBe('Alice');
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  expect(context.onHeadersCommitted).not.toHaveBeenCalled();
  expect(JSON.stringify(context.service.getState())).not.toMatch(
    /synthetic|mtoken|X-Cookie|X-Tool-Token/,
  );
});

test('a canceled popup leaves imported credentials intact and does not refresh services', async () => {
  const context = setup({ seedStore: seedLogin, login: vi.fn(async () => ({ status: 'canceled' })) });
  expect((await context.service.login()).canceled).toBe(true);
  expect(context.service.getState().loginPhase).toBeNull();
  expect(context.store.read()?.values.mtoken).toBe(session.mtoken);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('login commits mtoken and headers before the single combined model and header refresh', async () => {
  const context = setup();
  context.onLoginCommitted.mockImplementation(async () => {
    expect(context.store.read()?.values.mtoken).toBe(session.mtoken);
    expect(context.store.read()?.values['X-Cookie']).toBe('synthetic-cookie');
    expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  });
  expect((await context.service.login()).success).toBe(true);
  expect(context.onLoginCommitted).toHaveBeenCalledTimes(1);
  expect(context.onHeadersCommitted).not.toHaveBeenCalled();
  expect(context.service.getState().syncStatus).toBe(AuthSyncStatus.Completed);
  expect(context.changes.map(state => state.loginPhase)).toContain(AuthLoginPhase.Completing);
  expect(JSON.stringify(context.changes)).not.toMatch(/synthetic|mtoken|X-Cookie|X-Tool-Token/);
});

test('a submitted dialog enters completion while the SDK still has to verify the account', async () => {
  let submitDialog!: () => void;
  let authenticate!: (result: LoginSdkResult) => void;
  const context = setup({
    login: ({ onDialogSubmitted }) => {
      submitDialog = onDialogSubmitted;
      return new Promise(resolve => {
        authenticate = resolve;
      });
    },
  });
  context.onLoginCommitted.mockImplementationOnce(async () => {
    expect(context.service.getState()).toMatchObject({
      status: AuthStatus.SignedIn,
      loginPhase: null,
    });
  });

  const login = context.service.login();
  expect(context.service.getState().loginPhase).toBe(AuthLoginPhase.Dialog);
  submitDialog();

  expect(context.service.getState()).toMatchObject({
    status: AuthStatus.SignedOut,
    loginPhase: AuthLoginPhase.Completing,
  });
  expect(context.store.read()).toBeNull();
  expect(context.onLoginCommitted).not.toHaveBeenCalled();

  authenticate({ status: 'authenticated', session });
  expect((await login).success).toBe(true);
});

test('unconfirmed built-in access does not report a login or synchronization failure', async () => {
  const context = setup();
  context.onLoginCommitted.mockResolvedValueOnce(false);

  expect(await context.service.login()).toEqual({
    success: true,
    state: expect.objectContaining({ status: AuthStatus.SignedIn, syncStatus: AuthSyncStatus.Idle, errorCode: null }),
  });
});

test('preserves the actionable model exchange rejection after committing the account', async () => {
  const context = setup();
  const rejection = new BuiltinModelTokenExchangeError(BuiltinModelAuthDiagnosticReason.HttpRejected, 401);
  context.onLoginCommitted.mockRejectedValue(rejection);

  expect(await context.service.login()).toMatchObject({
    success: true,
    state: { status: AuthStatus.SignedIn, errorCode: AuthErrorCode.ModelAuthRejected },
  });
  expect(await context.service.retrySync()).toMatchObject({ success: false, errorCode: AuthErrorCode.ModelAuthRejected });
});

test('failed model synchronization keeps the committed login and can be retried', async () => {
  const context = setup();
  context.onLoginCommitted.mockRejectedValueOnce(new Error('sensitive-server-detail'));
  expect(await context.service.login()).toEqual({
    success: true,
    state: expect.objectContaining({ status: AuthStatus.SignedIn, syncStatus: AuthSyncStatus.Failed, errorCode: null }),
  });
  expect(context.store.read()?.values.mtoken).toBe(session.mtoken);
  expect((await context.service.retrySync()).success).toBe(true);
  expect(context.service.getState().syncStatus).toBe(AuthSyncStatus.Completed);
  expect(JSON.stringify(context.changes)).not.toContain('sensitive-server-detail');
});

test('logout deletes all login fields before cleanup and stays signed out if runtime cleanup fails', async () => {
  const context = setup();
  await context.service.login();
  context.onLogoutCommitted.mockImplementationOnce(async () => {
    expect(fs.existsSync(context.file)).toBe(false);
    throw new Error('runtime failure');
  });
  expect(await context.service.logout()).toEqual({
    success: true,
    state: expect.objectContaining({ status: AuthStatus.SignedOut, syncStatus: AuthSyncStatus.Failed, errorCode: null }),
  });
  expect(context.service.getState().profile).toBeNull();
  expect((await context.service.retrySync()).success).toBe(true);
  expect(context.onLogoutCommitted).toHaveBeenCalledTimes(2);
  expect(fs.existsSync(context.file)).toBe(false);
});

test('finishes local and SDK logout while Gateway cleanup is still pending', async () => {
  const waitForLogoutCatalog = vi.fn(async () => {});
  const context = setup({ logout: vi.fn(async () => undefined), waitForLogoutCatalog });
  await context.service.login();
  const catalog = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  waitForLogoutCatalog.mockReturnValueOnce(catalog.promise);
  context.onLogoutCommitted.mockReturnValueOnce(cleanup.promise);

  await expect(context.service.logout()).resolves.toMatchObject({
    success: true,
    state: { status: AuthStatus.SignedOut, operation: AuthOperation.Idle, syncStatus: AuthSyncStatus.Pending },
  });
  expect(context.store.read()).toBeNull();
  expect(context.adapter.logout).toHaveBeenCalledOnce();

  const signIn = context.service.login();
  await vi.waitFor(() => expect(waitForLogoutCatalog).toHaveBeenCalledTimes(2));
  expect(context.store.read()).toBeNull();
  catalog.resolve();
  await expect(signIn).resolves.toMatchObject({ success: true });
  cleanup.reject(new Error('late cleanup failed'));
  await cleanup.promise.catch(() => {});
  expect(context.service.getState()).toMatchObject({
    status: AuthStatus.SignedIn,
    syncStatus: AuthSyncStatus.Completed,
  });
});

test('replacing an account finishes logout before persisting the new identity', async () => {
  const context = setup();
  await context.service.login();
  const order: string[] = [];
  context.adapter.login = async () => ({
    status: 'authenticated',
    session: { account: 'bob', mtoken: 'bob-token' },
  });
  context.onLogoutCommitted.mockImplementationOnce(async () => {
    expect(context.store.read()).toBeNull();
    order.push('logout');
  });
  context.onLoginCommitted.mockImplementationOnce(async () => {
    expect(context.store.read()?.profile.account).toBe('bob');
    expect(context.store.read()?.values['X-Tool-Token']).toBeUndefined();
    order.push('login');
  });
  expect((await context.service.login()).success).toBe(true);
  expect(order).toEqual(['logout', 'login']);
});

test('duplicate login clicks share a popup and a late old result cannot restore a signed-out account', async () => {
  let complete!: (value: LoginSdkResult) => void;
  const context = setup({
    login: vi.fn(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    ),
  });
  const first = context.service.login();
  expect(context.service.login()).toBe(first);
  await context.service.logout();
  complete({ status: 'authenticated', session });
  expect((await first).errorCode).toBe(AuthErrorCode.SessionChanged);
  expect(context.service.getState().status).toBe(AuthStatus.SignedOut);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  expect(context.store.read()).toBeNull();
});

test('a newer login can complete even if an aborted older SDK popup ignores its signal', async () => {
  let complete!: (value: LoginSdkResult) => void;
  let submitOldDialog!: () => void;
  const context = setup({
    login: ({ onDialogSubmitted }) => {
      submitOldDialog = onDialogSubmitted;
      return new Promise(resolve => {
        complete = resolve;
      });
    },
  });
  const first = context.service.login();
  await context.service.logout();
  context.adapter.login = async () => ({
    status: 'authenticated',
    session: { account: 'bob', mtoken: 'bob-token' },
  });
  const second = context.service.login();
  submitOldDialog();
  expect(context.service.getState().loginPhase).toBe(AuthLoginPhase.Dialog);
  await second;
  complete({ status: 'authenticated', session });
  await first;
  expect(context.store.read()?.profile.account).toBe('bob');
  expect(context.service.getState().profile?.account).toBe('bob');
});

test('Cookie renewal preserves long-lived mtoken and other tool fields and refreshes only header values', async () => {
  const context = setup();
  await context.service.login();
  context.onLoginCommitted.mockClear();
  const lease = context.service.captureCredentialLease()!;
  expect(
    (
      await context.service.updateCredentials(lease, {
        headerValues: { 'X-Cookie': 'renewed-cookie' },
      })
    ).success,
  ).toBe(true);
  expect(context.store.read()?.values).toMatchObject({
    mtoken: session.mtoken,
    'X-User-Account': 'alice',
    'X-Cookie': 'renewed-cookie',
    'X-Tool-Token': 'synthetic-tool-token',
  });
  expect(context.onHeadersCommitted).toHaveBeenCalledTimes(1);
  expect(context.onHeadersCommitted).toHaveBeenCalledWith();
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
});

test('drops obsolete Cookie expiry metadata when saving a credential update', async () => {
  const context = setup({
    seedStore: (store, file) => {
      const login = seedLogin(store);
      fs.writeFileSync(file, JSON.stringify({ ...login.values, cookieExpiresAt: 1_800_000_000_000 }));
    },
  });

  await expect(context.service.updateCredentials(context.service.captureCredentialLease()!, {
    headerValues: { 'X-Cookie': 'replacement-cookie' },
  })).resolves.toMatchObject({ success: true });
  expect(context.store.read()?.values).not.toHaveProperty('cookieExpiresAt');
});

test('backs off on failed renewal, preserves committed headers, and publishes the replacement', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn()
    .mockRejectedValueOnce(new Error('private-renewal-error'))
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': ' ' } })
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': 'invalid-✓-fixture' } })
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': 'renewed-cookie' } });
  const context = setup({
    refreshCredentials: refresh,
    onCookieRefreshFailed: binding => invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Failed, binding),
  }, (values, options) => {
    publishOutboundHeaderUserInfoCache(values, ['X-Cookie', 'X-Tool-Token'], options);
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  await context.service.login();
  expect(getOutboundCookieRefreshStatus()).toBe(OutboundCookieRefreshStatus.Confirmed);
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(getOutboundHeaderUserInfo(context.file)['X-Cookie']).toBe('synthetic-cookie');
  expect(getOutboundCookieRefreshStatus()).toBe(OutboundCookieRefreshStatus.Failed);

  await vi.advanceTimersByTimeAsync(4_999);
  expect(refresh).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(getOutboundHeaderUserInfo(context.file)).toEqual({
    'X-Cookie': 'synthetic-cookie',
    'X-Tool-Token': 'synthetic-tool-token',
  });
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(refresh).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledTimes(3);
  expect(context.store.read()?.values['X-Cookie']).toBe('synthetic-cookie');
  expect(getOutboundHeaderUserInfo(context.file)['X-Cookie']).toBe('synthetic-cookie');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(refresh).toHaveBeenCalledTimes(4);
  expect(context.store.read()?.values).toMatchObject({
    'X-Cookie': 'renewed-cookie', mtoken: session.mtoken,
  });
  expect(getOutboundHeaderUserInfo(context.file)['X-Cookie']).toBe('renewed-cookie');
  expect(getOutboundCookieRefreshStatus()).toBe(OutboundCookieRefreshStatus.Confirmed);
  expect(context.onLoginCommitted).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toContain('private-renewal-error');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('invalid-✓-fixture');
  context.service.dispose();
});

test('reports an automatic Cookie write failure once and retries with the existing lease', async () => {
  vi.useFakeTimers();
  const refreshCredentials = vi.fn(async () => ({ headerValues: { 'X-Cookie': 'renewed-cookie' } }));
  const onCookieRefreshFailed = vi.fn();
  const context = setup({ refreshCredentials, onCookieRefreshFailed });
  await context.service.login();
  vi.spyOn(context.store, 'update').mockImplementationOnce(() => { throw new Error('fixture write error'); });

  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs);
  expect(onCookieRefreshFailed).toHaveBeenCalledOnce();
  expect(context.store.read()?.cookie).toBe('synthetic-cookie');

  await vi.advanceTimersByTimeAsync(5_000);
  expect(context.store.read()?.cookie).toBe('renewed-cookie');
  expect(onCookieRefreshFailed).toHaveBeenCalledOnce();
  context.service.dispose();
});

test('keeps the configured interval across a clock rollback and catches up on wake', async () => {
  vi.useFakeTimers();
  const interval = LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs;
  const refresh = vi.fn()
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': 'first-renewal' } })
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': 'second-renewal' } });
  const context = setup({ refreshCredentials: refresh });

  await context.service.login();
  await vi.advanceTimersByTimeAsync(interval - 1);
  expect(refresh).not.toHaveBeenCalled();
  await context.service.updateCredentials(context.service.captureCredentialLease()!, {
    headerValues: { 'X-Tool-Token': 'updated-tool-token', 'X-Cookie': ' synthetic-cookie ' },
  });
  vi.setSystemTime(Date.now() - 10 * 60_000);
  await vi.advanceTimersByTimeAsync(1);
  expect(context.store.read()?.values['X-Cookie']).toBe('first-renewal');
  vi.setSystemTime(Date.now() + interval + 1);
  context.service.onSystemResume();
  await vi.advanceTimersByTimeAsync(0);
  expect(context.store.read()?.values['X-Cookie']).toBe('second-renewal');
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(context.onLoginCommitted).toHaveBeenCalledOnce();
  context.service.dispose();
});

test('retries a timed-out SDK renewal and ignores its late result', async () => {
  vi.useFakeTimers();
  const original = Promise.withResolvers<CredentialUpdate>();
  const refresh = vi.fn<NonNullable<LoginSdkAdapter['refreshCredentials']>>()
    .mockReturnValueOnce(original.promise)
    .mockResolvedValueOnce({ headerValues: { 'X-Cookie': 'renewed-after-timeout' } });
  const context = setup({ refreshCredentials: refresh }, values => {
    publishOutboundHeaderUserInfoCache(values, ['X-Cookie']);
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

  await context.service.login();
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs + 15_000);
  expect(refresh.mock.calls[0][0].signal.aborted).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(context.store.read()?.cookie).toBe('synthetic-cookie');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"result":"timeout"'));

  await vi.advanceTimersByTimeAsync(5_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  original.resolve({ headerValues: { 'X-Cookie': 'late-response' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(context.store.read()?.cookie).toBe('renewed-after-timeout');
  expect(getOutboundHeaderUserInfo(context.file)['X-Cookie']).toBe('renewed-after-timeout');
  context.service.dispose();
});

test('commits the validated SDK Cookie when a model sync delays the credential queue', async () => {
  vi.useFakeTimers();
  const headers = { 'X-Cookie': 'reused-sdk-fixture' };
  const refresh = vi.fn(async () => ({ headerValues: headers }));
  const context = setup({ refreshCredentials: refresh });
  const sync = Promise.withResolvers<void>();

  await context.service.login();
  context.onLoginCommitted.mockReturnValueOnce(sync.promise);
  const pendingSync = context.service.retrySync();
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs);
  expect(refresh).toHaveBeenCalledOnce();
  expect(context.store.read()?.cookie).toBe('synthetic-cookie');

  headers['X-Cookie'] = '';
  sync.resolve();
  await pendingSync;
  await vi.advanceTimersByTimeAsync(0);
  expect(context.store.read()?.cookie).toBe('reused-sdk-fixture');
  context.service.dispose();
});

test.each([false, true])('only resumes automatic renewal after verified SDK restore (%s)', async confirmed => {
  vi.useFakeTimers();
  const response = Promise.withResolvers<CredentialUpdate>();
  const restore = vi.fn(async () => confirmed);
  const refresh = vi.fn((_options: { signal: AbortSignal }) => response.promise);
  const context = setup({
    seedStore: seedLogin,
    restoreSession: restore,
    refreshCredentials: refresh,
  });

  await context.service.restoreSdkSession();
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  context.service.onSystemResume();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(restore).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();

  context.service.dispose();
  expect(refresh.mock.calls[0]?.[0].signal.aborted).toBe(confirmed ? true : undefined);
  response.resolve({ headerValues: { 'X-Cookie': 'too-late' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(context.store.read()?.values['X-Cookie']).toBe('synthetic-cookie');
});

test('temporary startup verification failures back off before restoring Cookie renewal', async () => {
  vi.useFakeTimers();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>()
    .mockResolvedValueOnce({ status: LoginSdkRestoreStatus.Retryable })
    .mockResolvedValueOnce({ status: LoginSdkRestoreStatus.Retryable })
    .mockResolvedValue(true);
  const refresh = vi.fn(async () => ({ headerValues: { 'X-Cookie': 'renewed-after-restart' } }));
  const context = setup({ seedStore: seedLogin, restoreSession: restore, refreshCredentials: refresh });

  const restoration = context.service.restoreSdkSession();
  void context.service.restoreSdkSession();
  await vi.advanceTimersByTimeAsync(4_999);
  expect(restore).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);

  await vi.advanceTimersByTimeAsync(1);
  expect(restore).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(restore).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await restoration;
  await vi.advanceTimersByTimeAsync(1);

  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  expect(refresh).toHaveBeenCalledOnce();
  expect(context.store.read()?.values['X-Cookie']).toBe('renewed-after-restart');
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  context.service.dispose();
});

test('logout cancels the scheduled startup verification retry', async () => {
  vi.useFakeTimers();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>()
    .mockResolvedValue({ status: LoginSdkRestoreStatus.Retryable });
  const context = setup({ seedStore: seedLogin, restoreSession: restore });

  const restoration = context.service.restoreSdkSession();
  await vi.advanceTimersByTimeAsync(1_000);
  await context.service.logout();
  await restoration;
  await vi.advanceTimersByTimeAsync(5 * 60_000);

  expect(restore).toHaveBeenCalledOnce();
  expect(context.service.getState().status).toBe(AuthStatus.SignedOut);
  expect(context.store.read()).toBeNull();
});

test('a timed-out startup attempt cannot save a late recovered Cookie', async () => {
  vi.useFakeTimers();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  const verification = Promise.withResolvers<LoginSdkRestoreResult>();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>()
    .mockReturnValueOnce(verification.promise)
    .mockResolvedValue(true);
  const context = setup({ seedStore: seedLogin, restoreSession: restore });

  const restoration = context.service.restoreSdkSession();
  deadline.abort();
  verification.resolve({ status: LoginSdkRestoreStatus.Recovered, account: session.account, cookie: 'late-cookie' });
  await vi.advanceTimersByTimeAsync(4_999);

  expect(context.store.read()?.values['X-Cookie']).toBe(session.headerValues?.['X-Cookie']);
  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
  await vi.advanceTimersByTimeAsync(1);
  await restoration;
  expect(restore).toHaveBeenCalledTimes(2);
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
});

test('failed logout resumes the saved session recovery interrupted by manual login', async () => {
  vi.useFakeTimers();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>()
    .mockResolvedValueOnce({ status: LoginSdkRestoreStatus.Retryable })
    .mockResolvedValue(true);
  const popup = Promise.withResolvers<LoginSdkResult>();
  const context = setup({ seedStore: seedLogin, restoreSession: restore, login: () => popup.promise });
  vi.spyOn(context.store, 'clear').mockImplementationOnce(() => { throw new Error('file in use'); });

  const restoration = context.service.restoreSdkSession();
  await vi.advanceTimersByTimeAsync(1_000);
  const manualLogin = context.service.login();
  const logout = await context.service.logout();
  popup.resolve({ status: 'canceled' });
  await Promise.all([restoration, manualLogin]);

  expect(logout.errorCode).toBe(AuthErrorCode.StorageFailed);
  expect(restore).toHaveBeenCalledTimes(2);
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('restoring with a verified replacement Cookie publishes it before the next renewal interval', async () => {
  vi.useFakeTimers();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>().mockResolvedValue({
    status: LoginSdkRestoreStatus.Recovered,
    account: session.account,
    cookie: 'recovered-cookie',
  });
  const publish = vi.fn();
  const refresh = vi.fn(async () => ({ headerValues: { 'X-Cookie': 'next-renewal' } }));
  const context = setup({ seedStore: seedLogin, restoreSession: restore, refreshCredentials: refresh }, publish);

  await context.service.restoreSdkSession();

  expect(restore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    profile: expect.objectContaining({ account: session.account }),
    mtoken: session.mtoken,
    cookie: session.headerValues?.['X-Cookie'],
  }));
  const expected = { ...session.headerValues, 'X-Cookie': 'recovered-cookie', mtoken: session.mtoken };
  expect(context.store.read()?.values).toMatchObject(expected);
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(expected), { cookieRefreshed: true },
  );
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs - 1);
  expect(refresh).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledOnce();
  context.service.dispose();
});

test('a recovered Cookie for a different account leaves the saved session untouched', async () => {
  const publish = vi.fn();
  const context = setup({
    seedStore: seedLogin,
    restoreSession: async () => ({ status: LoginSdkRestoreStatus.Recovered, account: 'bob', cookie: 'different-account' }),
  }, publish);

  await context.service.restoreSdkSession();

  expect(context.store.read()?.values['X-Cookie']).toBe(session.headerValues?.['X-Cookie']);
  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
  expect(publish).not.toHaveBeenCalled();
});

test('a stale recovered Cookie is discarded and verification retries with the latest saved Cookie', async () => {
  vi.useFakeTimers();
  const verification = Promise.withResolvers<LoginSdkRestoreResult>();
  const restore = vi.fn<NonNullable<LoginSdkAdapter['restoreSession']>>()
    .mockReturnValueOnce(verification.promise)
    .mockResolvedValue(true);
  const publish = vi.fn();
  const context = setup({ seedStore: seedLogin, restoreSession: restore }, publish);

  const restoration = context.service.restoreSdkSession();
  const latest = 'updated-while-recovering';
  context.store.writeLogin({ ...session, headerValues: { 'X-Cookie': latest } });
  verification.resolve({ status: LoginSdkRestoreStatus.Recovered, account: session.account, cookie: 'recovered-cookie' });
  await vi.advanceTimersByTimeAsync(4_999);

  expect(context.store.read()?.values['X-Cookie']).toBe(latest);
  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
  expect(publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await restoration;
  expect(restore).toHaveBeenLastCalledWith(expect.objectContaining({ cookie: latest }));
  expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ 'X-Cookie': latest }));
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
});

test('aborts a pending Cookie renewal on logout and discards its late result after signing in again', async () => {
  vi.useFakeTimers();
  const interval = LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs;
  const response = Promise.withResolvers<CredentialUpdate>();
  const refresh = vi.fn((_options: { signal: AbortSignal }) => response.promise)
    .mockImplementationOnce(() => response.promise)
    .mockResolvedValueOnce({
      headerValues: { 'X-Cookie': 'bob-renewed-cookie' },
    });
  const context = setup({ refreshCredentials: refresh });

  await context.service.login();
  await vi.advanceTimersByTimeAsync(interval);
  expect(refresh).toHaveBeenCalledOnce();
  await context.service.logout();
  expect(refresh.mock.calls[0][0].signal.aborted).toBe(true);

  context.adapter.login = async () => ({ status: 'authenticated', session: {
    ...session, account: 'bob', mtoken: 'bob-fixture-token', headerValues: { 'X-Cookie': 'bob-cookie' },
  } });
  await context.service.login();
  await vi.advanceTimersByTimeAsync(interval);
  expect(context.store.read()?.values['X-Cookie']).toBe('bob-renewed-cookie');
  expect(refresh).toHaveBeenCalledTimes(2);
  response.resolve({ headerValues: { 'X-Cookie': 'late-cookie' } });
  await vi.advanceTimersByTimeAsync(0);

  expect(context.store.read()?.profile.account).toBe('bob');
  expect(context.store.read()?.values['X-Cookie']).toBe('bob-renewed-cookie');
  expect(context.onHeadersCommitted).toHaveBeenCalledOnce();
  context.service.dispose();
});

test('resumes Cookie renewal when logout cannot clear the signed-in credentials', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => ({ headerValues: { 'X-Cookie': 'renewed-cookie' } }));
  const context = setup({ refreshCredentials: refresh });
  await context.service.login();
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs - 1);
  vi.spyOn(context.store, 'clear').mockImplementationOnce(() => { throw new Error('fixture'); });

  expect((await context.service.logout()).errorCode).toBe(AuthErrorCode.StorageFailed);
  await vi.advanceTimersByTimeAsync(1);

  expect(refresh).toHaveBeenCalledOnce();
  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  expect(context.store.read()?.values['X-Cookie']).toBe('renewed-cookie');
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
  context.service.dispose();
});

test.each([false, true])('Cookie renewal publishes committed values without reopening the login file (mtoken rotated: %s)', async rotateMtoken => {
  const publish = vi.fn((values: Readonly<Record<string, unknown>>) => {
    publishOutboundHeaderUserInfoCache(values, ['X-Cookie']);
  });
  const context = setup({}, publish);
  await context.service.login();
  context.onLoginCommitted.mockClear();
  publish.mockClear();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  publish.mockImplementationOnce(values => {
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('Login file temporarily unavailable');
    });
    try {
      publishOutboundHeaderUserInfoCache(values, ['X-Cookie']);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  const result = await context.service.updateCredentials(
    context.service.captureCredentialLease()!,
    {
      headerValues: { 'X-Cookie': 'renewed-cookie' },
      ...(rotateMtoken ? { mtoken: 'rotated-mtoken' } : {}),
    },
  );

  expect(result.success).toBe(true);
  expect(context.store.read()?.values['X-Cookie']).toBe('renewed-cookie');
  expect(getOutboundHeaderUserInfo(context.file)).toEqual({ 'X-Cookie': 'renewed-cookie' });
  expect(publish).toHaveBeenCalledOnce();
  expect(context.onLoginCommitted).toHaveBeenCalledTimes(rotateMtoken ? 1 : 0);
  expect(info).toHaveBeenCalledWith(
    '[LoginService] Credential update {"result":"success","cookieProvided":true,"cookieChanged":true}',
  );
});

test('mtoken rotation refreshes model authentication and invalidates old renewal leases', async () => {
  const context = setup();
  await context.service.login();
  const oldLease = context.service.captureCredentialLease()!;
  await context.service.updateCredentials(oldLease, {
    mtoken: 'rotated-mtoken',
    headerValues: { 'X-Cookie': 'rotated-cookie' },
  });
  expect(context.onLoginCommitted).toHaveBeenCalledTimes(2);
  expect(context.onLoginCommitted).toHaveBeenLastCalledWith();
  expect(context.onHeadersCommitted).not.toHaveBeenCalled();
  expect(
    (
      await context.service.updateCredentials(oldLease, {
        headerValues: { 'X-Cookie': 'late-cookie' },
      })
    ).errorCode,
  ).toBe(AuthErrorCode.SessionChanged);
  expect(context.store.read()?.values['X-Cookie']).toBe('rotated-cookie');
});

test('a committed Cookie renewal invalidates older results and allows a fresh renewal lease', async () => {
  const context = setup();
  await context.service.login();
  const oldLease = context.service.captureCredentialLease()!;
  await context.service.updateCredentials(oldLease, {
    headerValues: { 'X-Cookie': 'newer-cookie' },
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const lateResult = await context.service.updateCredentials(oldLease, {
    headerValues: { 'X-Cookie': 'older-cookie' },
  });
  expect(lateResult.errorCode).toBe(AuthErrorCode.SessionChanged);
  expect(warn).toHaveBeenCalledWith(
    '[LoginService] Credential update {"result":"session-changed","cookieProvided":true,"cookieChanged":false}',
  );
  expect((await context.service.expireSession(oldLease)).errorCode).toBe(
    AuthErrorCode.SessionChanged,
  );
  expect(context.store.read()?.values['X-Cookie']).toBe('newer-cookie');
  expect(context.onHeadersCommitted).toHaveBeenCalledTimes(1);
  const freshResult = await context.service.updateCredentials(
    context.service.captureCredentialLease()!,
    { headerValues: { 'X-Cookie': 'fresh-cookie' } },
  );
  expect(freshResult.success).toBe(true);
  expect(context.store.read()?.values['X-Cookie']).toBe('fresh-cookie');
});

test('an external Cookie replacement invalidates leases even with the same account and mtoken', async () => {
  vi.useFakeTimers();
  const renewal = Promise.withResolvers<CredentialUpdate>();
  const refreshCredentials = vi.fn(() => renewal.promise);
  const onCookieRefreshFailed = vi.fn();
  const context = setup({ refreshCredentials, onCookieRefreshFailed });
  await context.service.login();
  const lease = context.service.captureCredentialLease()!;
  const previousBinding = getOutboundCookieBinding(context.store.read()!.values);
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs);
  expect(refreshCredentials).toHaveBeenCalledOnce();
  context.store.writeLogin({ ...session, headerValues: { 'X-Cookie': 'external-cookie' } });
  expect(
    (
      await context.service.updateCredentials(lease, {
        headerValues: { 'X-Cookie': 'late-cookie' },
      })
    ).errorCode,
  ).toBe(AuthErrorCode.SessionChanged);
  expect((await context.service.expireSession(lease)).errorCode).toBe(AuthErrorCode.SessionChanged);
  renewal.resolve({ headerValues: { 'X-Cookie': 'stale-sdk-cookie' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(onCookieRefreshFailed).toHaveBeenCalledExactlyOnceWith(previousBinding);
  expect(context.store.read()?.values['X-Cookie']).toBe('external-cookie');
  expect(context.onHeadersCommitted).not.toHaveBeenCalled();
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
  context.service.dispose();
});

test('a skipped renewal withdraws the check for a cached Cookie after the login file is replaced', async () => {
  vi.useFakeTimers();
  const refreshCredentials = vi.fn();
  const context = setup({
    refreshCredentials,
    onCookieRefreshFailed: binding => invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Failed, binding),
  }, (values, options) => publishOutboundHeaderUserInfoCache(values, ['X-Cookie'], options));
  await context.service.login();
  expect(getOutboundCookieRefreshStatus()).toBe(OutboundCookieRefreshStatus.Confirmed);

  context.store.writeLogin({ ...session, headerValues: { 'X-Cookie': 'external-cookie' } });
  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs);

  expect(refreshCredentials).not.toHaveBeenCalled();
  expect(getOutboundCookieRefreshStatus()).toBe(OutboundCookieRefreshStatus.Failed);
  expect(getOutboundHeaderUserInfo(context.file)['X-Cookie']).toBe('synthetic-cookie');
  context.service.dispose();
});

test('queued expiry rechecks the file before deleting credentials replaced after the request', async () => {
  const context = setup();
  await context.service.login();
  const expiry = context.service.expireSession(context.service.captureCredentialLease()!);
  context.store.writeLogin({ account: 'bob', mtoken: 'bob-token' });
  expect((await expiry).errorCode).toBe(AuthErrorCode.SessionChanged);
  expect(context.store.read()?.profile.account).toBe('bob');
  expect(context.service.getState().expiredAvatarInitial).toBeNull();
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('a current verified expiry clears credentials and applies logout exactly once', async () => {
  const context = setup();
  await context.service.login();
  const lease = context.service.captureCredentialLease()!;
  expect((await context.service.expireSession(lease)).success).toBe(true);
  expect(context.store.read()).toBeNull();
  expect(context.service.getState()).toMatchObject({
    status: AuthStatus.SignedOut,
    profile: null,
    expiredAvatarInitial: 'A',
  });
  expect(context.onLogoutCommitted).toHaveBeenCalledTimes(1);
  expect((await context.service.expireSession(lease)).errorCode).toBe(AuthErrorCode.SessionChanged);
  expect(context.onLogoutCommitted).toHaveBeenCalledTimes(1);
});

test('an expired account keeps its avatar through canceled and failed sign-in until new credentials commit', async () => {
  const login = vi.fn<LoginSdkAdapter['login']>()
    .mockResolvedValueOnce({ status: 'canceled' })
    .mockRejectedValueOnce(new Error('Sign-in failed'))
    .mockResolvedValueOnce({ status: 'authenticated', session });
  const context = setup({ seedStore: seedLogin, login });
  await context.service.expireSession(context.service.captureCredentialLease()!);

  expect(await context.service.login()).toMatchObject({
    canceled: true,
    state: { expiredAvatarInitial: 'A' },
  });
  expect(await context.service.login()).toMatchObject({
    errorCode: AuthErrorCode.LoginFailed,
    state: { expiredAvatarInitial: 'A' },
  });
  expect(context.store.read()).toBeNull();

  expect(await context.service.login()).toMatchObject({
    success: true,
    state: { status: AuthStatus.SignedIn, expiredAvatarInitial: null },
  });
  expect(context.store.read()?.profile.account).toBe(session.account);
});

test('startup verification can report a confirmed expiry of the saved session', async () => {
  const context = setup({
    seedStore: seedLogin,
    restoreSession: async (): Promise<LoginSdkRestoreResult> => LOGIN_SDK_SESSION_EXPIRED,
  });

  await context.service.restoreSdkSession();

  expect(context.service.getState()).toMatchObject({ status: AuthStatus.SignedOut, expiredAvatarInitial: 'A' });
  expect(context.store.read()).toBeNull();
  expect(context.onLogoutCommitted).toHaveBeenCalledOnce();
});

const MTOKEN_EXPIRY_TEST_TIME = Date.parse('2026-12-16T00:00:00Z');

test.each([
  MTOKEN_EXPIRY_TEST_TIME,
  MTOKEN_EXPIRY_TEST_TIME / 1_000,
  '2026-12-16T08:00:00+08:00',
])('startup clears an expired imported mtoken before initializing dependent services (%s)', async mtokenExpiresAt => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const context = setup({
    available: false,
    seedStore: (store, file) => {
      fs.writeFileSync(file, JSON.stringify({ ...seedLogin(store).values, mtokenExpiresAt }));
    },
  });

  await context.service.prepareMtokenExpiryAtStartup();

  expect(context.store.read()).toBeNull();
  expect(context.service.getState()).toMatchObject({
    status: AuthStatus.SignedOut, operation: AuthOperation.Idle, expiredAvatarInitial: 'A',
  });
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('startup expiry lets the SDK clear its session without delaying the local credential check', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const sdkCleanup = Promise.withResolvers<void>();
  const logout = vi.fn(() => sdkCleanup.promise);
  const context = setup({
    logout,
    seedStore: (store, file) => {
      fs.writeFileSync(file, JSON.stringify({ ...seedLogin(store).values, mtokenExpiresAt: Date.now() }));
    },
  });

  await context.service.prepareMtokenExpiryAtStartup();
  expect(context.store.read()).toBeNull();
  expect(logout).toHaveBeenCalledOnce();
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();

  sdkCleanup.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(context.service.getState()).toMatchObject({ operation: AuthOperation.Idle, expiredAvatarInitial: 'A' });
});

test('an invalid calendar date in the imported deadline preserves legacy SDK verification', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const restoreSession = vi.fn(async () => true);
  const context = setup({
    restoreSession,
    seedStore: (store, file) => {
      fs.writeFileSync(file, JSON.stringify({
        ...seedLogin(store).values, mtokenExpiresAt: '2026-02-30T00:00:00Z',
      }));
    },
  });

  await context.service.prepareMtokenExpiryAtStartup();
  await context.service.restoreSdkSession();

  expect(restoreSession).toHaveBeenCalledOnce();
  expect(context.store.read()?.profile.account).toBe(session.account);
  expect(context.service.getState()).toMatchObject({ status: AuthStatus.SignedIn, expiredAvatarInitial: null });
});

test('a long mtoken lifetime expires on its deadline without an available SDK', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const lifetimeMs = 30 * 24 * 60 * 60_000;
  const context = setup({
    available: false,
    seedStore: store => store.writeLogin({ ...session, mtokenExpiresAt: MTOKEN_EXPIRY_TEST_TIME + lifetimeMs }),
  });
  const read = vi.spyOn(context.store, 'read');
  await context.service.prepareMtokenExpiryAtStartup();

  await vi.advanceTimersByTimeAsync(lifetimeMs - 1);
  expect(read).not.toHaveBeenCalled();
  expect(context.service.getState().profile?.account).toBe(session.account);
  await vi.advanceTimersByTimeAsync(1);

  expect(read).toHaveBeenCalledOnce();
  expect(context.store.read()).toBeNull();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
  expect(context.onLogoutCommitted).toHaveBeenCalledOnce();
});

test('system resume checks a saved mtoken deadline elapsed during sleep', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const context = setup({
    seedStore: store => store.writeLogin({ ...session, mtokenExpiresAt: MTOKEN_EXPIRY_TEST_TIME + 10_000 }),
  });
  const read = vi.spyOn(context.store, 'read');
  await context.service.prepareMtokenExpiryAtStartup();

  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME + 11_000);
  context.service.onSystemResume();
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);

  expect(context.service.getState().expiredAvatarInitial).toBe('A');
  expect(context.store.read()).toBeNull();
});

test('canceling a login after the saved mtoken deadline clears it before retrying SDK restoration', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const pendingRestore = Promise.withResolvers<LoginSdkRestoreResult>();
  const pendingLogin = Promise.withResolvers<LoginSdkResult>();
  const restoreSession = vi.fn(() => pendingRestore.promise);
  const context = setup({
    restoreSession,
    login: () => pendingLogin.promise,
    seedStore: store => store.writeLogin({ ...session, mtokenExpiresAt: Date.now() + 1_000 }),
  });
  await context.service.prepareMtokenExpiryAtStartup();
  const restoration = context.service.restoreSdkSession();
  const login = context.service.login();

  await vi.advanceTimersByTimeAsync(1_000);
  pendingLogin.resolve({ status: 'canceled' });
  await login;
  await vi.advanceTimersByTimeAsync(0);
  pendingRestore.resolve(false);
  await restoration;

  expect(restoreSession).toHaveBeenCalledOnce();
  expect(context.store.read()).toBeNull();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
});

test('Cookie updates retain the deadline and a rotated mtoken without a deadline expires only by SDK evidence', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const mtokenExpiresAt = MTOKEN_EXPIRY_TEST_TIME + 10_000;
  const context = setup({
    login: async () => ({ status: 'authenticated', session: { ...session, mtokenExpiresAt } }),
  });
  await context.service.login();
  expect(context.store.read()?.mtokenExpiresAt).toBe(mtokenExpiresAt);
  expect(JSON.stringify(context.service.getState())).not.toContain('mtokenExpiresAt');

  await context.service.updateCredentials(context.service.captureCredentialLease()!, {
    headerValues: { 'X-Cookie': 'updated' },
  });
  expect(context.store.read()?.mtokenExpiresAt).toBe(mtokenExpiresAt);
  await context.service.updateCredentials(context.service.captureCredentialLease()!, { mtoken: 'new-mtoken' });
  await vi.advanceTimersByTimeAsync(10_000);

  expect(context.store.read()?.values).not.toHaveProperty('mtokenExpiresAt');
  expect(context.store.read()?.mtoken).toBe('new-mtoken');
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('automatic renewal replaces the clock deadline together with the mtoken', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const renewalAt = MTOKEN_EXPIRY_TEST_TIME + LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs;
  const context = setup({
    login: async () => ({ status: 'authenticated', session: { ...session, mtokenExpiresAt: renewalAt + 1_000 } }),
    refreshCredentials: async () => ({
      mtoken: 'new-mtoken', mtokenExpiresAt: renewalAt + 2_000, headerValues: { 'X-Cookie': 'updated' },
    }),
  });
  await context.service.login();

  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs + 1_000);
  expect(context.store.read()).toMatchObject({ mtoken: 'new-mtoken', mtokenExpiresAt: renewalAt + 2_000 });
  expect(context.service.getState().expiredAvatarInitial).toBeNull();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(context.store.read()).toBeNull();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
});

test('Cookie renewal skips an elapsed mtoken deadline even when its timer fires first', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const renewalAt = MTOKEN_EXPIRY_TEST_TIME + LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs;
  const mtokenExpiresAt = renewalAt + 24 * 60 * 60_000;
  const refreshCredentials = vi.fn(async () => ({ headerValues: { 'X-Cookie': 'updated' } }));
  const context = setup({
    login: async () => ({ status: 'authenticated', session: { ...session, mtokenExpiresAt } }),
    refreshCredentials,
  });
  await context.service.login();

  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs - 1);
  vi.setSystemTime(mtokenExpiresAt + 1_000);
  await vi.advanceTimersByTimeAsync(2);

  expect(refreshCredentials).not.toHaveBeenCalled();
  expect(context.store.read()).toBeNull();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
});

test('the previous mtoken timer leaves a directly replaced login file alone', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const context = setup({
    seedStore: store => store.writeLogin({ ...session, mtokenExpiresAt: MTOKEN_EXPIRY_TEST_TIME + 1_000 }),
  });
  await context.service.prepareMtokenExpiryAtStartup();
  context.store.writeLogin({ ...session, mtokenExpiresAt: MTOKEN_EXPIRY_TEST_TIME + 10_000 });

  await vi.advanceTimersByTimeAsync(1_000);

  expect(context.store.read()?.mtokenExpiresAt).toBe(MTOKEN_EXPIRY_TEST_TIME + 10_000);
  expect(context.service.getState().expiredAvatarInitial).toBeNull();
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('a locked expired login file gets one delayed retry and is checked again on resume', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MTOKEN_EXPIRY_TEST_TIME);
  const context = setup({
    seedStore: store => store.writeLogin({ ...session, mtokenExpiresAt: MTOKEN_EXPIRY_TEST_TIME + 1_000 }),
    login: async () => ({ status: 'canceled' }),
  });
  const failToClear = () => { throw new Error('File locked'); };
  const clear = vi.spyOn(context.store, 'clear').mockImplementationOnce(failToClear).mockImplementationOnce(failToClear);
  await context.service.prepareMtokenExpiryAtStartup();

  await vi.advanceTimersByTimeAsync(1_000);
  expect(context.service.getState().errorCode).toBe(AuthErrorCode.StorageFailed);
  expect((await context.service.login()).canceled).toBe(true);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(clear).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(clear).toHaveBeenCalledTimes(2);
  expect(context.store.read()).not.toBeNull();

  context.service.onSystemResume();
  await vi.advanceTimersByTimeAsync(1);
  expect(clear).toHaveBeenCalledTimes(3);
  expect(context.store.read()).toBeNull();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
});

test('automatic Cookie renewal can report confirmed session expiry instead of scheduling another renewal', async () => {
  vi.useFakeTimers();
  const refreshCredentials = vi.fn(async (): Promise<LoginSdkRefreshResult> => LOGIN_SDK_SESSION_EXPIRED);
  const context = setup({ refreshCredentials });
  await context.service.login();

  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs * 2);

  expect(refreshCredentials).toHaveBeenCalledOnce();
  expect(context.service.getState()).toMatchObject({ status: AuthStatus.SignedOut, expiredAvatarInitial: 'A' });
  expect(context.store.read()).toBeNull();
  expect(context.onLogoutCommitted).toHaveBeenCalledOnce();
});

test('a credential removal failure after SDK expiry retries local cleanup without renewing again', async () => {
  vi.useFakeTimers();
  const refreshCredentials = vi.fn(async (): Promise<LoginSdkRefreshResult> => LOGIN_SDK_SESSION_EXPIRED);
  const onCookieRefreshFailed = vi.fn();
  const context = setup({ refreshCredentials, onCookieRefreshFailed });
  vi.spyOn(context.store, 'clear').mockImplementationOnce(() => { throw new Error('File locked'); });
  await context.service.login();

  await vi.advanceTimersByTimeAsync(LOGIN_STORAGE_CONFIG.cookieRefreshIntervalMs + 4_999);
  expect(refreshCredentials).toHaveBeenCalledOnce();
  expect(onCookieRefreshFailed).toHaveBeenCalledOnce();
  expect(context.service.getState().errorCode).toBe(AuthErrorCode.StorageFailed);
  expect(await context.service.updateCredentials(context.service.captureCredentialLease()!, {
    headerValues: { 'X-Cookie': 'replacement-cookie' },
  })).toMatchObject({ success: false, errorCode: AuthErrorCode.SessionChanged });
  expect(await context.service.retrySync()).toMatchObject({ success: false, errorCode: AuthErrorCode.SessionChanged });
  expect(context.store.read()?.cookie).toBe(session.headerValues?.['X-Cookie']);

  await vi.advanceTimersByTimeAsync(1);
  expect(refreshCredentials).toHaveBeenCalledOnce();
  expect(context.service.getState().expiredAvatarInitial).toBe('A');
  expect(context.store.read()).toBeNull();
});

test('sign-in from the expired avatar retries a failed logout catalog cleanup before committing credentials', async () => {
  const catalogFailure = new Error('Catalog cleanup failed');
  const waitForLogoutCatalog = vi.fn<() => Promise<void>>().mockRejectedValue(catalogFailure);
  const context = setup({ seedStore: seedLogin, waitForLogoutCatalog });
  context.onLogoutCommitted.mockRejectedValueOnce(catalogFailure).mockImplementationOnce(async () => {
    expect(context.store.read()).toBeNull();
    waitForLogoutCatalog.mockResolvedValue(undefined);
  });
  await context.service.expireSession(context.service.captureCredentialLease()!);

  expect(await context.service.login()).toMatchObject({
    success: true,
    state: { status: AuthStatus.SignedIn, expiredAvatarInitial: null },
  });
  expect(context.onLogoutCommitted).toHaveBeenCalledTimes(2);
  expect(context.store.read()?.profile.account).toBe(session.account);
});

test('late renewal and expiry cannot overwrite or remove manually replaced credentials', async () => {
  const context = setup();
  await context.service.login();
  const lease = context.service.captureCredentialLease()!;
  context.store.writeLogin({ account: 'bob', mtoken: 'bob-token' });
  expect((await context.service.updateCredentials(lease, { mtoken: 'late-token' })).errorCode).toBe(
    AuthErrorCode.SessionChanged,
  );
  expect((await context.service.expireSession(lease)).errorCode).toBe(AuthErrorCode.SessionChanged);
  expect(context.store.read()?.profile.account).toBe('bob');
});

test('an atomic write failure does not publish login or call the refresh hook', async () => {
  const context = setup();
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('write failed');
  });
  expect((await context.service.login()).errorCode).toBe(AuthErrorCode.StorageFailed);
  expect(context.store.read()).toBeNull();
  expect(context.service.getState().status).toBe(AuthStatus.SignedOut);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
  expect(fs.readdirSync(path.dirname(context.file))).toEqual([]);
});

test('invalid SDK credentials cannot clear an existing identity or write a derived JWT', async () => {
  const context = setup({ seedStore: seedLogin });
  for (const name of ['X-ACCESS-JWT', 'userName', 'avatarUrl', 'loginTime', 'cookieExpiresAt', 'mtokenExpiresAt']) {
    context.adapter.login = async () => ({
      status: 'authenticated',
      session: { ...session, headerValues: { [name]: 'forbidden-header-value' } },
    });
    expect((await context.service.login()).errorCode).toBe(AuthErrorCode.StorageFailed);
    expect(context.store.read()?.values.mtoken).toBe(session.mtoken);
    expect(context.service.getState().profile?.displayName).toBe('Alice');
  }
  expect(context.onLogoutCommitted).not.toHaveBeenCalled();
});

test('restoring a verified SDK session does not create a second model refresh', async () => {
  const verification = Promise.withResolvers<boolean>();
  const context = setup({ seedStore: seedLogin, restoreSession: () => verification.promise });
  const restoration = context.service.restoreSdkSession();

  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
  verification.resolve(true);
  await restoration;

  expect(context.service.getState().status).toBe(AuthStatus.SignedIn);
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
});

test('restoration publishes the latest committed Cookie for the verified account', async () => {
  const verification = Promise.withResolvers<boolean>();
  const publish = vi.fn();
  const context = setup({ seedStore: seedLogin, restoreSession: () => verification.promise }, publish);
  const restoration = context.service.restoreSdkSession();
  context.store.writeLogin({ ...session, headerValues: { 'X-Cookie': 'updated-during-restore' } });

  verification.resolve(true);
  await restoration;

  expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ 'X-Cookie': 'updated-during-restore' }));
  expect(context.onLoginCommitted).not.toHaveBeenCalled();
});

test('disposal prevents late SDK success from writing credentials', async () => {
  let complete!: (value: LoginSdkResult) => void;
  const context = setup({
    login: () =>
      new Promise(resolve => {
        complete = resolve;
      }),
  });
  const pending = context.service.login();
  context.service.dispose();
  complete({ status: 'authenticated', session });
  expect((await pending).success).toBe(false);
  expect(context.store.read()).toBeNull();
});

test('disposal aborts SDK restoration and releases SDK listeners only once', async () => {
  let signal!: AbortSignal;
  let complete!: (confirmed: boolean) => void;
  const dispose = vi.fn();
  const context = setup({
    seedStore: seedLogin,
    dispose,
    restoreSession: options => {
      signal = options.signal;
      return new Promise(resolve => {
        complete = resolve;
      });
    },
  });
  const restoration = context.service.restoreSdkSession();
  context.service.dispose();
  context.service.dispose();
  expect(signal.aborted).toBe(true);
  expect(dispose).toHaveBeenCalledTimes(1);
  complete(true);
  await restoration;
  expect(context.service.getState().status).toBe(AuthStatus.LocalCredentials);
});

test('a Cookie cache refresh failure preserves the file update and offers synchronization retry', async () => {
  const onCookieRefreshFailed = vi.fn();
  const context = setup({ onCookieRefreshFailed });
  await context.service.login();
  context.onHeadersCommitted.mockImplementationOnce(() => {
    throw new Error('cache error');
  });
  const result = await context.service.updateCredentials(
    context.service.captureCredentialLease()!,
    {
      headerValues: { 'X-Cookie': 'renewed-cookie' },
    },
  );
  expect(result.errorCode).toBe(AuthErrorCode.SyncFailed);
  expect(context.store.read()?.values['X-Cookie']).toBe('renewed-cookie');
  expect(onCookieRefreshFailed).toHaveBeenCalledOnce();
  expect(context.service.getState().syncStatus).toBe(AuthSyncStatus.Failed);
  expect((await context.service.retrySync()).success).toBe(true);
});
