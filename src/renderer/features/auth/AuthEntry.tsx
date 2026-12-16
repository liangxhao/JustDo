import './AuthEntry.css';

import { ArrowRightEndOnRectangleIcon, ArrowRightStartOnRectangleIcon, UserIcon } from '@heroicons/react/24/outline';
import { AuthErrorCode, AuthLoginPhase, AuthOperation, AuthStatus, AuthSyncStatus } from '@shared/app/auth';
import { getAuthAvatarInitial } from '@shared/app/authAvatar';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';

import { useAuth } from './useAuth';

const ERROR_KEYS: Record<AuthErrorCode, string> = {
  [AuthErrorCode.SdkUnavailable]: 'authSdkUnavailable',
  [AuthErrorCode.LoginFailed]: 'authLoginFailed',
  [AuthErrorCode.StorageFailed]: 'authStorageFailed',
  [AuthErrorCode.SyncFailed]: 'authSyncFailed',
  [AuthErrorCode.ModelAuthDeviceUnavailable]: 'builtinModelRefreshDeviceUnavailable',
  [AuthErrorCode.ModelAuthRejected]: 'builtinModelRefreshExchangeHttpError',
  [AuthErrorCode.LogoutFailed]: 'authLogoutFailed',
  [AuthErrorCode.SessionChanged]: 'authSessionChanged',
  [AuthErrorCode.Unavailable]: 'authUnavailable',
};

