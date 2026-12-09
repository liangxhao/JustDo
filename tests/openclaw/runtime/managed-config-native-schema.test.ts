import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { OpenClawConfigSync } from '../../../src/main/openclaw/config/openclawConfigSync';
import { OPENCLAW_MANAGED_TOOL_DENY } from '../../../src/main/openclaw/config/policies/executionPolicyProjection';
import type { ManagedSpeechModelSettings } from '../../../src/main/openclaw/config/speech/speechModelConfig';
import {
  clearActiveBuiltinModelCredential,
  inspectBuiltinModelCredential,
  setActiveBuiltinModelCredential,
} from '../../../src/main/providers/builtinModelCredential';
import { setStoreGetter } from '../../../src/main/providers/providerApiConfig';
import { AgentRuntimeThinkingLevel, createDefaultAgentRuntimeSettings } from '../../../src/shared/agents/agentRuntimeSettings';
import { BrowserMode } from '../../../src/shared/browser/browser';
import { BuiltinModelSyncReason } from '../../../src/shared/providers/builtinModels';
import { defaultLocalSpeechExtensionSettings } from '../../../src/shared/speech/localSpeechExtensionSettings';
import { defaultLocalSpeechSettings } from '../../../src/shared/speech/localSpeechSettings';

const electronFixture = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd(),
  getPath: () => electronFixture.userData,
} }));
vi.mock('../../../src/main/openclaw/runtime/launch/electronNodeRuntime', () => ({
  getBuiltinCredentialNodeRuntimeSource: () => ({
    executable: process.execPath, sha256: createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'),
  }),
}));
// Only the product inventory and Electron shell are fixtures. Projection, persisted JSON,
// target OpenClawSchema and native load-time legacy detection execute without replacements.
vi.mock('../../../src/main/plugins/extensions/openclawLocalExtensions', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/main/plugins/extensions/openclawLocalExtensions')>();
  const ids = ['browser', 'workboard', 'memory-core', 'code-mode-quickjs', 'openai', 'mxc',
    'document-extract', 'web-readability', 'tts-local-cli', 'skill-workshop'];
  return { ...actual,
    listBundledOpenClawExtensionIds: () => ids,
    inspectBundledOpenClawExtensions: () => ({ complete: true, ids }),
    hasBundledOpenClawExtension: (id: string) => ids.includes(id) || actual.listLocalOpenClawExtensionIds().includes(id),
  };
});

const runtime = path.resolve(process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR ??
  'build/runtimes/openclaw/win-x64');
const targetVersion = `v${JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')).openclaw.version.replace(/^v/u, '')}`;
const executable = path.join(runtime, 'node-runtime', process.platform === 'win32' ? 'node.exe' : 'bin/node');
const nativeAvailable = fs.existsSync(executable) && fs.existsSync(path.join(runtime, 'gateway.asar'));
const required = process.env.OPENCLAW_REQUIRE_MANAGED_CONFIG_CONTRACTS === '1';
if ((required || process.env.OPENCLAW_TEST_NATIVE_RUNTIME_DIR) && !nativeAvailable)
  throw new Error('The explicitly required immutable config-validation runtime is unavailable.');

