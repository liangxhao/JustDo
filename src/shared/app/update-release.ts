import type { AppReleaseHistory, AppReleaseHistoryEntry } from './appUpdate.js';

export const UPDATE_CONFIG_FILE = 'app-update.json';
export const UPDATE_RELEASE_FILE = 'latest.json';
export const UPDATE_RELEASE_HISTORY_FILE = 'release-history.json';
export const UPDATE_INSTALLER_SIZE_LIMIT = 0x7fff_ffff;

export function updateConfiguration(feedValue: unknown) {
  if (typeof feedValue !== 'string') return;
  try {
    const url = new URL(feedValue);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username || url.password || url.search || url.hash) return;
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return { feedUrl: url.href };
  } catch { /* Invalid update endpoint. */ }
}

export function updateInstallerName(product: string, version: string): string {
  return product + '-Setup-' + version + '-x64.exe';
}

export interface UpdateRelease {
  version: string;
  sha512: string;
  size: number;
  releaseNotes?: string;
}

interface ReleaseHistoryLimits {
  maxEntries: number;
  maxReleaseDateLength: number;
  maxReleaseNotesLength: number;
}

const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseReleaseHistory(value: unknown, limits: ReleaseHistoryLimits): AppReleaseHistory {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.latestVersion !== 'string' ||
      !Array.isArray(value.releases) || value.releases.length === 0 || value.releases.length > limits.maxEntries) {
    throw new Error('Invalid release history');
  }
  const entries: AppReleaseHistoryEntry[] = [];
  const versions = new Set<string>();
  let previousDate = Infinity;
  for (const entry of value.releases) {
    if (!isRecord(entry)) throw new Error('Invalid release history entry');
    const { version, releaseDate, releaseNotes } = entry;
    if (typeof version !== 'string' || !RELEASE_VERSION_PATTERN.test(version) || versions.has(version) ||
        typeof releaseDate !== 'string' || releaseDate.length > limits.maxReleaseDateLength ||
        typeof releaseNotes !== 'string' || releaseNotes.length > limits.maxReleaseNotesLength) {
      throw new Error('Invalid release history entry');
    }
    const timestamp = Date.parse(releaseDate);
    if (!Number.isFinite(timestamp) || timestamp > previousDate) throw new Error('Invalid release history date');
    entries.push({ version, releaseDate, releaseNotes });
    versions.add(version);
    previousDate = timestamp;
  }
  if (entries[0].version !== value.latestVersion) throw new Error('Invalid latest release');
  return { schemaVersion: 1, latestVersion: value.latestVersion, releases: entries };
}
