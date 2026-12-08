import type { CoworkSessionSummary } from '@/features/cowork/coworkTypes';

/** A loaded runtime reading takes precedence over the saved session status. */
export function isSessionExportRuntimeActive(
  runtimeActivity: boolean | undefined,
  session: Pick<CoworkSessionSummary, 'status' | 'external'> | undefined,
): boolean {
  return runtimeActivity ?? (session?.status === 'running' && !session.external?.readOnly);
}