const directories: string[] = [];
const temporary = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-config-schema-'));
  directories.push(directory);
  return directory;
};
beforeEach(() => { electronFixture.userData = temporary(); });
afterEach(() => {
  clearActiveBuiltinModelCredential();
  setStoreGetter(() => null);
  for (const directory of directories.splice(0)) {
    expect(path.dirname(directory)).toBe(os.tmpdir());
    expect(path.basename(directory)).toMatch(/^managed-config-schema-/);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
type Assessment = {
  label: string; schemaSuccess: boolean; schemaIssues: { path: string; keys?: string[] }[];
  pluginValidation?: { ok: boolean; issues: { path: string; message: string }[] };
  legacyIssues: { path: string; message: string }[];
  reloadPlan?: { changedPaths: string[]; restartGateway: boolean; restartReasons: string[];
    hotReasons: string[]; restartServices: string[]; reloadPlugins: boolean;
    refreshHooksPolicy: boolean; reloadInternalHooks: boolean };
};
function assess(cases: { label: string; config: unknown; previousConfig?: unknown; validatePlugins?: boolean }[]): Assessment[] {
  const directory = temporary();
  const input = path.join(directory, 'cases.json');
  fs.writeFileSync(input, JSON.stringify(cases));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^OPENCLAW_/i.test(name) && !/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE)$/i.test(name)));
  const output = execFileSync(executable, [
    path.resolve('tests/openclaw/runtime/managed-config-validation.native-probe.mjs'), runtime, input,
  ], { encoding: 'utf8', windowsHide: true, timeout: 60_000,
    env: { ...env, OPENCLAW_HOME: directory, OPENCLAW_STATE_DIR: directory,
      OPENCLAW_CONFIG_PATH: path.join(directory, 'openclaw.json') } });
  const line = output.split(/\r?\n/).find(value => value.startsWith('NATIVE_MANAGED_CONFIG='));
  expect(line).toBeDefined();
  const parsed = JSON.parse(line!.slice('NATIVE_MANAGED_CONFIG='.length));
  expect(parsed.identity.version).toBe(targetVersion);
  expect(parsed.identity.nodeVersion).toBe('v24.22.1');
  return parsed.results;
}
const retainedWorkshop = { autonomous: { mode: 'auto' }, maxSkillBytes: 60_000 };
function retainedConfig(canonicalVoice: boolean) {
  return {
    agents: { ownership: 'explicit', entries: { main: {} } },
    tools: { deny: ['web_search', 'tts', 'skill_workshop'], fs: { workspaceOnly: true }, exec: { mode: 'ask' } },
    transcripts: { enabled: true, autoStart: [
      { providerId: 'discord-voice', guildId: 'guild', channelId: 'voice' },
    ] },
    skills: { entries: { 'private-skill': { enabled: false } }, workshop: structuredClone(retainedWorkshop) },
    plugins: { entries: { 'agent-team': { enabled: false }, 'swarm-workflow': { enabled: false },
      'stt-local-cli': { enabled: false }, 'tts-local-cli': { enabled: false } } },
    cron: { skipMissedJobs: false },
    tts: { auto: 'off', provider: 'openai',
      maxTextLength: 1400, timeoutMs: 25_000,
      providers: { openai: { baseUrl: 'http://speech.example.test/v1', model: 'internal-speech',
        ...(canonicalVoice ? { speakerVoice: 'chosen-current', speakerVoiceId: 'current-id' } : {}) } },
      personas: { narrator: { label: 'Retained narrator', providers: { openai: {
        ...(canonicalVoice ? { speakerVoice: 'current-narrator' } : {}),
      } } } },
    },
  };
}
const nativeTest = test.skipIf(!nativeAvailable);

nativeTest('agent settings and working directory changes use the native hot-reload path', () => {
  const directory = temporary();
  const configPath = path.join(directory, 'openclaw.json');
  let settings = createDefaultAgentRuntimeSettings();
  let workingDirectory = path.join(directory, 'project');
  setStoreGetter(() => ({ get: () => ({
    model: { defaultModel: 'chat', defaultModelProvider: 'internal' },
    providers: { internal: { enabled: true, apiKey: 'synthetic-key',
      baseUrl: 'http://models.example.test/v1', models: [{ id: 'chat' }] } },
  }) }) as never);
  const sync = new OpenClawConfigSync({
    engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
      getDesiredVersion: () => targetVersion.slice(1) },
    getCoworkConfig: () => ({ workingDirectory,
      executionMode: 'local', agentEngine: 'openclaw' }),
    getAgentRuntimeSettings: () => settings,
    getBrowserMode: () => BrowserMode.User,
  } as never);
  expect(sync.sync('startup')).toMatchObject({ ok: true, configChanged: true });
  const previousConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  settings = {
    ...settings,
    agent: { ...settings.agent, thinking: AgentRuntimeThinkingLevel.Low },
  };
  expect(sync.sync('settings')).toMatchObject({ ok: true, configChanged: true });
  const settingsConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const [previousModel] = previousConfig.models.providers.internal.models;
  const { supportsReasoningEffort, ...updatedCompat } = previousModel.compat;
  expect(supportsReasoningEffort).toBe(false);
  expect(settingsConfig.models.providers.internal.models).toEqual([{ ...previousModel, compat: updatedCompat }]);
  expect(sync.sync('settings')).toMatchObject({ ok: true, configChanged: false });

  workingDirectory = path.join(directory, 'other-project');
  expect(sync.sync('cowork-config-change')).toMatchObject({ ok: true, configChanged: true });
  const workspaceConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  const [settingsResult, workspaceResult] = assess([
    { label: 'default thinking level', config: settingsConfig, previousConfig },
    { label: 'default working directory', config: workspaceConfig, previousConfig: settingsConfig },
  ]);
  expect(settingsResult.schemaSuccess, JSON.stringify(settingsResult.schemaIssues)).toBe(true);
  expect(settingsResult.reloadPlan).toMatchObject({
    changedPaths: ['models.providers.internal.models', 'agents.defaults.thinkingDefault'],
    restartGateway: false,
    restartReasons: [],
  });
  expect(workspaceResult.schemaSuccess, JSON.stringify(workspaceResult.schemaIssues)).toBe(true);
  expect(workspaceResult.reloadPlan).toMatchObject({
    changedPaths: ['agents.defaults.cwd'],
    restartGateway: false,
    refreshHooksPolicy: false,
    reloadInternalHooks: false,
  });
}, 120_000);

