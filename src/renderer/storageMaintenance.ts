import './storageMaintenance.css';

import { StorageMaintenancePhase, type StorageMaintenanceStatus } from '../shared/storage/storageRelocation';

const copy = {
  zh: {
    title: '数据目录迁移',
    recovery: '数据目录恢复',
    dataPath: '数据路径',
    sourcePath: '原位置',
    targetPath: '迁移目标',
    failurePath: '出错位置',
    unknownPath: '暂无法确认',
    cause: '原因',
    moving: '正在迁移数据…',
    progressLabel: '迁移进度',
    copyProgressLabel: '文件复制进度',
    copyCounts: '已复制 {copiedFiles} / {totalFiles} 个文件 · {copiedBytes} / {totalBytes}',
    verifyCopy: '文件复制已完成，正在核对目标目录。',
    progress: {
      [StorageMaintenancePhase.RetiringProcesses]: ['等待退出', '正在等待应用和后台进程退出。'],
      [StorageMaintenancePhase.PreparingData]: ['准备数据', '正在准备迁移所需的数据和数据库快照。'],
      [StorageMaintenancePhase.CopyingData]: ['复制数据', '正在统计并复制要迁移的文件。'],
      [StorageMaintenancePhase.PreparingDestination]: ['准备新位置', '正在检查复制结果并准备新位置。'],
      [StorageMaintenancePhase.SwitchingLocation]: ['切换位置', '正在将目标设为活动数据目录。'],
      [StorageMaintenancePhase.CleaningSource]: ['清理旧副本', '新位置已启用，正在清理旧副本，完成后会自动重启。'],
    },
    failed: '迁移尚未完成',
    interrupted: '迁移已中止',
    interruptedDetail: '已停止本次迁移。',
    targetNotEmpty: '目标目录已有文件。请返回原位置，并在设置中选择空文件夹重新迁移。',
    shutdownIncomplete: '上次退出时未写完迁移交接记录。',
    shutdownWait: '请正常关闭旧应用或等列出的进程退出，再点击「检查退出状态」。',
    shutdownReturn: '已确认旧进程退出。请选择「返回原位置」。重新打开应用后，可以在设置中发起新的迁移。',
    shutdownKeepFiles: '请保留数据目录、目标文件夹和迁移记录。',
    checkShutdown: '检查退出状态',
    unavailable: '数据目录暂不可用',
    retry: '重试',
    cancel: '取消迁移',
    returnToSource: '返回原位置',
    retryFromSettings: '原数据目录仍在使用。返回后可在设置中选择空文件夹重新迁移。目标目录中可能留有已复制的文件。',
    destinationActive: '新位置已经启用。请保留两个目录，重试完成迁移。',
    reopenToFinish: '新位置已经启用。请保留两个目录，重新打开应用可继续完成迁移。',
    finishMove: '完成迁移',
    connectionFailed: '无法读取迁移状态。迁移可能仍在进行。窗口可关闭时，可以重新打开应用查看已保存的状态。',
    actionFailed: '无法确认操作结果。请等待状态更新，或在窗口可关闭时重新打开应用查看已保存的状态。',
    error: '请检查相关磁盘的可用空间、目录权限和文件占用情况。',
    blockingFile: '占用该位置的进程',
    blockingCheck: '文件占用检查',
    blockingRetirement: '尚未退出的进程',
    blockingChecking: '正在查找相关进程…',
    blockingUnknown: '暂无法确认相关进程。仅关闭能确认的其他程序。',
    processUnknown: '未知进程',
    processOwned: '应用相关进程',
    processExternal: '其他程序',
    waitForOwned: '请等待列出的应用相关进程退出，再重试。',
    waitAndReopen: '相关进程退出后，请关闭迁移窗口并重新打开应用。',
    keepMaintenance: '请保留迁移窗口及其进程。',
    closeExternal: '请确认列出的程序与迁移无关，再在这些程序中关闭相关文件或正常退出。',
    closeAndKeep: '请确认其他程序与迁移无关，再正常关闭相关文件或程序。保留迁移窗口及其进程。',
  },
  en: {
    title: 'Move the data folder',
    recovery: 'Data folder recovery',
    dataPath: 'Data folder',
    sourcePath: 'Original folder',
    targetPath: 'Destination',
    failurePath: 'Failed location',
    unknownPath: 'Could not determine',
    cause: 'Cause',
    moving: 'Moving data…',
    progressLabel: 'Migration progress',
    copyProgressLabel: 'File copy progress',
    copyCounts: '{copiedFiles} of {totalFiles} files copied · {copiedBytes} of {totalBytes}',
    verifyCopy: 'File copying is complete. Checking the destination folder.',
    progress: {
      [StorageMaintenancePhase.RetiringProcesses]: ['Wait for exit', 'Waiting for the app and its background processes to exit.'],
      [StorageMaintenancePhase.PreparingData]: ['Prepare data', 'Preparing data and database snapshots for the move.'],
      [StorageMaintenancePhase.CopyingData]: ['Copy data', 'Counting and copying the files to move.'],
      [StorageMaintenancePhase.PreparingDestination]: ['Prepare destination', 'Checking the copied data and preparing the new location.'],
      [StorageMaintenancePhase.SwitchingLocation]: ['Switch location', 'Setting the destination as the active data folder.'],
      [StorageMaintenancePhase.CleaningSource]: ['Clean up old copies', 'The new folder is active. The app will restart after cleaning up the old copies.'],
    },
    failed: 'Migration did not complete',
    interrupted: 'The move was interrupted',
    interruptedDetail: 'This move has stopped.',
    targetNotEmpty: 'The destination already contains files. Return to the original location and choose an empty folder in Settings to move again.',
    shutdownIncomplete: 'The app did not finish saving the move handoff record before it exited.',
    shutdownWait: 'Quit the old app or wait for the listed processes to exit, then select Check exit status.',
    shutdownReturn: 'The old processes have exited. Select Return to original location. After the app reopens, you can start a new move in Settings.',
    shutdownKeepFiles: 'Keep the original data folder, destination folder, and migration record.',
    checkShutdown: 'Check exit status',
    unavailable: 'The data folder is unavailable',
    retry: 'Retry',
    cancel: 'Cancel move',
    returnToSource: 'Return to original location',
    retryFromSettings: 'The original folder is still active. Return to it and choose an empty folder in Settings to move again. Copied files may remain in the destination.',
    destinationActive: 'The destination is active. Keep both folders and retry to finish the move.',
    reopenToFinish: 'The destination is active. Keep both folders and reopen the app to finish the move.',
    finishMove: 'Finish move',
    connectionFailed: 'Could not read the migration status. The move may still be running. Once this window can be closed, reopen the app to check the saved status.',
    actionFailed: 'Could not confirm the result. Wait for a status update, or reopen the app to check the saved status once this window can be closed.',
    error: 'Check available disk space, folder permissions, and whether files are in use.',
    blockingFile: 'Processes using this location',
    blockingCheck: 'File use check',
    blockingRetirement: 'Processes still running',
    blockingChecking: 'Looking for related processes…',
    blockingUnknown: 'Could not identify the related processes. Close only other programs you can identify.',
    processUnknown: 'Unknown process',
    processOwned: 'Application-related process',
    processExternal: 'Other program',
    waitForOwned: 'Wait for the listed application processes to exit, then retry.',
    waitAndReopen: 'Once those processes exit, close the migration window and reopen the app.',
    keepMaintenance: 'Keep the migration window and its processes open.',
    closeExternal: 'Confirm the listed programs are unrelated to migration, then close the affected files or quit those programs normally.',
    closeAndKeep: 'Confirm the other programs are unrelated to migration before closing their files or quitting them. Keep the migration window and its processes open.',
  },
};
const bridge = (
  window as unknown as {
    storageMaintenance?: {
      status: () => Promise<StorageMaintenanceStatus>;
      onChanged: (callback: (value: StorageMaintenanceStatus) => void) => () => void;
      retry: () => Promise<void>;
      cancel: () => Promise<void>;
    };
  }
).storageMaintenance;
const element = (id: string) => document.getElementById(id)!;
const steps = Object.values(StorageMaintenancePhase).map(phase => {
  const row = document.createElement('li');
  const indicator = document.createElement('span');
  indicator.className = 'step-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'step-label';
  row.append(indicator, label);
  element('transfer').append(row);
  return { phase, row, label };
});

