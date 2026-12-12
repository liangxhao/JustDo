import {
  type RepairModeApi,
  RepairPhase,
  type RepairStatus,
} from '@shared/app/repairMode';
import { useCallback, useEffect, useRef, useState } from 'react';

type Command = 'scan' | 'apply' | 'copy' | 'restart';
type Connection = { revision: number; command?: Command };

const failedCommand = {
  scan: 'repairModeScanFailed',
  apply: 'repairModeApplyFailed',
  copy: 'repairModeReportCopyFailed',
  restart: 'repairModeRestartFailed',
} as const;

export function isRepairWorking(phase?: RepairPhase): boolean {
  return (
    phase === RepairPhase.WaitingForExit ||
    phase === RepairPhase.BackingUp ||
    phase === RepairPhase.Repairing ||
    phase === RepairPhase.Rechecking
  );
}

export function useRepairMode(api: RepairModeApi, getStatus?: () => Promise<RepairStatus>) {
  const [status, setStatus] = useState<RepairStatus>();
  const [pending, setPending] = useState<Command>();
  const [notice, setNotice] = useState<
    (typeof failedCommand)[Command] | 'repairModeReportCopied' | 'repairModeRestarting'
  >();
  const [unavailable, setUnavailable] = useState(false);
  const connected = useRef<Connection>();

  const run = useCallback(
    async (command: Command, action: () => Promise<RepairStatus | boolean>) => {
      const connection = connected.current;
      if (!connection || connection.command) return;
      const revision = connection.revision;
      connection.command = command;
      setPending(command);
      setUnavailable(false);
      setNotice(command === 'restart' ? 'repairModeRestarting' : undefined);
      try {
        const result = await action();
        if (connected.current !== connection) return;
        if (typeof result === 'boolean') {
          if (command === 'copy' || !result) {
            setNotice(result ? 'repairModeReportCopied' : failedCommand[command]);
          }
        } else if (connection.revision === revision) {
          setStatus(result);
        }
      } catch {
        if (connected.current === connection) {
          setNotice(failedCommand[command]);
          if (command === 'scan' && connection.revision === revision) setUnavailable(true);
        }
      } finally {
        if (connected.current === connection) {
          connection.command = undefined;
          setPending(undefined);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const connection: Connection = { revision: 0 };
    connected.current = connection;
    setStatus(undefined);
    setPending(undefined);
    setNotice(undefined);
    setUnavailable(false);
    const unsubscribe = api.onStatus(next => {
      if (connected.current !== connection) return;
      connection.revision += 1;
      setUnavailable(false);
      setStatus(next);
    });
    if (getStatus) {
      void getStatus().then(
        initial => {
          if (connected.current === connection && connection.revision === 0) setStatus(initial);
        },
        () => {
          if (connected.current === connection && connection.revision === 0) setUnavailable(true);
        },
      );
    } else {
      queueMicrotask(() => {
        if (connected.current === connection) void run('scan', () => api.scan());
      });
    }
    return () => {
      connected.current = undefined;
      unsubscribe();
    };
  }, [api, getStatus, run]);

  return { status, pending, notice, unavailable, run };
}