nativeTest.each([false, true])('built-in login and logout stay hot-reloadable with custom provider=%s', custom => {
  const directory = temporary();
  const configPath = path.join(directory, 'openclaw.json');
  let signedIn = false;
  const customProviders = custom ? { internal: {
    enabled: true, apiKey: 'synthetic-custom-key', baseUrl: 'http://custom.example.test/v1',
    models: [{ id: 'custom-chat' }],
  } } : {};
  setStoreGetter(() => ({ get: () => ({
    model: signedIn ? { defaultModel: 'builtin-chat', defaultModelProvider: 'builtin_models' }
      : custom ? { defaultModel: 'custom-chat', defaultModelProvider: 'internal' } : {},
    providers: { ...customProviders, ...(signedIn ? { builtin_models: {
      enabled: true, apiKey: '', baseUrl: 'http://builtin.example.test/v1',
      models: [{ id: 'builtin-chat' }], embeddingModels: [{ id: 'builtin-embedding' }],
    } } : {}) },
  }) }) as never);
  const sync = new OpenClawConfigSync({
    engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
      getDesiredVersion: () => targetVersion.slice(1) },
    getCoworkConfig: () => ({ workingDirectory: path.join(directory, 'project'),
      executionMode: 'local', agentEngine: 'openclaw' }),
    getAgents: () => [], getBrowserMode: () => BrowserMode.User,
  } as never);
  expect(sync.sync('startup').ok).toBe(true);
  const read = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
  let previousConfig = read();
  const initialGateway = previousConfig.gateway;
  const initialEnvironment = sync.collectGatewayLaunchEnvVars();
  const cases = [];
  for (const reason of [BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout,
    BuiltinModelSyncReason.AuthLogin]) {
    signedIn = reason === BuiltinModelSyncReason.AuthLogin;
    if (signedIn) {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const accessToken = [encode({ alg: 'RS256' }), encode({
        iss: 'https://login.example.test', aud: 'justdo-litellm', sub: 'reload@example.test',
        iat: now, exp: now + 300, jti: 'reload-fixture',
      }), 'fixture-signature'].join('.');
      setActiveBuiltinModelCredential(inspectBuiltinModelCredential(accessToken, 'reload@example.test').credential!);
    } else clearActiveBuiltinModelCredential();
    expect(sync.sync(reason)).toMatchObject({ ok: true, configChanged: true });
    const config = read();
    expect(config.gateway).toEqual(initialGateway);
    if (!signedIn) expect(config.plugins).toEqual(previousConfig.plugins);
    expect(sync.collectGatewayLaunchEnvVars()).toEqual(initialEnvironment);
    expect(config.memory.search.enabled).toBe(signedIn);
    expect(Boolean(config.models.providers?.builtin_models)).toBe(signedIn);
    expect(Boolean(config.models.providers?.internal)).toBe(custom);
    // Authentication preserves an already selected custom default.
    expect(config.agents.defaults.model?.primary).toBe(custom ? 'internal/custom-chat'
      : signedIn ? 'builtin_models/builtin-chat' : undefined);
    expect(sync.sync(reason)).toMatchObject({ ok: true, configChanged: false });
    cases.push({ label: `${reason} with custom=${custom}`, config, previousConfig });
    previousConfig = config;
  }
  for (const result of assess(cases)) {
    expect(result.schemaSuccess, result.label + ': ' + JSON.stringify(result.schemaIssues)).toBe(true);
    expect(result.legacyIssues, result.label).toEqual([]);
    expect(result.reloadPlan, result.label).toMatchObject({ restartGateway: false, restartReasons: [] });
    expect(result.reloadPlan!.changedPaths.some(value => value.startsWith('models.'))).toBe(true);
    expect(result.reloadPlan!.restartServices).toContain('memory-core-index');
    if (result.label.startsWith(BuiltinModelSyncReason.AuthLogout)) {
      expect(result.reloadPlan!.reloadPlugins).toBe(false);
    }
  }
}, 120_000);

