import { isRecord } from './configShape';

/** Native surfaces retain user settings and accept explicit plugin-owned contributions. */
export const buildManagedOpenClawSurfaces = (
  existing: unknown,
  contributions: Record<string, unknown> = {},
): Record<string, unknown> => ({
  ...(isRecord(existing) ? existing : {}),
  ...contributions,
});

/** Keep native profiles across settings sync, while the app selects the active driver. */
export const mergeManagedOpenClawBrowserConfig = (
  existing: unknown,
  managed: Record<string, unknown>,
): Record<string, unknown> => {
  if (!isRecord(existing) || !isRecord(existing.profiles)) return managed;
  const profiles = { ...existing.profiles };
  if (isRecord(managed.profiles)) {
    for (const [name, managedProfile] of Object.entries(managed.profiles)) {
      const previous = profiles[name];
      // A different driver may carry incompatible native fields, such as a CDP
      // endpoint for the extension relay. Only merge settings for the same driver.
      if (
        !isRecord(previous) ||
        !isRecord(managedProfile) ||
        previous.driver !== managedProfile.driver
      ) {
        profiles[name] = managedProfile;
        continue;
      }
      profiles[name] = {
        ...previous,
        ...managedProfile,
        ...(typeof previous.mcpCommand === 'string' && previous.mcpCommand.trim()
          ? { mcpCommand: previous.mcpCommand }
          : {}),
      };
    }
  }
  return { ...managed, profiles };
};

const LEGACY_WINDOWS_CHROME_MCP_COMMAND = 'chrome-mcp.cmd';

/** Let OpenClaw launch its pinned Chrome DevTools MCP with the native argument set. */
export const projectManagedOpenClawBrowserConfig = (
  config: Record<string, unknown>,
): Record<string, unknown> => {
  const { browser } = config;
  if (process.platform !== 'win32' || !isRecord(browser) || !isRecord(browser.profiles)) {
    return config;
  }

  const profiles = Object.fromEntries(
    Object.entries(browser.profiles).map(([profileId, profile]) => {
      if (
        !isRecord(profile) ||
        profile.driver !== 'existing-session' ||
        profile.mcpCommand !== LEGACY_WINDOWS_CHROME_MCP_COMMAND
      ) {
        return [profileId, profile];
      }
      const { mcpCommand: _legacyCommand, ...nativeProfile } = profile;
      return [profileId, nativeProfile];
    }),
  );
  return { ...config, browser: { ...browser, profiles } };
};

export const buildOpenClawConfigMeta = (
  version: string | null | undefined,
  existingMeta?: unknown,
): Record<string, unknown> => {
  const meta = isRecord(existingMeta) ? { ...existingMeta } : {};
  return {
    ...meta,
    lastTouchedVersion: version || 'unknown',
    migrations: {
      ...(isRecord(meta.migrations) ? meta.migrations : {}),
      // The embedded Gateway does not use external channel listeners.
      webhookListeners: true,
    },
  };
};
