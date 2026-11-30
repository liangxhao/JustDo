import fs from 'node:fs';
import path from 'node:path';

const { name, version } = require('../../../../scripts/patches/v2026.10.7/source-lock.json');
const explicitPristine = process.env.OPENCLAW_PRISTINE_DIR;
const cachedPristine = path.resolve('build/runtimes/openclaw/pristine', version);
const pristine = explicitPristine ??
  (fs.existsSync(path.join(cachedPristine, 'package.json')) ? cachedPristine : undefined);

if (pristine !== undefined) {
  const metadata = JSON.parse(fs.readFileSync(path.join(pristine, 'package.json'), 'utf8'));
  if (metadata.name !== name || metadata.version !== version)
    throw new Error(`Expected pristine ${name}@${version} at ${pristine}, found ${metadata.name}@${metadata.version}.`);
}

export const replyRecoveryRuntime = pristine ?? 'vendor/openclaw-runtime/current';
export const replyRecoveryRuntimeRequired = pristine !== undefined ||
  process.env.OPENCLAW_RUNTIME_CONTRACT_REQUIRED === '1';