nativeTest('native schema and load-time validation reject unsupported external workshop and TTS inputs', () => {
  const base = { agents: { ownership: 'explicit', entries: { main: {} } } };
  const withWorkshop = (config: Record<string, unknown>) => ({ ...base,
    meta: { migrations: { skillWorkshopPlugin: true } }, plugins: { entries: { 'skill-workshop': { config } } },
  });
  const cases = [
    { label: 'current canonical', validatePlugins: true, config: { ...withWorkshop(retainedWorkshop), tts: { auto: 'off',
      provider: 'openai', providers: { openai: { speakerVoice: 'current' } } } } },
    { label: 'retired core workshop', config: { ...base, skills: { workshop: retainedWorkshop } } },
    { label: 'approvalPolicy', validatePlugins: true, config: withWorkshop({ approvalPolicy: 'manual' }) },
    { label: 'maxPending', validatePlugins: true, config: withWorkshop({ maxPending: 12 }) },
    { label: 'tts.enabled', config: { ...base, tts: { enabled: true } } },
    ...['voice', 'voiceName', 'voiceId'].map(key => ({ label: 'provider.' + key,
      config: { ...base, tts: { providers: { openai: { [key]: 'obsolete' } } } } })),
    ...['voice', 'voiceName', 'voiceId'].map(key => ({ label: 'persona.' + key,
      config: { ...base, tts: { personas: { narrator: { providers: { openai: { [key]: 'obsolete' } } } } } } })),
    { label: 'tts.prefsPath', config: { ...base, tts: { prefsPath: 'external-preferences.json' } } },
  ];
  const results = assess(cases);
  expect(results[0]).toMatchObject({ schemaSuccess: true, legacyIssues: [], pluginValidation: { ok: true, issues: [] } });
  expect(results[1]).toMatchObject({ schemaSuccess: false,
    schemaIssues: [expect.objectContaining({ path: 'skills', keys: ['workshop'] })] });
  for (const result of results.slice(2, 4)) {
    expect(result.schemaSuccess, result.label).toBe(true);
    expect(result.pluginValidation, result.label).toMatchObject({ ok: false,
      issues: expect.arrayContaining([expect.objectContaining({
        path: expect.stringMatching(/^plugins\.entries\.skill-workshop\.config/),
        message: expect.stringContaining(result.label),
      })]),
    });
  }
  for (const result of results.slice(4, -1)) {
    expect(result.schemaSuccess, result.label).toBe(true);
    expect(result.legacyIssues, result.label).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'tts', message: expect.stringMatching(/legacy/) }),
    ]));
  }
  expect(results.at(-1)).toMatchObject({ label: 'tts.prefsPath', schemaSuccess: false });
}, 90_000);

