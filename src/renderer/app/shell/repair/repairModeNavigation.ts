export const OPEN_REPAIR_DIAGNOSTICS = 'open-repair-diagnostics';

export function openRepairDiagnostics(): void {
  window.dispatchEvent(new Event(OPEN_REPAIR_DIAGNOSTICS));
}
