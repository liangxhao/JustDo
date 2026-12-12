import { parentPort, workerData } from 'node:worker_threads';

import {
  inspectProductDatabase,
  type ProductDatabaseInspection,
  type ProductDatabaseRepairResult,
  repairProductIndexes,
} from './repairProductDatabase';

export type ProductDatabaseWorkerRequest = {
  dataRoot: string;
  temporaryDirectory: string;
} & (
  | { operation: 'scan' }
  | { operation: 'repair'; backupDirectory: string; fingerprint: string }
);

export type ProductDatabaseWorkerMessage =
  | { type: 'phase'; phase: 'repairing' | 'rechecking' }
  | { type: 'result'; result: ProductDatabaseInspection | ProductDatabaseRepairResult };

const request = workerData as ProductDatabaseWorkerRequest;
const send = (message: ProductDatabaseWorkerMessage) => parentPort!.postMessage(message);
const result = request.operation === 'scan'
  ? inspectProductDatabase(request.dataRoot, request.temporaryDirectory)
  : repairProductIndexes(
    request.dataRoot,
    request.temporaryDirectory,
    request.backupDirectory,
    request.fingerprint,
    () => send({ type: 'phase', phase: 'repairing' }),
    () => send({ type: 'phase', phase: 'rechecking' }),
  );
send({ type: 'result', result });
