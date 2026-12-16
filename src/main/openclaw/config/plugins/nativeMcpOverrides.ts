const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readServers = (config: unknown): Record<string, unknown> =>
  isRecord(config) && isRecord(config.mcp) && isRecord(config.mcp.servers) ? config.mcp.servers : {};

const isDisabledMarker = (value: unknown): boolean =>
  isRecord(value) && value.enabled === false && Object.keys(value).length === 1;

export const nativeDisabledMcpServerNames = (config: unknown): Set<string> => {
  const names = new Set<string>();
  for (const [name, value] of Object.entries(readServers(config))) {
    if (isDisabledMarker(value)) names.add(name);
  }
  return names;
};

export type McpDisabledMarkerChange =
  | { kind: 'replace'; name: string; recordPublication: (isCurrent: () => boolean) => void }
  | { kind: 'restore'; name: string; isCurrent: () => boolean };

/** Preserve native extension overrides without importing their definitions into product storage. */
export const mergeNativeMcpOverrides = (
  config: unknown,
  managedServers: Record<string, Record<string, unknown>>,
  extensionNames: ReadonlySet<string> = new Set(),
  retiredNames: ReadonlySet<string> = new Set(),
  restoredDisabledMarkerName?: string,
): Record<string, Record<string, unknown>> => {
  return {
    ...Object.fromEntries(
      Object.entries(readServers(config)).filter(
        ([name, value]) =>
          isRecord(value) &&
          (isDisabledMarker(value) || (!retiredNames.has(name) && extensionNames.has(name))),
      ),
    ),
    ...managedServers,
    ...(restoredDisabledMarkerName !== undefined && { [restoredDisabledMarkerName]: { enabled: false } }),
  } as Record<string, Record<string, unknown>>;
};
