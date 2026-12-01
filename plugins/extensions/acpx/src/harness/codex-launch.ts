import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { parse as parseToml } from 'smol-toml';

import {
  assertCodexHarnessCredentialEnvKey,
  assertCodexHarnessVersions,
  CODEX_HARNESS_ADAPTER_VERSION,
  CODEX_HARNESS_CLI_VERSION,
  CODEX_HARNESS_POLICY_VERSION,
  CODEX_HARNESS_SUPPORTED_MODELS,
} from './codex-policy.js';
import type { ManagedAcpLaunch, ManagedAcpLaunchInput } from './managed-targets.js';

function projectRouting(value: unknown, modelId: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Codex harness requires explicit prepared provider routing.');
  const config = value as Record<string, unknown>;
  const providerId = config.model_provider;
  const providers = config.model_providers;
  if (
    typeof providerId !== 'string' ||
    !providerId.trim() ||
    providerId === 'openai' ||
    !providers ||
    typeof providers !== 'object' ||
    Array.isArray(providers)
  )
    throw new Error('Codex harness requires an explicit custom model provider.');
  const provider = (providers as Record<string, unknown>)[providerId];
  if (!provider || typeof provider !== 'object' || Array.isArray(provider))
    throw new Error('Codex harness requires its selected provider configuration.');
  const routing = provider as Record<string, unknown>;
  if (routing.wire_api !== undefined && routing.wire_api !== 'responses')
    throw new Error('Codex harness requires the verified Responses provider protocol.');
  let endpoint: URL;
  try {
    endpoint = new URL(typeof routing.base_url === 'string' ? routing.base_url : '');
  } catch {
    throw new Error('Codex harness requires an explicit internal model endpoint.');
  }
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    /(?:^|\.)(?:openai\.com|chatgpt\.com)$/iu.test(endpoint.hostname)
  )
    throw new Error('Codex harness cannot fall back to a public OpenAI endpoint.');
  if (routing.env_key !== undefined) assertCodexHarnessCredentialEnvKey(routing.env_key);
  if (routing.env_http_headers !== undefined) {
    if (
      !routing.env_http_headers ||
      typeof routing.env_http_headers !== 'object' ||
      Array.isArray(routing.env_http_headers)
    )
      throw new Error('Invalid prepared provider header routing.');
    for (const key of Object.values(routing.env_http_headers))
      assertCodexHarnessCredentialEnvKey(key);
  }
  return {
    model: modelId,
    model_provider: providerId,
    model_providers: { [providerId]: routing },
    ...Object.fromEntries(
      ['model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity']
        .filter(key => config[key] !== undefined)
        .map(key => [key, config[key]]),
    ),
  };
}

async function resolveNativeCodex(env: Record<string, string | undefined>): Promise<string> {
  const configured = env.CODEX_PATH?.trim();
  const command = configured || 'codex';
  const candidates = path.isAbsolute(command)
    ? [command]
    : command === 'codex'
      ? (env.PATH ?? env.Path ?? '')
          .split(path.delimiter)
          .filter(Boolean)
          .map(directory =>
            path.join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex'),
          )
      : [];
  for (const candidate of candidates) {
    try {
      if (!(await fs.stat(candidate)).isFile()) continue;
      const executable = await fs.realpath(candidate);
      // app-server is launched without a shell. Do not reinterpret an arbitrary
      // npm/shell forwarding script as a trusted native executable.
      if (process.platform === 'win32' && path.extname(executable).toLowerCase() !== '.exe')
        continue;
      return executable;
    } catch {
      /* Try the next already-installed PATH executable. */
    }
  }
  throw new Error(
    'Codex harness requires an installed native Codex executable in CODEX_PATH or PATH.',
  );
}

