import { EnginePhase } from '@shared/openclaw/engineStatus';
import { useEffect, useSyncExternalStore } from 'react';

import {
  getEngineReadinessSnapshot,
  refreshEngineReadiness,
  useEngineReadiness,
} from '@/app/shell/startup/routing/useEngineReadiness';

import ExtensionFileLockModal, { OperationResultNotice } from './OperationResultModal';
import {
  pluginOperationFailurePresentation,
  pluginOperationHasPendingRecovery,
} from './pluginOperationPresentation';
import { getPluginOperationOwner, hasExtensionFileLockAction } from './pluginOperationService';

const PluginOperationFeedback = () => {
  const engine = useEngineReadiness();
  const owner = getPluginOperationOwner();
  const failures = useSyncExternalStore(owner.subscribeFailures, owner.failureSnapshot);
  const notices = failures.filter(operation => !hasExtensionFileLockAction(operation));
  const lock = failures.find(hasExtensionFileLockAction);

  useEffect(() => {
    const requestIds = failures
      .filter(
        operation => pluginOperationHasPendingRecovery(operation) && !operation.runtimeRecovered,
      )
      .map(operation => operation.requestId);
    if (!requestIds.length) return;
    let live = true;
    // Re-read admission after the result arrives; a cached Running/ready snapshot
    // can still belong to the lifecycle that preceded this recovery observation.
    void refreshEngineReadiness()
      .then(ready => {
        if (live && ready && getEngineReadinessSnapshot().ready)
          owner.confirmRuntimeRecovery(requestIds);
      })
      .catch(() => {
        // A failed read keeps the original report; it cannot change a mutation receipt.
      });
    return () => {
      live = false;
    };
  }, [engine.ready, failures, owner]);

  return (
    <>
      {notices.map(operation => (
        <OperationResultNotice
          key={operation.requestId}
          result={{
            type: operation.removalConfirmed || pluginOperationHasPendingRecovery(operation) ? 'success' : 'error',
            title: pluginOperationFailurePresentation(operation).title,
          }}
          operation={operation}
          runtimeRecovered={operation.runtimeRecovered}
          showRecoveryWait={engine.status?.phase !== EnginePhase.Error}
          onClose={() => owner.dismissFailure(operation.requestId)}
        />
      ))}
      {lock && (
        <ExtensionFileLockModal
          key={lock.requestId}
          operation={lock}
          onClose={() => owner.dismissFailure(lock.requestId)}
        />
      )}
    </>
  );
};

export default PluginOperationFeedback;
