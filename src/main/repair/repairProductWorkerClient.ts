import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { app } from 'electron';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { createPrivateRepairDirectory } from './repairFiles';
import type { ProductDatabaseInspection, ProductDatabaseRepairResult } from './repairProductDatabase';
import type { ProductDatabaseWorkerMessage, ProductDatabaseWorkerRequest } from './repairProductDatabaseWorker';

const SCAN_TIMEOUT_MS = 15_000;
let activeScan: Worker | undefined;

type ProductWorkerProgress = 'repairing' | 'rechecking';

function runProductWorker(
  dataRoot: string,
  repair?: { controlRoot: string; fingerprint: string; onProgress: (phase: ProductWorkerProgress) => void },
): Promise<ProductDatabaseInspection | ProductDatabaseRepairResult> {
  const unavailable: ProductDatabaseInspection = { finding: RepairFindingCode.CheckUnavailable };
  if (!repair && activeScan) return Promise.resolve(unavailable);
  let staging: string | undefined;
  try {
    staging = createPrivateRepairDirectory(repair?.controlRoot ?? fs.realpathSync(tmpdir()), 'product-check-');
    const temporaryDirectory = staging;
    const workerData: ProductDatabaseWorkerRequest = repair
      ? { operation: 'repair', dataRoot, temporaryDirectory, fingerprint: repair.fingerprint,
        backupDirectory: createPrivateRepairDirectory(repair.controlRoot, 'product-backup-') }
      : { operation: 'scan', dataRoot, temporaryDirectory };
    const worker = new Worker(path.join(app.getAppPath(), 'dist-electron', 'repairProductDatabaseWorker.js'), {
      workerData,
    });
    if (!repair) activeScan = worker;
    return new Promise(resolve => {
      let result: ProductDatabaseInspection | ProductDatabaseRepairResult = unavailable;
      const timer = repair ? undefined : setTimeout(() => {
        void worker.terminate().catch(() => {});
        resolve(unavailable);
      }, SCAN_TIMEOUT_MS);
      timer?.unref();
      worker.on('message', (message: ProductDatabaseWorkerMessage) => {
        if (message.type === 'phase') repair?.onProgress(message.phase);
        else result = message.result;
      });
      worker.on('error', () => { result = unavailable; });
      worker.once('exit', code => {
        clearTimeout(timer);
        if (activeScan === worker) activeScan = undefined;
        try { fs.rmSync(temporaryDirectory, { recursive: true, force: true }); } catch { /* Private scratch. */ }
        resolve(code === 0 ? result : unavailable);
      });
    });
  } catch {
    if (staging) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* Private scratch. */ }
    }
    return Promise.resolve(unavailable);
  }
}

export async function scanRepairProductDatabase(dataRoot: string): Promise<ProductDatabaseInspection> {
  const result = await runProductWorker(dataRoot);
  return 'applied' in result ? { finding: RepairFindingCode.CheckUnavailable } : result;
}

export async function runRepairProductIndexes(
  dataRoot: string,
  controlRoot: string,
  fingerprint: string,
  onProgress: (phase: ProductWorkerProgress) => void,
): Promise<ProductDatabaseRepairResult> {
  const result = await runProductWorker(dataRoot, { controlRoot, fingerprint, onProgress });
  return 'applied' in result ? result : { applied: false, finding: RepairFindingCode.CheckUnavailable };
}