/** New harness only: ordinary ACP authentication/configuration homes stay separate. */
export async function prepareCodexHarnessLaunch(input: {
  pluginRoot: string;
  wrapperRoot: string;
  cwd: string;
  /** Stable physical native subject scope; catalog callers use a distinct scope. */
  scopeKey: string;
  modelId?: string;
  agentProcessEnv?: Record<string, string>;
}) {
  if (typeof input.scopeKey !== 'string' || !input.scopeKey.trim() || input.scopeKey.length > 4096 || input.scopeKey.includes('\0'))
    throw new Error('Codex harness requires its exact native subject scope.');
  const cwd = await fs.realpath(input.cwd);
  const modelId = input.modelId ?? CODEX_HARNESS_SUPPORTED_MODELS[0];
  if (modelId !== CODEX_HARNESS_SUPPORTED_MODELS[0])
    throw new Error('This Codex harness policy supports only the verified gpt-5.4 model.');
  const env = { ...process.env, ...input.agentProcessEnv };
  const executable = await resolveNativeCodex(env);
  const pluginRoot = await fs.realpath(input.pluginRoot);
  const wrapperRoot = await fs.realpath(input.wrapperRoot);
  let preparedConfig: unknown;
  try {
    preparedConfig =
      env.CODEX_CONFIG !== undefined
        ? JSON.parse(env.CODEX_CONFIG)
        : parseToml(await fs.readFile(path.join(wrapperRoot, 'codex-home/config.toml'), 'utf8'));
  } catch {
    throw new Error(
      'Codex harness requires explicit routing from its prepared runtime configuration.',
    );
  }
  const routing = projectRouting(preparedConfig, modelId);
  const adapterEntry = path.join(
    pluginRoot,
    'node_modules/@agentclientprotocol/codex-acp/dist/index.js',
  );
  const manifest = JSON.parse(
    await fs.readFile(path.resolve(adapterEntry, '../../package.json'), 'utf8'),
  );
  const policyScript = path.join(pluginRoot, 'scripts/codex-harness-policy.mjs');
  await Promise.all([fs.access(adapterEntry), fs.access(policyScript)]);
  // Validate package identity before creating any native runtime state. The
  // proxy repeats both checks against the actual executable before app-server.
  assertCodexHarnessVersions(manifest, CODEX_HARNESS_CLI_VERSION);
  const scope = createHash('sha256').update(JSON.stringify([cwd, input.scopeKey])).digest('hex').slice(0, 32);
  const launchRoot = path.join(wrapperRoot, 'agent-runtimes/codex');
  const home = path.join(launchRoot, scope);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  if ((await fs.readdir(home)).includes('config.toml'))
    throw new Error('Codex harness cannot inherit a native configuration file.');
  // This is the already-prepared owner's auth file, never the user's home.
  // A source content fingerprint preserves native token refreshes only while
  // the owning credential incarnation is unchanged. No contents are parsed,
  // logged, or put into product/session metadata.
  const sourceAuth = path.join(wrapperRoot, 'codex-home/auth.json');
  const authStamp = path.join(launchRoot, `${scope}.auth-source.json`);
  let auth: Buffer | undefined;
  try {
    auth = await fs.readFile(sourceAuth);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Codex harness owning authentication is unavailable.');
  }
  const selectedProvider = (routing.model_providers as Record<string, Record<string, unknown>>)[
    routing.model_provider as string
  ];
  const credentialKey = selectedProvider.env_key;
  const authMode = auth ? 'prepared-auth' : 'provider-env';
  if (
    !auth &&
    (typeof credentialKey !== 'string' ||
      !env[credentialKey]?.trim() ||
      selectedProvider.requires_openai_auth === true)
  )
    throw new Error(
      'Codex harness requires its owning authentication or an explicitly configured provider credential.',
    );
  const sourceDigest = auth ? createHash('sha256').update(auth).digest('hex') : null;
  let stamp: unknown;
  try {
    stamp = JSON.parse(await fs.readFile(authStamp, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Codex harness credential ownership metadata is invalid.');
  }
  if (
    stamp !== undefined &&
    (!stamp ||
      typeof stamp !== 'object' ||
      Array.isArray(stamp) ||
      Object.keys(stamp).length !== 3 ||
      (stamp as { version?: unknown }).version !== 1 ||
      !['prepared-auth', 'provider-env'].includes(String((stamp as { mode?: unknown }).mode)) ||
      !(
        (stamp as { sourceDigest?: unknown }).sourceDigest === null ||
        typeof (stamp as { sourceDigest?: unknown }).sourceDigest === 'string'
      ))
  )
    throw new Error('Codex harness credential ownership metadata is invalid.');
  const isolatedAuth = path.join(home, 'auth.json');
  const isolatedExists = await fs.stat(isolatedAuth).then(
    info => info.isFile(),
    () => false,
  );
  if (!auth) {
    // An explicitly configured provider credential is the only allowed source
    // here. Delete private native account state so it cannot become a fallback.
    await fs.rm(isolatedAuth, { force: true });
    await fs.rm(path.join(home, 'auth.prepared'), { force: true });
    await fs.writeFile(
      authStamp,
      `${JSON.stringify({ version: 1, mode: authMode, sourceDigest: null })}\n`,
      { mode: 0o600 },
    );
  } else if (
    !isolatedExists ||
    (stamp as { sourceDigest?: string } | undefined)?.sourceDigest !== sourceDigest ||
    (stamp as { mode?: string } | undefined)?.mode !== authMode
  ) {
    const temporaryAuth = path.join(home, 'auth.prepared');
    await fs.writeFile(temporaryAuth, auth, { mode: 0o600 });
    await fs.rename(temporaryAuth, isolatedAuth);
    await fs.writeFile(
      authStamp,
      `${JSON.stringify({ version: 1, mode: authMode, sourceDigest })}\n`,
      { mode: 0o600 },
    );
  }
  const platformEnv = Object.fromEntries(
    ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP']
      .filter(key => env[key] !== undefined)
      .map(key => [key, env[key]]),
  );
  // The locked Windows CLI creates tmp/arg0 helpers even for --version. Keep
  // that attestation outside the execution home, whose first-launch contents
  // must remain limited to the explicitly prepared authentication file.
  const attestationHome = await fs.mkdtemp(path.join(launchRoot, `${scope}.version-`));
  if (path.dirname(attestationHome) !== path.resolve(launchRoot) ||
      !path.basename(attestationHome).startsWith(`${scope}.version-`))
    throw new Error('Codex attestation home escaped its owning scope.');
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)(executable, ['--version'], {
      env: { ...platformEnv, CODEX_HOME: attestationHome, HOME: attestationHome, USERPROFILE: attestationHome,
        APPDATA: attestationHome, LOCALAPPDATA: attestationHome },
      cwd: attestationHome,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 4096,
    }));
  } finally {
    await fs.rm(attestationHome, { recursive: true, force: true });
  }
  assertCodexHarnessVersions(manifest, stdout);
  const launcher = path.join(launchRoot, `${scope}${process.platform === 'win32' ? '.cmd' : ''}`);
  let source: string;
  if (process.platform === 'win32') {
    if ([process.execPath, policyScript].some(value => /[\r\n"]/u.test(value)))
      throw new Error(
        'The managed Codex launcher path cannot be represented by Windows command forwarding.',
      );
    // cmd reads batch source in the system code page. Keep it ASCII-only and
    // let Windows' Unicode environment carry installation paths without a
    // global code-page change or a second command-string interpretation.
    source = '@echo off\r\n@setlocal DisableDelayedExpansion\r\n"%AGENT_RUNTIME_NODE_EXECUTABLE%" "%AGENT_RUNTIME_CODEX_POLICY_SCRIPT%" %*\r\n';
  } else {
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    source = `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(policyScript)} "$@"\n`;
  }
  await fs.writeFile(launcher, source, { mode: 0o700 });
  return {
    home,
    modelId,
    cliVersion: stdout.trim(),
    env: {
      ...input.agentProcessEnv,
      CODEX_CONFIG: JSON.stringify(routing),
      MODEL_PROVIDER: routing.model_provider as string,
      CODEX_PATH: launcher,
      CODEX_HOME: home,
      AGENT_RUNTIME_CODEX_HOME: home,
      AGENT_RUNTIME_CODEX_POLICY_VERSION: String(CODEX_HARNESS_POLICY_VERSION),
      AGENT_RUNTIME_CODEX_AUTH_SOURCE_MODE: authMode,
      AGENT_RUNTIME_CODEX_EXECUTABLE: executable,
      AGENT_RUNTIME_CODEX_ADAPTER_ENTRY: adapterEntry,
      AGENT_RUNTIME_CODEX_REQUIRED_CLI_VERSION: stdout.trim(),
      AGENT_RUNTIME_NODE_EXECUTABLE: process.execPath,
      AGENT_RUNTIME_CODEX_POLICY_SCRIPT: policyScript,
    },
  };
}

export async function prepareManagedCodexLaunch(input: ManagedAcpLaunchInput): Promise<ManagedAcpLaunch> {
  const launch = await prepareCodexHarnessLaunch({
    pluginRoot: input.pluginRoot,
    wrapperRoot: input.wrapperRoot,
    cwd: input.cwd,
    scopeKey: input.scopeKey ?? `catalog:${randomUUID()}`,
    modelId: input.modelId,
    agentProcessEnv: input.env,
  });
  const prepared: ManagedAcpLaunch = {
    command: input.command,
    env: { ...launch.env, AGENT_RUNTIME_CODEX_MODEL_ID: launch.modelId },
    policy: {
      target: 'codex',
      cliVersion: launch.cliVersion,
      adapterVersion: CODEX_HARNESS_ADAPTER_VERSION,
      policyVersion: CODEX_HARNESS_POLICY_VERSION,
    },
  };
  if (input.scopeKey && !input.scopeKey.startsWith('catalog:')) return prepared;

  const root = path.resolve(input.wrapperRoot, 'agent-runtimes/codex');
  const home = path.resolve(launch.home);
  if (!home.startsWith(`${root}${path.sep}`) || !/^[a-f0-9]{32}$/u.test(path.basename(home))) {
    throw new Error('The catalog runtime home escaped its owning scope.');
  }
  return {
    ...prepared,
    retire: async () => {
      await fs.rm(home, { recursive: true, force: true });
      await fs.rm(`${home}.auth-source.json`, { force: true });
      await fs.rm(launch.env.CODEX_PATH, { force: true });
    },
  };
}
