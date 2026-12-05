import type { ModelRequestMetadataFacts } from './registry.mjs';

export function projectBuiltinModelRequestMetadata(
  facts: ModelRequestMetadataFacts,
  existing: unknown,
): Record<string, unknown> | undefined {
  if (facts.api !== 'openai-completions') return;

  const metadata: Record<string, unknown> = {
    ...(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}),
    session_id: facts.sessionId,
    request_purpose: facts.purpose,
  };
  if (facts.purpose !== 'exec_review' && facts.parentSessionId) {
    metadata.parent_session_id = facts.parentSessionId;
  } else {
    delete metadata.parent_session_id;
  }
  if (facts.purpose === 'agent' && facts.userInitiated) metadata.user_initiated = true;
  else delete metadata.user_initiated;
  return metadata;
}