nativeTest('preserving unsupported external fields during synchronization does not establish native admission', () => {
  const directory = temporary();
  const configPath = path.join(directory, 'openclaw.json');
  const existing = retainedConfig(true);
  Object.assign(existing.skills.workshop, { approvalPolicy: 'manual', maxPending: 12 });
  Object.assign(existing.tts, { prefsPath: path.join(directory, 'external-preferences.json') });
  fs.writeFileSync(configPath, JSON.stringify(existing));
  setStoreGetter(() => ({ get: () => ({}) }) as never);
  const sync = new OpenClawConfigSync({
    engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
      getDesiredVersion: () => targetVersion.slice(1) },
    getCoworkConfig: () => ({ workingDirectory: path.join(directory, 'project'),
      executionMode: 'local', agentEngine: 'openclaw' }),
    getAgents: () => [], getBrowserMode: () => BrowserMode.User,
  } as never);

  expect(sync.sync('startup')).toMatchObject({ ok: true });

  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(config.skills).not.toHaveProperty('workshop');
  expect(config.plugins.entries['skill-workshop'].config).toEqual(retainedWorkshop);
  expect(config.meta.migrations.skillWorkshopPlugin).toBe(true);
  expect(config.tts.prefsPath).toBe((existing.tts as Record<string, unknown>).prefsPath);
  const [result] = assess([{ label: 'unsupported external configuration preserved', config }]);
  expect(result.schemaSuccess).toBe(false);
  const rejectedKeys = result.schemaIssues.flatMap(issue => issue.keys ?? []);
  expect(rejectedKeys).toEqual(['prefsPath']);
}, 90_000);

nativeTest('full and minimal model projections preserve valid native settings without generating retired TTS keys', () => {
  const cases: { label: string; config: unknown }[] = [];
  for (const mode of ['full-login', 'full-logout', 'minimal-logout', 'minimal-startup'] as const) {
    for (const canonicalVoice of [false, true]) {
      clearActiveBuiltinModelCredential();
      const directory = temporary();
      const configPath = path.join(directory, 'openclaw.json');
      const existing = retainedConfig(canonicalVoice);
      Object.assign(existing.agents, { defaults: { heartbeat: { every: '0m' } } });
      Object.assign(existing.agents.entries.main, { heartbeat: { every: '0m' } });
      Object.assign(existing.plugins.entries['agent-team'], { hooks: { allowPromptInjection: canonicalVoice } });
      fs.writeFileSync(configPath, JSON.stringify(existing));
      if (mode === 'full-login') {
        const now = Math.floor(Date.now() / 1000);
        const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const accessToken = [encode({ alg: 'RS256', kid: 'fixture' }), encode({
          iss: 'https://login.example.test', aud: 'justdo-litellm', sub: 'schema@example.test',
          iat: now, exp: now + 300, jti: 'schema-fixture',
        }), 'fixture-signature'].join('.');
        setActiveBuiltinModelCredential(inspectBuiltinModelCredential(accessToken, 'schema@example.test').credential!);
      }
      const providerId = mode === 'full-login' ? 'builtin_models' : 'custom-provider';
      const appConfig = mode.startsWith('full') ? {
        model: { defaultModel: 'chat-fixture', defaultModelProvider: providerId },
        providers: { [providerId]: { enabled: true, apiKey: mode === 'full-login' ? '' : 'synthetic-custom-key',
          baseUrl: 'http://models.example.test/v1', apiFormat: 'openai',
          models: [{ id: 'chat-fixture' }] } },
      } : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const sync = new OpenClawConfigSync({
        engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
          getDesiredVersion: () => targetVersion.slice(1) },
        getCoworkConfig: () => ({ workingDirectory: path.join(directory, '工作目录 with spaces'),
          executionMode: 'local', agentEngine: 'openclaw' }),
        getAgents: () => [], getBrowserMode: () => BrowserMode.User,
        getSpeechOutputState: () => ({ enabled: true, mode: 'online' }),
      } as never);
      const reason = mode === 'full-login' ? BuiltinModelSyncReason.AuthLogin
        : mode === 'minimal-startup' ? 'startup' : BuiltinModelSyncReason.AuthLogout;
      if (reason === BuiltinModelSyncReason.AuthLogout) {
        expect(sync.sync(BuiltinModelSyncReason.AuthLogin), mode).toMatchObject({ ok: true });
      }
      expect(sync.sync(reason), mode).toMatchObject({ ok: true });
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.skills, mode).not.toHaveProperty('workshop');
      expect(config.plugins.entries['skill-workshop'].config, mode).toEqual(retainedWorkshop);
      expect(config.meta.migrations.skillWorkshopPlugin, mode).toBe(true);
      expect(config.skills.entries['private-skill']).toEqual({ enabled: false });
      expect(config.plugins.entries['agent-team'].enabled).toBe(false);
      expect(config.plugins.entries['agent-team'].hooks).toEqual({ allowPromptModification: canonicalVoice });
      expect(config.agents.defaults).not.toHaveProperty('heartbeat');
      expect(config.agents.entries.main).not.toHaveProperty('heartbeat');
      expect(config.plugins.entries['swarm-workflow'].enabled).toBe(false);
      expect(config.plugins.entries['stt-local-cli'].enabled).toBe(false);
      expect(config.plugins.entries['tts-local-cli'].enabled).toBe(false);
      expect(config.tools.deny).toContain('web_search');
      expect(config.tools.deny).toEqual([...OPENCLAW_MANAGED_TOOL_DENY, 'computer']);
      expect(config.transcripts).toEqual({ enabled: false });
      expect(config.tools.fs.workspaceOnly).toBe(true);
      expect(config.tools.exec.mode).toBe('ask');
      expect(config.cron.skipMissedJobs).toBe(false);
      expect(config.agents.defaults.embeddedAgent.cyberFailover.mode).toBe('off');
      expect(config.tts).toMatchObject({ auto: 'off', provider: 'openai',
        maxTextLength: 1400, timeoutMs: 25_000 });
      expect(config.tts).not.toHaveProperty('enabled');
      expect(config.tts).not.toHaveProperty('prefsPath');
      const selected = config.tts.providers.openai;
      expect(selected).toMatchObject({ baseUrl: 'http://speech.example.test/v1', model: 'internal-speech' });
      for (const key of ['voice', 'voiceName', 'voiceId']) {
        expect(selected).not.toHaveProperty(key);
        expect(config.tts.personas.narrator.providers.openai).not.toHaveProperty(key);
      }
      expect(selected.speakerVoice).toBe(canonicalVoice ? 'chosen-current' : undefined);
      expect(selected.speakerVoiceId).toBe(canonicalVoice ? 'current-id' : undefined);
      expect(config.tts.personas.narrator.label).toBe('Retained narrator');
      expect(config.tts.personas.narrator.providers.openai.speakerVoice).toBe(canonicalVoice ? 'current-narrator' : undefined);
      if (mode === 'full-login') {
        expect(config.models.providers.builtin_models.apiKey).toEqual({ source: 'exec', provider: 'justdo_login', id: 'X-ACCESS-JWT' });
        expect(config.models.providers.builtin_models.request).toEqual({ allowPrivateNetwork: true });
        expect(config.agents.defaults.model.primary).toBe('builtin_models/chat-fixture');
      } else {
        expect(config.models.providers?.builtin_models).toBeUndefined();
        if (mode === 'full-logout') {
          expect(config.models.providers['custom-provider']).toBeDefined();
          expect(config.models.providers['custom-provider'].request).toEqual({ allowPrivateNetwork: true });
          expect(config.agents.defaults.model.primary).toBe('custom-provider/chat-fixture');
        }
      }
      // Replaying configuration synchronization is observation/projection, not a model or file mutation RPC.
      expect(sync.sync(reason).ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(config);
      cases.push({ label: mode + (canonicalVoice ? ' canonical voice retained' : ' optional voice omitted'), config });
    }
  }
  for (const result of assess(cases)) {
    expect(result.schemaSuccess, result.label + ': ' + JSON.stringify(result.schemaIssues)).toBe(true);
    expect(result.legacyIssues, result.label).toEqual([]);
  }
}, 120_000);

