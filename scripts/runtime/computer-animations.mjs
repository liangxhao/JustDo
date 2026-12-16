import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.info('[ComputerAnimator] Windows build skipped');
  process.exit(0);
}

const native = join(dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-cua-animations/package.json'))), 'native');
const lock = JSON.parse(readFileSync(join(native, 'windows/animator/packages.lock.json'), 'utf8'));
const packages = lock.dependencies['.NETFramework,Version=v4.8'];
const version = '11.0.1';
// Keep the official native sources and bump only the JSON package and its three affected locked dependencies.
const hashes = {
  'System.Text.Json': 'kG6MwRvVAzYZyiGYddvC9vqL5FXJva0nGCW69oAsCmWh3zxipvz2QC78o+Z42wH8lSCI4E7vP4Hk9TvhcLmCwA==',
  'Microsoft.Bcl.AsyncInterfaces': 'Osa6UQkXbcAwUCKOUHQrIA+BhHp3y49IccCEE2ZYLwYbvdpPkIbrafd71Ry1psNLBz4pc729bbX1Gkrz/XVjFw==',
  'System.IO.Pipelines': 'feMBVdqRSSusRELiA8eS5GTUUbo3nacQMsqlLteqQ1BLkHoW960jgcW8fSwYr483UWn2QL6cZfpp7FFqmvu1tw==',
  'System.Text.Encodings.Web': 'v392Ljqdp5GlxJocaEJ+h0md6vf/7aBhSAYki0rMXw4KzZDkhFT6QdVy8njfdrl8T5Xy48GDa0QB0UTgYYzG8g==',
};
const json = packages['System.Text.Json'];
json.requested = `[${version}, )`;
for (const [name, contentHash] of Object.entries(hashes)) {
  if (packages[name].resolved !== '11.0.0') throw new Error('Review the computer animator NuGet override for ' + name);
  Object.assign(packages[name], { resolved: version, contentHash });
  if (Object.hasOwn(json.dependencies, name)) json.dependencies[name] = version;
}

const build = resolve(import.meta.dirname, '../../build');
mkdirSync(build, { recursive: true });
const staging = mkdtempSync(join(build, 'computer-animator-'));
try {
  const lockPath = join(staging, 'packages.lock.json');
  const targets = join(staging, 'security.targets');
  writeFileSync(lockPath, JSON.stringify(lock, null, 2));
  writeFileSync(targets, `<Project><ItemGroup><PackageReference Update="System.Text.Json" Version="${version}" /></ItemGroup></Project>`);
  execFileSync(process.execPath, [join(native, 'build.mjs')], {
    stdio: 'inherit',
    env: {
      ...process.env,
      CustomAfterMicrosoftCommonTargets: targets,
      NuGetLockFilePath: lockPath,
      DebugType: 'none',
      DebugSymbols: 'false',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    },
  });
  rmSync(join(native, 'bin', 'win32-' + process.arch, 'dsh-cua-animator.pdb'), { force: true });
} finally {
  if (dirname(staging) === build) rmSync(staging, { recursive: true, force: true });
}