function renderPath(id: string, label: string, value?: string) {
  element(`${id}-row`).hidden = !value;
  element(`${id}-label`).textContent = label;
  element(`${id}-path`).textContent = value ?? '';
}

function renderBlocking(status: StorageMaintenanceStatus, text: typeof copy.en) {
  const blocking = status.error ? status.blocking : undefined;
  element('blocking').hidden = !blocking;
  const list = element('blocking-processes');
  list.replaceChildren();
  if (!blocking) return;

  element('blocking-title').textContent = blocking.kind === 'retirement' ? text.blockingRetirement
    : blocking.processes.length ? text.blockingFile : text.blockingCheck;
  list.hidden = !blocking.processes.length;
  let hasOwned = false;
  let hasExternal = false;
  for (const { name, pid, appOwned } of blocking.processes) {
    if (appOwned) hasOwned = true;
    else hasExternal = true;
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = name || text.processUnknown;
    const detail = document.createElement('span');
    detail.textContent = `PID ${pid} · ${appOwned ? text.processOwned : text.processExternal}`;
    row.append(label, detail);
    list.append(row);
  }
  element('blocking-guidance').textContent = blocking.checking ? text.blockingChecking
    : !blocking.processes.length ? text.blockingUnknown
    : blocking.kind === 'retirement' ? (status.canRetry ? text.waitForOwned : text.waitAndReopen)
    : !hasExternal ? text.keepMaintenance
    : hasOwned ? text.closeAndKeep : text.closeExternal;
}