nativeTest('full and minimal speech projections keep preferences outside valid native TTS configuration', () => {
  const cases: { label: string; config: unknown }[] = [];
  for (const mode of ['full-login', 'full-logout', 'minimal-logout', 'minimal-startup'] as const) {
    clearActiveBuiltinModelCredential();
    const directory = temporary();
    const configPath = path.join(directory, 'openclaw.json');
    const existing = retainedConfig(true);
    fs.writeFileSync(configPath, JSON.stringify(existing));
    if (mode === 'full-login') {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const accessToken = [encode({ alg: 'RS256', kid: 'fixture' }), encode({
        iss: 'https://login.example.test', aud: 'justdo-litellm', sub: 'schema@example.test',
        iat: now, exp: now + 300, jti: 'speech-schema-fixture',
      }), 'fixture-signature'].join('.');
      setActiveBuiltinModelCredential(inspectBuiltinModelCredential(accessToken, 'schema@example.test').credential!);
    }
    const providerId = mode === 'full-login' ? 'builtin_models' : 'custom-provider';
    const appConfig = mode.startsWith('full') ? {
      model: { defaultModel: 'chat-fixture', defaultModelProvider: providerId },
      providers: { [providerId]: { enabled: true, apiKey: mode === 'full-login' ? '' : 'synthetic-key',
        baseUrl: 'http://models.example.test/v1', apiFormat: 'openai', models: [{ id: 'chat-fixture' }] } },
    } : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const online = mode !== 'minimal-startup';
    const missing = mode === 'minimal-logout';
    const speech: ManagedSpeechModelSettings = {
      language: 'zh',
      extensions: { ...defaultLocalSpeechExtensionSettings,
        sttMode: online ? 'online' : 'local', onlineSttModelRef: 'internal/asr',
        ttsMode: online ? 'online' : 'local', onlineTtsModelRef: 'internal/tool', onlineTtsVoice: 'tool-voice' },
      voice: { ...defaultLocalSpeechSettings, synthesisMode: online ? 'online' : 'local',
        onlineTtsModelRef: 'internal/tool', onlineTtsVoice: 'tool-voice' },
      recognitionModels: { providers: missing ? {} : { internal: { displayName: 'Internal ASR',
        baseUrl: 'http://asr.example.test/v1', apiKey: '', models: [{ id: 'asr', name: 'ASR' }] } } },
      synthesisModels: { providers: missing ? {} : { internal: { displayName: 'Internal speech',
        baseUrl: 'http://tts.example.test/v1', apiKey: mode === 'full-login' ? 'synthetic-speech-key' : '',
        models: [{ id: 'tool', name: 'Speech', voices: [{ id: 'tool-voice', name: 'Voice' }] }] } } },
    };
    const sync = new OpenClawConfigSync({
      engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
        getDesiredVersion: () => targetVersion.slice(1) },
      getCoworkConfig: () => ({ workingDirectory: path.join(directory, 'project'), executionMode: 'local', agentEngine: 'openclaw' }),
      getAgents: () => [], getBrowserMode: () => BrowserMode.User,
      getSpeechOutputState: () => ({ enabled: false, mode: 'local' }),
      getSpeechModelSettings: () => speech,
    } as never);
    const reason = mode === 'full-login' ? BuiltinModelSyncReason.AuthLogin
      : mode === 'minimal-startup' ? 'startup' : BuiltinModelSyncReason.AuthLogout;
    if (reason === BuiltinModelSyncReason.AuthLogout) {
      expect(sync.sync(BuiltinModelSyncReason.AuthLogin), mode).toMatchObject({ ok: true });
    }
    const result = sync.sync(reason);
    expect(result.ok, `${mode}: ${result.error ?? 'configuration projection'}`).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tts, mode).not.toHaveProperty('prefsPath');
    expect(config.tts).toMatchObject({ auto: 'off', provider: 'tts-local-cli', persona: 'assistant-speech',
      personas: { 'assistant-speech': { provider: 'tts-local-cli', fallbackPolicy: 'fail' } } });
    expect(config.plugins.entries['stt-local-cli'].enabled).toBe(false);
    expect(config.plugins.entries['tts-local-cli'].enabled).toBe(false);
    cases.push({ label: mode + ' actual speech projection', config });
  }
  for (const result of assess(cases)) {
    expect(result.schemaSuccess, result.label + ': ' + JSON.stringify(result.schemaIssues)).toBe(true);
    expect(result.legacyIssues, result.label).toEqual([]);
  }
}, 120_000);

