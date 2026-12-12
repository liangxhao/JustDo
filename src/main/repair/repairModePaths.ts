import fs from 'node:fs';
import path from 'node:path';

export const REPAIR_CONTROL_DIRECTORY = 'repair-mode';
export const REPAIR_CONFIGURATION_RECORD = 'configuration-repair.json';

export function hasInterruptedRepair(controlRoot: string): boolean {
  try {
    return !!fs.lstatSync(path.join(controlRoot, REPAIR_CONFIGURATION_RECORD), { throwIfNoEntry: false });
  } catch {
    return true;
  }
}
