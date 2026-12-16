import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { session, type Session } from 'electron';

import { defaultBrowserProfile, importedBrowserProfile, isBrowserProfileName } from '../../shared/browser/browser.js';
import type { ProxyConfig } from '../../shared/network/proxy.js';
import { writeDocument } from '../storage/replace-file.js';

const namePrefix = 'profile-';
const stores = new Map<string, ReturnType<typeof createProfiles>>();

function profileDirectory(directory: string) {
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error('Invalid browser profile directory.');
  return directory;
}

function initSession(profile: Session) {
  // Retain Chromium's platform and version. Strip the application and Electron tokens.
  const userAgent = profile.getUserAgent();
  if (/\sElectron\/\S+/u.test(userAgent)) {
    profile.setUserAgent(userAgent
      .replace(/(\(KHTML, like Gecko\)) \S+\/\S+(?= Chrome\/)/u, '$1')
      .replace(/\sElectron\/\S+/gu, ''));
  }
  profile.setPermissionRequestHandler((_sender, _permission, respond) => respond(false));
  profile.setPermissionCheckHandler(() => false);
  profile.setDevicePermissionHandler(() => false);
}

async function configureProxy(profile: Session, value: ProxyConfig) {
  await profile.clearAuthCache();
  await profile.setProxy(value.mode === 'manual' ? {
    mode: 'fixed_servers', proxyRules: value.url, proxyBypassRules: ['<local>', value.bypass].filter(Boolean).join(','),
  } : { mode: value.mode });
  await profile.closeAllConnections();
}

function createProfiles(directory: string) {
  const namedDirectory = profileDirectory(resolve(directory, 'profiles'));
  const profiles = new Set<string>([defaultBrowserProfile, importedBrowserProfile]);
  for (const entry of readdirSync(namedDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(namePrefix)) continue;
    const name = entry.name.slice(namePrefix.length);
    if (isBrowserProfileName(name)) profiles.add(name);
  }
  const sessions = new Map<string, Session>();
  const configured = new Set<Session>();
  const selectionFile = resolve(directory, 'profile-selection.json');
  let selected: string = defaultBrowserProfile;
  try {
    const stat = lstatSync(selectionFile);
    if (stat.isFile() && stat.size < 128) {
      const saved: unknown = JSON.parse(readFileSync(selectionFile, 'utf8'));
      if (typeof saved === 'string' && profiles.has(saved)) selected = saved;
    }
  } catch {
    // A missing or invalid optional choice uses the default profile.
  }
  let lastProxy: ProxyConfig | undefined;
  let pending: Promise<void> = Promise.resolve();

  function queue<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.then(action);
    pending = result.then(() => {}, () => {});
    return result;
  }

  function diskPath(name: string) {
    return name === defaultBrowserProfile ? resolve(directory, 'profile') : resolve(namedDirectory, namePrefix + name);
  }

  function get(name: string = defaultBrowserProfile): Session {
    if (!profiles.has(name)) throw new Error('Browser profile not found.');
    const existing = sessions.get(name);
    if (existing) return existing;
    const profile = session.fromPath(profileDirectory(diskPath(name)));
    initSession(profile);
    sessions.set(name, profile);
    return profile;
  }

  async function prepare(name: string) {
    const profile = get(name);
    if (lastProxy && !configured.has(profile)) {
      await configureProxy(profile, lastProxy);
      configured.add(profile);
    }
    return profile;
  }

  return {
    names: () => [...profiles],
    has: (name: unknown): name is string => typeof name === 'string' && profiles.has(name),
    credentialDirectory(name: string) {
      if (!profiles.has(name)) throw new Error('Browser profile not found.');
      return name === defaultBrowserProfile || name === importedBrowserProfile ? directory : diskPath(name);
    },
    storageSessions: () => [...profiles].filter(name => sessions.has(name) || existsSync(diskPath(name))).map(get),
    get,
    prepare: (name: string) => queue(() => prepare(name)),
    selected: () => selected,
    select(name: string) {
      return queue(async () => {
        const profile = await prepare(name);
        if (name !== selected) {
          await writeDocument(selectionFile, JSON.stringify(name));
          selected = name;
        }
        return profile;
      });
    },
    create(name: unknown) {
      if (!isBrowserProfileName(name) || profiles.has(name)) return false;
      profileDirectory(diskPath(name));
      profiles.add(name);
      return true;
    },
    async flush() {
      await Promise.all([...sessions.values()].map(async profile => {
        profile.flushStorageData();
        await profile.cookies.flushStore();
      }));
    },
    setProxy(value: ProxyConfig) {
      return queue(async () => {
        get();
        if (selected !== defaultBrowserProfile) get(selected);
        configured.clear();
        for (const profile of sessions.values()) {
          await configureProxy(profile, value);
          configured.add(profile);
        }
        lastProxy = value;
      });
    },
  };
}

export function browserProfiles(directory: string) {
  const key = resolve(directory);
  const existing = stores.get(key);
  if (existing) return existing;
  const profiles = createProfiles(key);
  stores.set(key, profiles);
  return profiles;
}

export function browserProfile(directory: string) {
  return browserProfiles(directory).get();
}