nativeTest('generic speech bindings survive full and minimal configuration sync without voice-call', () => {
  const cases: { label: string; config: unknown }[] = [];
  for (const withChatModel of [false, true]) {
    const directory = temporary();
    const configPath = path.join(directory, 'openclaw.json');
    setStoreGetter(() => ({ get: () => withChatModel ? {
      model: { defaultModel: 'chat', defaultModelProvider: 'internal' },
      providers: { internal: { enabled: true, apiKey: 'synthetic-chat-key',
        baseUrl: 'http://models.example.test/v1', models: [{ id: 'chat' }] } },
    } : {} }) as never);
    const speech: ManagedSpeechModelSettings = {
      language: 'zh',
      extensions: defaultLocalSpeechExtensionSettings,
      voice: { ...defaultLocalSpeechSettings, inputEnabled: true,
        recognitionMode: 'online', onlineAsrModelRef: 'internal/asr', onlineAsrBindingId: 'live',
        outputEnabled: true, synthesisMode: 'online',
        onlineTtsModelRef: 'internal/reader', onlineTtsBindingId: 'read',
        onlineTtsVoiceSelection: { kind: 'preset', voiceId: 'voice-1' },
        realtimeEnabled: true, realtimeModelRef: 'internal/voice', realtimeBindingId: 'duplex',
        realtimeVoiceSelection: { kind: 'preset', voiceId: 'voice-1' } },
      recognitionModels: { providers: { internal: {
        baseUrl: 'wss://asr.example.test/v1', apiKey: '', models: [{ id: 'asr', name: 'ASR',
          bindings: [{ id: 'live', protocolId: 'openai-transcription-realtime' }] }],
      } } },
      synthesisModels: { providers: { internal: {
        baseUrl: 'http://tts.example.test/v1', apiKey: '',
        models: [{ id: 'reader', name: 'Reader', voices: [{ id: 'voice-1', name: 'Voice' }], bindings: [{ id: 'read',
          protocolId: 'openai-speech-http', voicePolicy: 'preset' }] }],
      } } },
      realtimeModels: { providers: { internal: {
        baseUrl: 'wss://voice.example.test/v1', apiKey: '',
        models: [{ id: 'voice', name: 'Duplex', bindings: [{ id: 'duplex', protocolId: 'openai-voice-realtime',
          inputTranscriptionModel: 'configured-transcriber' }], voices: [{ id: 'voice-1', name: 'Voice' }] }],
      } } },
    };
    const sync = new OpenClawConfigSync({
      engineManager: { getConfigPath: () => configPath, getStateDir: () => directory,
        getDesiredVersion: () => targetVersion.slice(1) },
      getCoworkConfig: () => ({ workingDirectory: path.join(directory, 'project'),
        executionMode: 'local', agentEngine: 'openclaw' }),
      getAgents: () => [], getBrowserMode: () => BrowserMode.User,
      getSpeechModelSettings: () => speech,
    } as never);
    for (const reason of ['startup', 'settings']) {
      expect(sync.sync(reason)).toMatchObject({ ok: true });
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.plugins.entries).not.toHaveProperty('voice-call');
      expect(config.plugins.entries.openai).toMatchObject({ enabled: true, config: {
        transcription: { baseUrl: 'wss://asr.example.test/v1', model: 'asr', apiKey: '' },
      } });
      expect(config.plugins.entries['runtime-services'].config.replySpeech).toMatchObject({
        baseUrl: 'http://tts.example.test/v1', model: 'reader', apiKey: '',
        protocolId: 'openai-speech-http', voiceSelection: { kind: 'preset', voiceId: 'voice-1' },
        configurationId: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(config.plugins.entries['runtime-services'].config.replySpeech.speakerVoice).toBe('voice-1');
      expect(config.plugins.entries.openai.config.realtimeVoice).toMatchObject({
        baseUrl: 'wss://voice.example.test/v1', model: 'voice', speakerVoice: 'voice-1',
        inputTranscriptionModel: 'configured-transcriber',
      });
      expect(config.talk.realtime).toMatchObject({ provider: 'openai', transport: 'gateway-relay', consultRouting: 'force-agent-consult' });
      cases.push({ label: `${withChatModel ? 'full' : 'minimal'} ${reason} speech`, config });
    }
    speech.voice = { ...(speech.voice as object), inputEnabled: false, outputEnabled: false, realtimeEnabled: false };
    expect(sync.sync('settings')).toMatchObject({ ok: true });
    const disabled = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(disabled.plugins.entries.openai.config.transcription).toBeNull();
    expect(disabled.plugins.entries['runtime-services'].config.replySpeech).toBeNull();
    expect(disabled.plugins.entries.openai.config).not.toHaveProperty('realtimeVoice');
    cases.push({ label: `${withChatModel ? 'full' : 'minimal'} disabled speech`, config: disabled });
  }
  for (const result of assess(cases)) {
    expect(result.schemaSuccess, result.label + ': ' + JSON.stringify(result.schemaIssues)).toBe(true);
    expect(result.legacyIssues, result.label).toEqual([]);
  }
}, 120_000);
