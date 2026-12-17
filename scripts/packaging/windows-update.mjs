import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { gt, valid } from 'semver';

import { APP_UPDATE_CONFIG } from '../../src/config/appUpdate.ts';
import {
  UPDATE_CONFIG_FILE, UPDATE_INSTALLER_SIZE_LIMIT, UPDATE_RELEASE_FILE, UPDATE_RELEASE_HISTORY_FILE,
  parseReleaseHistory, updateConfiguration,
} from '../../src/shared/app/update-release.ts';

const historyLimits = APP_UPDATE_CONFIG.releaseHistory;

export function prepareWindowsUpdates(resources) {
  const feedUrl = APP_UPDATE_CONFIG.feedUrl.trim();
  if (!feedUrl) return;
  const configuration = updateConfiguration(feedUrl);
  if (!configuration) throw new Error('Configure an HTTP or HTTPS feedUrl in src/config/appUpdate.ts');
  writeFileSync(join(resources, UPDATE_CONFIG_FILE), JSON.stringify(configuration));
  return configuration;
}

function releaseDateFromVersion(version) {
  const [year, month, day] = version.split('.').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    throw new Error('Invalid calendar release version: ' + version);
  return date.toISOString();
}

function releaseHistory(version, notesDirectory) {
  const releaseDate = new Date().toISOString();
  let files;
  try { files = readdirSync(notesDirectory); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    files = [];
  }
  const releases = files.flatMap(name => {
    const releaseVersion = /^v?(\d{4}\.\d{1,2}\.\d{1,2})\.md$/i.exec(name)?.[1];
    if (!releaseVersion || !valid(releaseVersion) || gt(releaseVersion, version)) return [];
    return [{
      version: releaseVersion,
      releaseDate: releaseVersion === version ? releaseDate : releaseDateFromVersion(releaseVersion),
      releaseNotes: readFileSync(join(notesDirectory, name), 'utf8').trim(),
    }];
  });
  if (!releases.some(entry => entry.version === version))
    releases.push({ version, releaseDate, releaseNotes: '' });
  releases.sort((left, right) => right.releaseDate.localeCompare(left.releaseDate));
  return parseReleaseHistory({ schemaVersion: 1, latestVersion: version, releases }, historyLimits);
}

export async function writeWindowsUpdateMetadata(directory, installer, version, config, notesDirectory) {
  const index = join(directory, UPDATE_RELEASE_FILE);
  const historyFile = join(directory, UPDATE_RELEASE_HISTORY_FILE);
  if (!config) {
    rmSync(index, { force: true });
    rmSync(historyFile, { force: true });
    return;
  }
  const history = releaseHistory(version, notesDirectory);
  const historyJson = JSON.stringify(history) + '\n';
  if (Buffer.byteLength(historyJson, 'utf8') > historyLimits.maxBytes) throw new Error('Release history exceeds the size limit');
  const size = statSync(installer).size;
  if (size < 1 || size > UPDATE_INSTALLER_SIZE_LIMIT) throw new Error('Update installer exceeds the size limit');
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(installer)) hash.update(chunk);
  const releaseNotes = history.releases[0].releaseNotes || undefined;
  writeFileSync(historyFile, historyJson);
  writeFileSync(index, JSON.stringify({ version, size, sha512: hash.digest('base64'), releaseNotes }) + '\n');
}
