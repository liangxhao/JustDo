export const GATEWAY_RENDERER_DEVICE_IDENTITY_KEY = 'openclaw.gateway-renderer-device-identity.v1';

/** Read the public identifier without returning the stored signing material. */
export const readGatewayRendererDeviceId = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    const stored = JSON.parse(value) as { version?: unknown; deviceId?: unknown } | null;
    return stored?.version === 1 &&
      typeof stored.deviceId === 'string' &&
      /^[a-f0-9]{64}$/u.test(stored.deviceId)
      ? stored.deviceId
      : undefined;
  } catch {
    return undefined;
  }
};
