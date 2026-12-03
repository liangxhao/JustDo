// @vitest-environment jsdom
import { ServiceDiagnosticAction, type ServiceDiagnosticResult, ServiceDiagnosticStatus } from '@shared/app/serviceDiagnostics';
import { OutboundCookieRefreshStatus, type OutboundHeaderPolicyView } from '@shared/network/network';
import { defaultCustomProxyConfig, ProxyMode } from '@shared/network/proxy';
import { EngineStartupOutcome, type EngineStartupProgress, EngineStartupStage } from '@shared/openclaw/engineStartupProgress';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, createRef, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import { appTranslations } from '@/services/i18n/appTranslations.mts';
import { settingsTranslations } from '@/services/i18n/settingsTranslations';

import { GeneralSettingsPage } from './GeneralSettingsPage';

const readiness = vi.hoisted(() => ({ startupProgress: undefined as EngineStartupProgress | undefined }));
vi.mock('@/app/shell/startup/routing/useEngineReadiness', () => ({
  useEngineReadiness: () => readiness,
}));
vi.mock('@/services/i18n', () => ({
  i18nService: {
    t: (key: string) => key.startsWith('engineStartup')
      ? appTranslations.en[key as keyof typeof appTranslations.en] ?? key
      : key.startsWith('serviceDiagnostics')
        ? settingsTranslations.en[key as keyof typeof settingsTranslations.en] ?? key
        : key,
    setLanguage: vi.fn(),
  },
}));
vi.mock('@/services/config', () => ({
  configService: { getConfig: () => ({ developerMode: false, controlUiEnabled: false }) },
}));
vi.mock('@/features/settings/updates/AppUpdateFrequencySetting', () => ({ default: () => null }));
vi.mock('./ProxySettingsSection', () => ({ ProxySettingsSection: () => null }));