export default function AuthEntry({ compact = false }: { compact?: boolean }) {
  const { state, loading, errorCode, login, logout, retrySync } = useAuth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [menuPosition, setMenuPosition] = useState({ left: 0, top: 0 });
  const busy = loading || state.operation !== AuthOperation.Idle;
  const hasAccount = state.status !== AuthStatus.SignedOut;
  const expired = state.expiredAvatarInitial !== null;
  const expiryPrompt = expired ? i18nService.t('authSessionExpired') : undefined;
  const syncFailed = state.syncStatus === AuthSyncStatus.Failed;
  const hasMenu = !expired && (hasAccount || syncFailed);
  const menuOpen = hasMenu && open;
  const signingOut = state.operation === AuthOperation.Logout;
  const loginPhase = state.status === AuthStatus.SignedIn ? null : state.loginPhase;
  const accountPendingLabel = loading
    ? i18nService.t('authLoading')
    : signingOut
      ? i18nService.t('authSigningOut')
      : null;
  const completingLogin = loginPhase === AuthLoginPhase.Completing;
  const showSpinner = !expired && (Boolean(accountPendingLabel) || completingLogin);
  const progressMessage = accountPendingLabel ?? (loginPhase
    ? i18nService.t(completingLogin ? 'authSigningIn' : 'authAwaitingLogin')
    : undefined);
  const showLoginText = compact && !expired && !hasMenu && !showSpinner;
  const accountName = state.profile?.displayName.trim() || state.profile?.account.trim() || '';
  const entryLabel = i18nService.t(hasMenu ? 'authAccountMenu' : 'authLogin');
  const label = accountPendingLabel ?? expiryPrompt ?? (accountName || entryLabel);
  const accessibleLabel = (expired ? progressMessage ?? expiryPrompt : accountPendingLabel) ?? entryLabel;
  const initial = state.expiredAvatarInitial ?? getAuthAvatarInitial(accountName);
  const subtitle = state.syncStatus === AuthSyncStatus.Pending
    ? 'authSyncPending'
    : state.status === AuthStatus.LocalCredentials
      ? 'authLocalCredentials'
      : 'authSignedIn';

  useEffect(() => {
    if (!open) return;
    if (!hasMenu) {
      setOpen(false);
      if (document.activeElement === document.body) button.current?.focus();
      return;
    }
    const clickOutside = (event: MouseEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('mousedown', clickOutside);
    document.addEventListener('keydown', keydown);
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    return () => {
      document.removeEventListener('mousedown', clickOutside);
      document.removeEventListener('keydown', keydown);
    };
  }, [hasMenu, open]);

  useEffect(() => {
    if (!menuOpen || !compact) return;
    const updatePosition = () => {
      const avatar = button.current?.getBoundingClientRect();
      if (!avatar) return;
      const menuWidth = menu.current?.offsetWidth || 208;
      const menuHeight = menu.current?.offsetHeight || 128;
      setMenuPosition({
        left: Math.max(8, Math.min(avatar.right + 10, window.innerWidth - menuWidth - 8)),
        top: Math.max(8, Math.min(avatar.bottom - menuHeight, window.innerHeight - menuHeight - 8)),
      });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    document.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      document.removeEventListener('scroll', updatePosition, true);
    };
  }, [menuOpen, compact, busy, errorCode, hasAccount, state.syncStatus]);

  const runAccountAction = async (action: typeof login, closeMenu = true) => {
    if (closeMenu) setOpen(false);
    const warning = await action();
    if (warning) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: { message: i18nService.t(ERROR_KEYS[warning]), tone: 'warning' },
      }));
    }
  };

  const handleEntryClick = () => {
    if (busy) return;
    if (hasMenu) setOpen(value => !value);
    else void runAccountAction(login);
  };

  const panel = menuOpen ? (
    <div
      id={menuId}
      ref={menu}
      role="region"
      aria-label={i18nService.t('authAccountMenu')}
      className={`non-draggable z-[60] w-max min-w-52 max-w-[calc(100vw-1rem)] rounded-xl border border-border-subtle bg-surface p-2 shadow-lg ${compact ? 'fixed' : 'absolute bottom-full left-0 mb-2'}`}
      style={compact ? menuPosition : undefined}
    >
      {state.profile && (
        <div className="border-b border-border-subtle px-2 pb-2 mb-1">
          <p className="truncate text-sm font-medium text-foreground">
            {state.profile.displayName}
          </p>
          <p className="truncate text-xs text-secondary">{state.profile.account}</p>
        </div>
      )}
      {busy && (
        <p
          role="status"
          className="overflow-x-auto whitespace-nowrap px-2 py-2 text-xs text-secondary"
        >
          {progressMessage ?? i18nService.t(subtitle)}
        </p>
      )}
      {(errorCode || syncFailed) && (
        <p
          role="alert"
          className="overflow-x-auto whitespace-nowrap px-2 py-2 text-xs text-red-600 dark:text-red-400"
        >
          {i18nService.t(ERROR_KEYS[errorCode ?? AuthErrorCode.SyncFailed])}
        </p>
      )}
      {syncFailed && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void runAccountAction(retrySync, false)}
          className="w-full rounded-lg px-2 py-2 text-left text-sm text-secondary hover:bg-surface-raised disabled:opacity-50"
        >
          {i18nService.t('authRetrySync')}
        </button>
      )}
      {state.status !== AuthStatus.SignedIn && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void runAccountAction(login)}
          className="w-full rounded-lg px-2 py-2 text-left text-sm text-secondary hover:bg-surface-raised disabled:opacity-50"
        >
          {i18nService.t('authLogin')}
        </button>
      )}
      {hasAccount && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void runAccountAction(logout)}
          className="w-full rounded-lg px-2 py-2 text-left text-sm text-secondary hover:bg-surface-raised disabled:opacity-50"
        >
          {i18nService.t('authLogout')}
        </button>
      )}
    </div>
  ) : null;

  return (
    <div ref={root} className={`non-draggable relative min-w-0 ${compact ? 'shrink-0' : 'flex-1'}`}>
      <button
        ref={button}
        type="button"
        className={`auth-entry-button flex min-w-0 items-center text-secondary transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${compact ? 'h-9 w-9 justify-center rounded-xl' : 'w-full gap-2 rounded-lg px-2 py-2 text-left'}`}
        data-login-phase={loginPhase ?? undefined}
        data-expired={expired || undefined}
        disabled={busy && !expired}
        aria-disabled={busy && expired ? true : undefined}
        aria-busy={progressMessage ? true : undefined}
        aria-label={accessibleLabel}
        aria-expanded={hasMenu ? menuOpen : undefined}
        aria-controls={menuOpen ? menuId : undefined}
        title={expired ? undefined : progressMessage ?? (hasAccount ? `${label} · ${i18nService.t(subtitle)}` : label)}
        onClick={handleEntryClick}
      >
        {showSpinner ? (
          <span
            aria-hidden="true"
            className={`relative grid shrink-0 place-items-center ${signingOut ? 'h-6 w-6' : 'h-4 w-4'}`}
          >
            <span className="auth-entry-button__spinner" />
            {signingOut && <ArrowRightStartOnRectangleIcon className="h-3 w-3 text-primary" />}
          </span>
        ) : hasAccount || expired ? (
          <span
            aria-hidden="true"
            className={`auth-entry-button__avatar inline-flex shrink-0 items-center justify-center rounded-full font-semibold leading-none ${compact ? 'h-6 w-6 text-xs' : 'h-7 w-7 text-sm'}`}
          >
            {initial || <UserIcon className="h-3.5 w-3.5" />}
            {expired && <span className="auth-entry-button__expiry-mark">!</span>}
          </span>
        ) : !showLoginText ? (
          <ArrowRightEndOnRectangleIcon aria-hidden="true" className="h-7 w-7 shrink-0" />
        ) : null}
        <span className={compact && (hasMenu || showSpinner || expired) ? 'sr-only' : 'min-w-0'}>
          <span
            className={`block truncate ${showLoginText ? 'text-xs font-normal leading-4' : 'text-sm font-medium'}`}
            title={expired ? undefined : label}
          >
            {label}
          </span>
          {!accountPendingLabel && (hasAccount || progressMessage) && (
            <span className={compact ? 'sr-only' : 'block truncate text-xs text-secondary'}>
              {progressMessage ?? i18nService.t(subtitle)}
            </span>
          )}
        </span>
      </button>
      {!busy && expiryPrompt && (
        <span
          role="tooltip"
          className={`auth-entry-expiry-tooltip z-[100] rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs text-foreground shadow-xl ${compact ? 'auth-entry-expiry-tooltip--rail' : ''}`}
        >
          {expiryPrompt}
        </span>
      )}
      <span role="status" className="sr-only">
        {progressMessage}
      </span>
      {panel && (compact ? createPortal(panel, document.body) : panel)}
    </div>
  );
}
