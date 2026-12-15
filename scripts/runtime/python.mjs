import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const cache = join(root, 'cache/python');
const runtimes = join(root, 'build/runtimes');
const runtimeName = 'python-win';
const output = join(runtimes, runtimeName);
const requirements = join(root, 'resources/python/requirements.txt');
const marker = '.inputs.sha256';
const pythonVersion = '3.14.11';
const standardLibrary = 'python314.zip';
const pythonArchive = `python-${pythonVersion}-embed-amd64.zip`;
const pythonDigest = '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964';
const pipWheel = 'pip-26.3.1-py3-none-any.whl';
const pipDigest = '5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb';
const pythonPaths = `${standardLibrary}\n.\nLib\\site-packages\n`;

function fingerprint() {
  return createHash('sha256').update(readFileSync(import.meta.filename, 'utf8').replaceAll('\r\n', '\n'))
    .update(readFileSync(requirements, 'utf8').replaceAll('\r\n', '\n')).digest('hex');
}

function verifiedArchive(file, expected) {
  const path = join(cache, file);
  if (!existsSync(path)) throw new Error(`Missing cache/python/${file}. See docs/offline-downloads.md.`);
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== expected) {
    throw new Error(`SHA-256 mismatch for cache/python/${file}.`);
  }
  return path;
}

function python(runtime, args, env, name = 'python.exe') {
  return execFileSync(join(runtime, name), ['-B', '-X', 'utf8', ...args], {
    cwd: runtime, env, windowsHide: true, timeout: 120_000, encoding: 'utf8',
  }).trim();
}

export function verifyPythonRuntime(runtime, env) {
  const probe = [
    'import bs4, openpyxl, pip, pypdf, requests, site, sqlite3, ssl, sys, yaml',
    'assert sys.flags.isolated and sys.flags.no_site and not site.ENABLE_USER_SITE',
    "assert yaml.__with_libyaml__ and yaml.safe_load('answer: 42')['answer'] == 42",
    "assert bs4.BeautifulSoup('<p>Ready</p>', 'html.parser').p.text == 'Ready'",
    "assert openpyxl.Workbook().active.title == 'Sheet' and not pypdf.PdfWriter().pages",
  ].join('\n');
  python(runtime, ['-c', probe], env);
  python(runtime, ['-m', 'pip', '--isolated', '--disable-pip-version-check', 'check'], env);
  if (python(runtime, ['--version'], env, 'python3.exe') !== `Python ${pythonVersion}`) {
    throw new Error(`Bundled Python must be ${pythonVersion}.`);
  }
}

function preparePython() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Use Windows x64.');
  const archive = verifiedArchive(pythonArchive, pythonDigest);
  const wheel = verifiedArchive(pipWheel, pipDigest);
  const { SystemRoot, SystemDrive, TEMP, TMP } = process.env;
  const system = join(SystemRoot, 'System32');
  const env = { SystemRoot, SystemDrive, TEMP, TMP, PATH: system, PIP_CONFIG_FILE: 'nul' };
  mkdirSync(runtimes, { recursive: true });
  const staging = mkdtempSync(join(runtimes, 'python-'));
  const runtime = join(staging, runtimeName);
  const previous = join(staging, 'previous');
  let published = false;
  mkdirSync(runtime);
  try {
    execFileSync(join(system, 'tar.exe'), ['-xf', archive, '-C', runtime], { env, windowsHide: true });
    cpSync(join(runtime, 'python.exe'), join(runtime, 'python3.exe'));
    writeFileSync(join(runtime, 'python314._pth'), pythonPaths);
    const sitePackages = join(runtime, 'Lib/site-packages');
    python(runtime, ['-m', 'zipfile', '-e', wheel, sitePackages], env);
    // Distributions live beside Python. Generated console launchers reference the build path.
    console.info(python(runtime, [
      '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-cache-dir', 'install',
      '--no-index', '--find-links', cache, '--only-binary', ':all:', '--require-hashes', '--no-compile',
      '--target', sitePackages, '--requirement', requirements,
    ], env));
    rmSync(join(sitePackages, 'bin'), { recursive: true, force: true });
    verifyPythonRuntime(runtime, env);
    writeFileSync(join(runtime, marker), fingerprint());
    if (existsSync(output)) renameSync(output, previous);
    try {
      renameSync(runtime, output);
      published = true;
    } catch (error) {
      if (existsSync(previous)) renameSync(previous, output);
      throw error;
    }
  } finally {
    if (published || !existsSync(previous)) rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  console.info(`[Python] Prepared ${pythonVersion} at ${output}`);
}

export function stagePython(resources) {
  const prepared = join(output, marker);
  const required = [marker, 'python.exe', 'python3.exe', standardLibrary];
  if (!required.every(file => existsSync(join(output, file))) || readFileSync(prepared, 'utf8') !== fingerprint()) {
    throw new Error('Prepare bundled Python with npm run setup:python. See docs/offline-downloads.md.');
  }
  const destination = join(resources, runtimeName);
  cpSync(output, destination, {
    recursive: true, filter: file => file !== prepared && basename(file) !== '__pycache__',
  });
  // Put normal import caches in the installer manifest with relocatable code filenames.
  python(destination, ['-m', 'compileall', '-q', '--invalidation-mode', 'checked-hash',
    '-s', destination, '-p', runtimeName, join(destination, 'Lib/site-packages')]);
}

if (import.meta.main) preparePython();