afterEach(() => {
  cleanup();
  readiness.startupProgress = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Props = ComponentProps<typeof GeneralSettingsPage>;
const defaults: Props = {
  visible: true, language: 'zh', setLanguage: vi.fn(), autoLaunch: false,
  isUpdatingAutoLaunch: false, setIsUpdatingAutoLaunch: vi.fn(), setAutoLaunchState: vi.fn(),
  setError: vi.fn(), preventSleep: false, isUpdatingPreventSleep: false,
  setIsUpdatingPreventSleep: vi.fn(), setPreventSleepState: vi.fn(),
  developerModeAvailable: true,
  controlUiEnabled: false, setControlUiEnabled: vi.fn(),
  proxyMode: ProxyMode.DIRECT, handleProxyModeChange: vi.fn(), customProxy: defaultCustomProxyConfig,
  handleCustomProxyChange: vi.fn(), isSaving: false,
  openClawGatewayPortInputRef: createRef<HTMLInputElement>(), openClawGatewayPortInput: '18789',
  openClawGatewayPortEditing: false, setOpenClawGatewayPortEditing: vi.fn(),
  setOpenClawGatewayPortError: vi.fn(), setOpenClawGatewayPortInput: vi.fn(),
  openClawGatewayPortValidation: { valid: true, port: 18789, usesEphemeralRange: false },
  handleSaveOpenClawGatewayPort: vi.fn(), cancelOpenClawGatewayPortEditing: vi.fn(),
  openClawGatewayPortValidationError: null, openClawGatewayPortSaving: false,
  handleRestartOpenClawGateway: vi.fn(), isRestartingOpenClawGateway: false,
  openClawGatewayPortError: null, openClawGatewayPortRestartRequired: false,
};

function Draft({ initialEnabled = false, ...props }: Partial<Props> & { initialEnabled?: boolean }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  return <GeneralSettingsPage {...defaults} controlUiEnabled={enabled} setControlUiEnabled={setEnabled} {...props} />;
}

test('hides developer settings until revealed', () => {
  render(<Draft developerModeAvailable={false} />);
  expect(screen.queryByRole('region', { name: 'developerMode' })).toBeNull();
  expect(screen.queryByRole('switch', { name: 'controlUiTitle' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'outboundHeaderPolicyView' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open diagnostics' })).toBeNull();
});

test('groups developer controls without a developer mode switch', () => {
  render(<Draft />);
  const developerSettings = within(screen.getByRole('region', { name: 'developerMode' }));
  expect(developerSettings.getByRole('switch', { name: 'controlUiTitle' })).toBeTruthy();
  expect(developerSettings.getByText('openclawGatewayPortTitle')).toBeTruthy();
  expect(developerSettings.queryByRole('switch', { name: 'developerMode' })).toBeNull();
});

test('opens one diagnostics dialog and preserves independent operation results when it is closed and reopened', async () => {
  let finishJwt: (result: ServiceDiagnosticResult) => void = () => {};
  const jwt = new Promise<ServiceDiagnosticResult>(resolve => { finishJwt = resolve; });
  const unconfirmedReport = {
    status: ServiceDiagnosticStatus.Unconfirmed, reason: 'response-not-acknowledged', httpStatus: 200,
  };
  const run = vi.fn(async (action: ServiceDiagnosticAction): Promise<ServiceDiagnosticResult> => {
    if (action === ServiceDiagnosticAction.Jwt) return jwt;
    if (action === ServiceDiagnosticAction.LiteLlm) return { status: ServiceDiagnosticStatus.Reachable, httpStatus: 401 };
    return unconfirmedReport;
  });
  const writeText = vi.fn(async (_value: string) => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('electron', { serviceDiagnostics: { run } });
  render(<Draft />);

  const launcher = screen.getByRole('button', { name: 'Open diagnostics' });
  expect(screen.queryByRole('button', { name: 'Test exchange' })).toBeNull();
  fireEvent.click(launcher);
  const dialog = within(screen.getByRole('dialog', { name: 'Service diagnostics' }));
  expect(run).not.toHaveBeenCalled();

  const testJwt = dialog.getByRole('button', { name: 'Test exchange' });
  fireEvent.click(testJwt);
  expect(testJwt.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(testJwt);
  fireEvent.click(dialog.getByRole('button', { name: 'Test connectivity' }));
  expect(run.mock.calls).toEqual([[ServiceDiagnosticAction.Jwt], [ServiceDiagnosticAction.LiteLlm]]);
  await dialog.findByText('JWT authorization was not checked.');
  expect(dialog.getByText('HTTP 401')).toBeTruthy();

  fireEvent.keyDown(testJwt, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Service diagnostics' })).toBeNull();
  const jwtResult = {
    status: ServiceDiagnosticStatus.Failed, reason: 'credential-invalid', credentialCode: 'issued-in-future',
    issuedAheadSeconds: 47, clockSkewLimitSeconds: 30, accessToken: 'private-token',
  };
  await act(async () => { finishJwt(jwtResult); });

  fireEvent.click(launcher);
  const reopened = within(screen.getByRole('dialog', { name: 'Service diagnostics' }));
  expect(reopened.getByText(/47 seconds ahead.*30 seconds/)).toBeTruthy();
  expect(reopened.getByText('Response received')).toBeTruthy();
  const reportNow = reopened.getByRole('button', { name: 'Report now' });
  fireEvent.click(reportNow);
  expect(await reopened.findByText('Result unconfirmed')).toBeTruthy();
  expect(reopened.getByText('The server did not confirm the report.')).toBeTruthy();
  expect(reopened.queryByText('Report confirmed')).toBeNull();
  expect(run.mock.lastCall).toEqual([ServiceDiagnosticAction.Activity]);
  run.mockResolvedValueOnce({ status: ServiceDiagnosticStatus.Success, httpStatus: 200 });
  fireEvent.click(reportNow);
  expect(await reopened.findByText('Report confirmed')).toBeTruthy();

  await act(async () => fireEvent.click(reopened.getByRole('button', { name: 'Copy diagnostics' })));
  const copied = writeText.mock.calls[0][0];
  expect(copied.split('\n').map(line => JSON.parse(line))).toEqual([
    expect.objectContaining({ action: ServiceDiagnosticAction.Jwt, credentialCode: 'issued-in-future' }),
    expect.objectContaining({ action: ServiceDiagnosticAction.LiteLlm, httpStatus: 401 }),
    expect.objectContaining({ action: ServiceDiagnosticAction.Activity, status: ServiceDiagnosticStatus.Success, httpStatus: 200 }),
  ]);
  expect(copied).not.toContain('private-token');

  const retry = Promise.withResolvers<ServiceDiagnosticResult>();
  run.mockReturnValueOnce(retry.promise);
  fireEvent.click(reopened.getByRole('button', { name: 'Test exchange' }));
  await act(async () => fireEvent.click(reopened.getByRole('button', { name: 'Copy diagnostics' })));
  expect(writeText.mock.lastCall?.[0].split('\n').map(line => JSON.parse(line).action)).toEqual([
    ServiceDiagnosticAction.LiteLlm, ServiceDiagnosticAction.Activity,
  ]);
  await act(async () => { retry.resolve({ status: ServiceDiagnosticStatus.Success }); });
});

test('hiding the retained settings page removes the diagnostic dialog and releases keyboard focus', () => {
  const { rerender } = render(<Draft />);
  fireEvent.click(screen.getByRole('button', { name: 'Open diagnostics' }));
  expect(screen.getByRole('dialog', { name: 'Service diagnostics' })).toBeTruthy();
  expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(false);

  rerender(<Draft visible={false} />);

  expect(screen.queryByRole('dialog', { name: 'Service diagnostics' })).toBeNull();
  expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(true);

  rerender(<Draft />);
  expect(screen.getByRole('button', { name: 'Open diagnostics' })).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: 'Service diagnostics' })).toBeNull();
});

test('the diagnostics dialog does not take Tab away from an approval dialog', () => {
  const approveKeyDown = vi.fn();
  render(<>
    <Draft />
    <div role="alertdialog" aria-modal="true" onKeyDown={approveKeyDown}>
      <button type="button">Deny execution</button>
    </div>
  </>);
  fireEvent.click(screen.getByRole('button', { name: 'Open diagnostics' }));
  const deny = screen.getByRole('button', { name: 'Deny execution' });
  deny.focus();

  fireEvent.keyDown(deny, { key: 'Tab' });

  expect(approveKeyDown).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(deny);
});

test('shows startup details only in the revealed developer section and preserves measured timings', () => {
  vi.useFakeTimers();
  const startedAt = Date.now() - 5500;
  const pluginStartedAt = startedAt + 2000;
  const startup: EngineStartupProgress = {
    attemptId: 1,
    startedAt,
    steps: [
      { stage: EngineStartupStage.PreparingRuntime, startedAt, finishedAt: pluginStartedAt },
      { stage: EngineStartupStage.LoadingPlugins, startedAt: pluginStartedAt },
    ],
  };
  readiness.startupProgress = startup;
  const view = render(<Draft developerModeAvailable={false} />);
  expect(screen.queryByRole('button', { name: 'Startup details' })).toBeNull();

  view.rerender(<Draft />);
  const developerSettings = within(screen.getByRole('region', { name: 'developerMode' }));
  fireEvent.click(developerSettings.getByRole('button', { name: 'Startup details' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Startup details' }));
  const [finished, active] = dialog.getAllByRole('listitem');
  expect(dialog.getByText('Total time 5.5 s')).toBeTruthy();
  expect(finished.textContent).toContain('2 s');
  expect(active.getAttribute('aria-current')).toBe('step');
  expect(active.textContent).toContain('3.5 s');
  act(() => vi.advanceTimersByTime(1000));
  expect(dialog.getByText('Total time 6.5 s')).toBeTruthy();
  expect(active.textContent).toContain('4.5 s');

  const finishedAt = Date.now();
  readiness.startupProgress = {
    ...startup, finishedAt, outcome: EngineStartupOutcome.Ready,
    steps: startup.steps.map(step => ({ ...step, finishedAt: step.finishedAt ?? finishedAt })),
  };
  view.rerender(<Draft />);
  act(() => vi.advanceTimersByTime(4000));
  expect(dialog.getByText('Total time 6.5 s')).toBeTruthy();
  expect(active.textContent).toContain('4.5 s');
  expect(active.hasAttribute('aria-current')).toBe(false);
  fireEvent.click(dialog.getByRole('button', { name: 'windowClose' }));
  fireEvent.click(developerSettings.getByRole('button', { name: 'Startup details' }));
  expect(screen.getByText('Total time 6.5 s')).toBeTruthy();
  view.rerender(<Draft developerModeAvailable={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Startup details' })).toBeNull();
});

test('reads the current outbound header policy each time its developer dialog opens', async () => {
  const getOutboundHeaderPolicy = vi.fn()
    .mockResolvedValueOnce({
      enabled: true,
      targets: [
        {
          url: 'https://internal.example/v1/',
          headers: [
            { name: 'X-Token', sourceField: null, value: 'fixed-fixture' },
            { name: 'X-Tenant', sourceField: 'tenant$&id', value: 'runtime-fixture' },
            { name: 'X-Empty', sourceField: 'empty', value: '' },
            { name: 'X-Invalid', sourceField: 'invalid', value: null },
          ],
        },
        {
          url: 'https://internal.example/v2/',
          headers: [{ name: 'X-Version', sourceField: 'version', value: 'v2' }],
        },
      ],
    })
    .mockResolvedValueOnce({ enabled: false, targets: [] });
  vi.stubGlobal('electron', { api: {
    getOutboundHeaderPolicy, onOutboundHeaderPolicyChanged: () => () => {},
  } });
  render(<Draft />);
  const button = screen.getByRole('button', { name: 'outboundHeaderPolicyView' });
  expect(getOutboundHeaderPolicy).not.toHaveBeenCalled();

  fireEvent.click(button);
  const dialog = within(screen.getByRole('dialog', { name: 'outboundHeaderPolicyTitle' }));
  expect(await dialog.findByText('https://internal.example/v1/')).toBeTruthy();
  const table = within(dialog.getByRole('table'));
  expect(table.getByRole('rowgroup', { name: 'https://internal.example/v1/' })).toBeTruthy();
  const secondTarget = within(table.getByRole('rowgroup', { name: 'https://internal.example/v2/' }));
  expect(secondTarget.getByRole('rowheader', { name: 'X-Version' })).toBeTruthy();
  expect(table.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
    'outboundHeaderPolicyHeaderName',
    'outboundHeaderPolicyHeaderValue',
    'outboundHeaderPolicyHeaderSource',
    'outboundHeaderPolicyHeaderState',
  ]);
  expect(dialog.getByText('X-Token')).toBeTruthy();
  expect(dialog.getByText('outboundHeaderPolicyFixedValue')).toBeTruthy();
  expect(dialog.getByText('fixed-fixture')).toBeTruthy();
  expect(dialog.getByText('tenant$&id')).toBeTruthy();
  expect(dialog.getByText('runtime-fixture')).toBeTruthy();
  const emptyRow = within(dialog.getByRole('row', { name: /X-Empty/ }));
  const skippedRow = within(dialog.getByRole('row', { name: /X-Invalid/ }));
  expect(emptyRow.getAllByRole('cell')[0].textContent).toBe('');
  expect(emptyRow.getByRole('img', { name: 'outboundHeaderPolicyInjected' })).toBeTruthy();
  expect(skippedRow.getAllByRole('cell')[0].textContent).toBe('');
  expect(skippedRow.getByRole('img', { name: 'outboundHeaderPolicyNotInjected' })).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'close' }));
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(button);
  expect(await screen.findByText('outboundHeaderPolicyDisabled')).toBeTruthy();
  expect(screen.queryByText('https://internal.example/v1/')).toBeNull();
  expect(getOutboundHeaderPolicy).toHaveBeenCalledTimes(2);
});

test('removes the Cookie check in an open policy dialog when refresh fails', async () => {
  const policy = (cookieRefreshStatus: OutboundCookieRefreshStatus): OutboundHeaderPolicyView => ({
    enabled: true,
    targets: [{
      url: 'https://internal.example/v1/',
      headers: [{ name: 'Cookie', sourceField: 'X-Cookie', value: 'session=fixture', cookieRefreshStatus }],
    }],
  });
  const previous = Promise.withResolvers<OutboundHeaderPolicyView>();
  const getOutboundHeaderPolicy = vi.fn()
    .mockResolvedValueOnce(policy(OutboundCookieRefreshStatus.Confirmed))
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce(policy(OutboundCookieRefreshStatus.Failed))
    .mockResolvedValueOnce(policy(OutboundCookieRefreshStatus.Confirmed));
  const unsubscribe = vi.fn();
  const onOutboundHeaderPolicyChanged = vi.fn((_listener: () => void) => unsubscribe);
  vi.stubGlobal('electron', { api: { getOutboundHeaderPolicy, onOutboundHeaderPolicyChanged } });
  render(<Draft />);
  fireEvent.click(screen.getByRole('button', { name: 'outboundHeaderPolicyView' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByRole('img', { name: 'outboundHeaderPolicyCookieConfirmed' })).toBeTruthy();

  const [notify] = onOutboundHeaderPolicyChanged.mock.calls[0];
  act(notify);
  expect(dialog.queryByRole('img', { name: 'outboundHeaderPolicyCookieConfirmed' })).toBeNull();
  act(notify);
  const failed = await dialog.findByRole('img', { name: 'outboundHeaderPolicyCookieRefreshFailed' });
  expect(failed.textContent).toBe('');
  expect(failed.getAttribute('title')).toBe('outboundHeaderPolicyCookieRefreshFailedCached');
  await act(async () => { previous.resolve(policy(OutboundCookieRefreshStatus.Confirmed)); });
  expect(dialog.queryByRole('img', { name: 'outboundHeaderPolicyCookieConfirmed' })).toBeNull();
  expect(dialog.getByText('session=fixture')).toBeTruthy();

  act(notify);
  expect(await dialog.findByRole('img', { name: 'outboundHeaderPolicyCookieConfirmed' })).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'close' }));
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('toggles the controlled Control UI preference without saving it', () => {
  render(<Draft />);
  const toggle = screen.getByRole('switch', { name: 'controlUiTitle' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText('controlUiDescription')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'openChatWeb' })).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('button', { name: 'openChatWeb' })).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.queryByRole('button', { name: 'openChatWeb' })).toBeNull();
});

test('disables Control UI changes while settings are saving', () => {
  render(<Draft initialEnabled isSaving />);
  const toggle = screen.getByRole('switch', { name: 'controlUiTitle' }) as HTMLButtonElement;
  expect(toggle.disabled).toBe(true);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
});

test('preserves the draft when developer mode is hidden and shown again', () => {
  const view = render(<Draft />);
  fireEvent.click(screen.getByRole('switch', { name: 'controlUiTitle' }));
  view.rerender(<Draft developerModeAvailable={false} />);
  expect(screen.queryByRole('switch', { name: 'controlUiTitle' })).toBeNull();
  view.rerender(<Draft developerModeAvailable />);
  expect(screen.getByRole('switch', { name: 'controlUiTitle' }).getAttribute('aria-checked')).toBe('true');
});
