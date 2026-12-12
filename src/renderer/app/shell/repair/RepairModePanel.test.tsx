// @vitest-environment jsdom
import {
  RepairFindingCode,
  RepairMode,
  RepairPhase,
  RepairScanStep,
  type RepairStatus,
} from '@shared/app/repairMode';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import RepairDiagnosticsCard from '@/features/settings/repair/RepairDiagnosticsCard';
import { repairModeTranslations } from '@/services/i18n/repairModeTranslations';

import RepairModeDialogHost from './RepairModeDialogHost';
import RepairModePanel from './RepairModePanel';

vi.mock('@/services/i18n', async () => {
  const { repairModeTranslations } = await import('@/services/i18n/repairModeTranslations');
  return {
    i18nService: {
      getLanguage: () => 'zh',
      subscribe: () => () => {},
      t: (key: keyof typeof repairModeTranslations.zh) => repairModeTranslations.zh[key],
    },
  };
});

const copy = repairModeTranslations.zh;

function createBridge() {
  const status = (phase: RepairPhase, details: Partial<RepairStatus> = {}): RepairStatus => ({
    language: 'zh', phase, findings: [], ...details,
  });
  let receive = (_status: RepairStatus) => {};
  const api = {
    getStatus: vi.fn(async () => status(RepairPhase.Idle)),
    onStatus: vi.fn((listener: typeof receive) => {
      receive = listener;
      return () => { receive = () => {}; };
    }),
    onOpenDiagnostics: vi.fn(() => () => {}),
    scan: vi.fn(async () => status(RepairPhase.Findings)),
    apply: vi.fn(async (_planId: string) => status(RepairPhase.WaitingForExit)),
    copyReport: vi.fn(async () => true),
    startApplication: vi.fn(async () => true),
  };
  return { api, status, emit: (next: RepairStatus) => receive(next) };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('repair mode', () => {
  it('scans from Settings and shows the cause before sending the current one-click plan', async () => {
    const { api, status, emit } = createBridge();
    let finishScan!: (value: RepairStatus) => void;
    const scanning = status(RepairPhase.Scanning, { step: RepairScanStep.Configuration });
    api.scan.mockReturnValueOnce(new Promise(resolve => { finishScan = resolve; }));
    vi.stubGlobal('electron', { repairMode: api });
    render(
      <StrictMode>
        <RepairDiagnosticsCard />
        <RepairModeDialogHost />
      </StrictMode>,
    );
    fireEvent.click(screen.getByRole('button', { name: copy.repairModeBegin }));
    await waitFor(() => expect(api.scan).toHaveBeenCalledOnce());
    expect(api.getStatus).not.toHaveBeenCalled();
    const dialog = document.querySelector('dialog')!;
    // jsdom lacks the modal top-layer methods on some supported versions.
    if (!dialog.open) dialog.setAttribute('open', '');

    await act(async () => emit(scanning));
    const panel = within(dialog);
    const steps = within(panel.getByRole('list'));
    expect(steps.getByText(copy.repairModeConfiguration).closest('li')?.getAttribute('aria-current'))
      .toBe('step');
    expect(panel.getByText(copy.repairModeScanning)).toBeTruthy();
    expect(panel.queryByRole('button', { name: copy.repairModeApply })).toBeNull();

    await act(async () => {
      emit(status(RepairPhase.Findings, {
        planId: 'current-plan',
        findings: [{ automatic: true, code: RepairFindingCode.ConfigLegacyBinding }],
      }));
      finishScan(scanning);
    });
    const cause = panel.getByText(copy.repairFinding_configLegacyBinding_description);
    const fix = panel.getByRole('button', { name: copy.repairModeApply });
    expect(cause.compareDocumentPosition(fix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.getByText(copy.repairModeApplyImpact)).toBeTruthy();

    fireEvent.click(fix);
    expect(api.apply).toHaveBeenCalledExactlyOnceWith('current-plan');
    expect(await panel.findByText(copy.repairModeWaitingForExit)).toBeTruthy();
    expect(panel.queryByRole('button', { name: copy.repairModeApply })).toBeNull();
  });

  it('lets the user postpone a successful local repair and reopen when ready', async () => {
    const { api, status } = createBridge();
    api.getStatus.mockResolvedValue(status(RepairPhase.Complete, {
      repaired: [RepairFindingCode.ConfigLegacyBinding],
    }));
    vi.useFakeTimers();
    render(<RepairModePanel api={api} mode={RepairMode.Maintenance} language="en" />);
    await act(async () => {});
    expect(screen.getByText(copy.repairModeComplete)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.repairModePostpone }));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.startApplication).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: copy.repairModeRestart }));
    expect(api.startApplication).toHaveBeenCalledOnce();
    await act(async () => {});
    expect(screen.getByText(copy.repairModeRestarting)).toBeTruthy();
  });

  it('keeps partial results open for copying and restarts only after a full local success', async () => {
    const { api, status, emit } = createBridge();
    api.getStatus.mockResolvedValue(status(RepairPhase.Complete, {
      repaired: [RepairFindingCode.ConfigLegacyBinding],
      findings: [{ automatic: false, code: RepairFindingCode.ProductDatabaseCorrupt }],
    }));
    vi.useFakeTimers();
    render(<RepairModePanel api={api} mode={RepairMode.Maintenance} language="zh" />);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText(copy.repairModePartial)).toBeTruthy();
    expect(screen.getByText(copy.repairFinding_productDatabaseCorrupt_description)).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.repairModeRestartWithFindings })).toBeTruthy();
    expect(api.startApplication).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: copy.repairModeCopyReport }));
    await act(async () => {});
    expect(screen.getByText(copy.repairModeReportCopied)).toBeTruthy();

    await act(async () => emit(status(RepairPhase.Complete, {
      repaired: [RepairFindingCode.ConfigLegacyBinding],
    })));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.startApplication).toHaveBeenCalledOnce();
  });

  it('keeps Open app unavailable while an interrupted repair requires recovery', async () => {
    const { api, status } = createBridge();
    api.getStatus.mockResolvedValue(status(RepairPhase.Blocked, {
      findings: [{ automatic: false, code: RepairFindingCode.RepairInterrupted }],
    }));
    render(<RepairModePanel api={api} mode={RepairMode.Maintenance} language="zh" />);
    expect(await screen.findByText(copy.repairFinding_repairInterrupted_title)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /打开应用/ })).toBeNull();
    expect(screen.getByRole('button', { name: copy.repairModeRescan })).toBeTruthy();
  });

  it('offers another scan when reopening is refused after local verification', async () => {
    const { api, status } = createBridge();
    api.getStatus.mockResolvedValue(status(RepairPhase.Complete, {
      repaired: [RepairFindingCode.ConfigLegacyBinding],
    }));
    api.startApplication.mockResolvedValue(false);
    render(<RepairModePanel api={api} mode={RepairMode.Maintenance} language="zh" />);

    fireEvent.click(await screen.findByRole('button', { name: copy.repairModeRestart }));
    expect(await screen.findByText(copy.repairModeRestartFailed)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: copy.repairModeRescan }));
    expect(api.scan).toHaveBeenCalledOnce();
  });
});
