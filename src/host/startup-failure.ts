import {
  SessionFormatUnsupportedError, SessionPersistenceCorruptionError, SessionPersistenceNotFoundError,
} from '@deepseek-ai/dsh-session-persistence';
import { HostStartupReason, HostStartupStep } from '../shared/agents/host-startup.js';

export function startupFailureReason(step: HostStartupStep, error: unknown): HostStartupReason {
  if (step === HostStartupStep.ReadSessionDirectory && error instanceof SyntaxError)
    return HostStartupReason.InvalidSessionDirectory;
  if (error instanceof SessionPersistenceNotFoundError) return HostStartupReason.SessionNotFound;
  if (error instanceof SessionPersistenceCorruptionError) return HostStartupReason.SessionCorrupt;
  if (error instanceof SessionFormatUnsupportedError) return HostStartupReason.SessionFormatUnsupported;

  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  switch (code) {
    case HostStartupReason.InvalidSessionDirectory:
    case HostStartupReason.PersistenceUnavailable:
      return code;
    case HostStartupReason.PresetUnavailable:
    case 'agent-preset/not-found':
    case 'agent-preset/invalid':
      return HostStartupReason.PresetUnavailable;
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return HostStartupReason.AccessDenied;
    case 'EDQUOT':
    case 'ENOSPC':
      return HostStartupReason.StorageFull;
    case 'EBUSY':
      return HostStartupReason.StorageBusy;
    default:
      return HostStartupReason.Unexpected;
  }
}
