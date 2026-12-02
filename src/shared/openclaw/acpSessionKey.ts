const ACP_SESSION_KEY_PREFIX = /^(?:agent:[^:\s]+:)?acp:/iu;

/** Matches the native ACP session namespace, including its unscoped form. */
export function isNativeAcpSessionKey(value: unknown): value is string {
  return typeof value === 'string' && ACP_SESSION_KEY_PREFIX.test(value.trim());
}