function renderProgress(status: StorageMaintenanceStatus, text: typeof copy.en) {
  const active = steps.findIndex(step => step.phase === status.phase);
  element('transfer-section').hidden = active < 0;
  if (active < 0) return;
  element('transfer').setAttribute('aria-label', text.progressLabel);
  steps.forEach(({ phase, row, label }, index) => {
    row.dataset.state = index < active ? 'complete'
      : index === active ? (status.error && status.error !== 'cancelled' ? 'failed' : 'current') : 'pending';
    if (index === active) row.setAttribute('aria-current', 'step');
    else row.removeAttribute('aria-current');
    label.textContent = text.progress[phase][0];
  });

  const copyProgress = status.phase === StorageMaintenancePhase.CopyingData ? status.copyProgress : undefined;
  element('copy-details').hidden = !copyProgress;
  if (!copyProgress) return;
  const { copiedBytes, totalBytes, copiedFiles, totalFiles } = copyProgress;
  const progress = element('copy-progress') as HTMLProgressElement;
  progress.setAttribute('aria-label', text.copyProgressLabel);
  progress.max = totalBytes || totalFiles || 1;
  progress.value = totalBytes ? copiedBytes : totalFiles ? copiedFiles : 1;
  const numberFormat = new Intl.NumberFormat(status.language, { maximumFractionDigits: 1 });
  const formatBytes = (bytes: number): string => {
    const unit = bytes ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4) : 0;
    return `${numberFormat.format(bytes / 1024 ** unit)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
  };
  element('copy-counts').textContent = text.copyCounts
    .replace('{copiedFiles}', numberFormat.format(copiedFiles))
    .replace('{totalFiles}', numberFormat.format(totalFiles))
    .replace('{copiedBytes}', formatBytes(copiedBytes))
    .replace('{totalBytes}', formatBytes(totalBytes));
}

const actionPending = new Set<'retry' | 'cancel'>();
const updateActionButtons = () => {
  for (const action of ['retry', 'cancel'] as const) {
    (element(action) as HTMLButtonElement).disabled = actionPending.has(action);
  }
};
const hideActionError = () => { element('action-error').hidden = true; };

const render = (status: StorageMaintenanceStatus) => {
  const text = copy[status.language];
  const failed = Boolean(status.error);
  const cancelled = status.error === 'cancelled';
  const interruptedShutdown = status.error === 'shutdown-incomplete';
  const container = element('storage-maintenance');
  document.documentElement.lang = status.language;
  container.dataset.failed = String(failed);
  element('title').textContent = failed ? text.recovery : text.title;
  const message = status.error === 'unavailable'
    ? text.unavailable
    : cancelled ? text.interrupted
    : failed ? text.failed
    : status.phase === StorageMaintenancePhase.CopyingData && status.copyProgress && status.copyProgress.totalFiles > 0 &&
      status.copyProgress.copiedFiles === status.copyProgress.totalFiles &&
      status.copyProgress.copiedBytes === status.copyProgress.totalBytes
    ? text.verifyCopy : status.phase ? text.progress[status.phase][1] : text.moving;
  if (element('phase').textContent !== message) element('phase').textContent = message;
  const dataLabel = !failed && status.sourcePath && status.sourcePath === status.dataPath
    ? text.sourcePath : text.dataPath;
  renderPath('data', dataLabel, status.dataPath ?? text.unknownPath);
  element('data-path').dataset.unknown = String(!status.dataPath);
  renderPath('source', text.sourcePath, status.sourcePath === status.dataPath ? undefined : status.sourcePath);
  renderPath('target', text.targetPath, status.targetPath === status.dataPath ? undefined : status.targetPath);
  renderPath('failure', text.failurePath, status.errorPath === status.dataPath ? undefined : status.errorPath);
  renderProgress(status, text);
  element('error-card').hidden = !failed;
  element('error-label').textContent = text.cause;
  element('error').textContent = interruptedShutdown
    ? [text.shutdownIncomplete, status.errorDetail ?? (status.canCancel ? text.shutdownReturn : status.canRetry ? text.shutdownWait : text.shutdownKeepFiles)].join('\n')
    : status.error === 'target-not-empty'
    ? text.targetNotEmpty
    : [cancelled && status.canCancel ? text.interruptedDetail : status.errorDetail ?? text.error, status.destinationActive
      ? (status.canRetry ? text.destinationActive : text.reopenToFinish)
      : status.canCancel ? text.retryFromSettings : undefined]
      .filter(Boolean).join('\n');
  renderBlocking(status, text);
  element('retry').textContent = interruptedShutdown ? text.checkShutdown
    : status.destinationActive ? text.finishMove : text.retry;
  element('cancel').textContent = failed ? text.returnToSource : text.cancel;
  element('retry').hidden = !status.canRetry;
  element('cancel').hidden = !status.canCancel;
  element('actions').hidden = !status.canRetry && !status.canCancel;
  container.hidden = false;
};

const fallbackLanguage = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
const renderConnectionFailure = () => render({
  language: fallbackLanguage,
  error: 'unavailable',
  errorDetail: copy[fallbackLanguage].connectionFailed,
  canRetry: false,
  canCancel: false,
});
let receivedUpdate = false;
if (bridge) {
  bridge.onChanged(status => {
    receivedUpdate = true;
    hideActionError();
    render(status);
  });
  void bridge.status().then(status => {
    if (!receivedUpdate) render(status);
  }).catch(() => {
    if (!receivedUpdate) renderConnectionFailure();
  });

  for (const action of ['retry', 'cancel'] as const) {
    element(action).onclick = async () => {
      if (actionPending.has(action)) return;
      actionPending.add(action);
      hideActionError();
      updateActionButtons();
      try {
        await bridge[action]();
      } catch {
        const error = element('action-error');
        error.textContent = copy[document.documentElement.lang === 'zh' ? 'zh' : 'en'].actionFailed;
        error.hidden = false;
      } finally {
        actionPending.delete(action);
        updateActionButtons();
      }
    };
  }
} else {
  renderConnectionFailure();
}
