function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function readSessionExportReset(value: unknown): { planImplementation: boolean } | undefined {
  const marker = record(record(value)?.__openclaw);
  if (marker?.kind === 'reset') return { planImplementation: marker.planImplementation === true };
}
