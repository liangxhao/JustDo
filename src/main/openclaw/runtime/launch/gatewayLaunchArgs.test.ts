import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildGatewayLaunchArgs, buildGatewayLaunchEnvironment } from './gatewayLaunchArgs';

const stateDir = path.resolve('语音配置 with spaces');
const preferencesPath = path.join(stateDir, 'speech-tools', 'preferences.json');

describe('buildGatewayLaunchEnvironment', () => {
  it('strips inherited built-in credentials regardless of Windows casing', () => {
    const env = buildGatewayLaunchEnvironment(
      {
        JUSTDO_APIKEY_BUILTIN_MODELS: 'old-secret',
        justdo_apikey_builtin_models: 'old-secret',
        PATH: 'runtime-bin',
      },
      { stateDir },
    );
    expect(Object.keys(env).some(key => key.toUpperCase() === 'JUSTDO_APIKEY_BUILTIN_MODELS')).toBe(
      false,
    );
    expect(env.PATH).toBe('runtime-bin');
  });

  it('preserves the base environment without legacy browser startup flags', () => {
    expect(
      buildGatewayLaunchEnvironment(
        {
          PATH: 'runtime-bin',
        },
        { stateDir, platform: 'linux' },
      ),
    ).toEqual({
      PATH: 'runtime-bin',
      OPENCLAW_DISABLE_BONJOUR: '1',
      OPENCLAW_EXEC_SHELL_SNAPSHOT: '0',
      OPENCLAW_NO_RESPAWN: '1',
      NODE_DISABLE_COMPILE_CACHE: '1',
      OPENCLAW_SKIP_CHANNELS: '1',
      OPENCLAW_WEB_FETCH_BROWSER_PROXY: '1',
      OPENCLAW_TTS_PREFS: preferencesPath,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    });
  });

  it('removes inherited app-start boundaries regardless of Windows casing', () => {
    expect(
      buildGatewayLaunchEnvironment(
        {
          PATH: 'runtime-bin',
          JUSTDO_APP_STARTED_AT_MS: '1',
          justdo_app_started_at_ms: '2',
        },
        { stateDir, platform: 'linux' },
      ),
    ).toEqual({
      PATH: 'runtime-bin',
      OPENCLAW_DISABLE_BONJOUR: '1',
      OPENCLAW_EXEC_SHELL_SNAPSHOT: '0',
      OPENCLAW_NO_RESPAWN: '1',
      NODE_DISABLE_COMPILE_CACHE: '1',
      OPENCLAW_SKIP_CHANNELS: '1',
      OPENCLAW_WEB_FETCH_BROWSER_PROXY: '1',
      OPENCLAW_TTS_PREFS: preferencesPath,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    });
  });

  it('uses the owned state directory for native tool preferences and removes inherited casing aliases', () => {
    const inherited = {
      OPENCLAW_TTS_PREFS: '/another-profile/preferences.json',
      openclaw_tts_prefs: '/another-profile/lowercase.json',
      PATH: 'runtime-bin',
    };
    const env = buildGatewayLaunchEnvironment(inherited, { stateDir });
    expect(env.OPENCLAW_TTS_PREFS).toBe(preferencesPath);
    expect(env).not.toHaveProperty('openclaw_tts_prefs');
    expect(inherited.OPENCLAW_TTS_PREFS).toBe('/another-profile/preferences.json');
    expect(env.PATH).toBe('runtime-bin');
  });

  it('sets one browser-proxy protocol flag for the managed process', () => {
    const env = buildGatewayLaunchEnvironment({
      OPENCLAW_WEB_FETCH_BROWSER_PROXY: '0',
      openclaw_web_fetch_browser_proxy: '0',
    }, { stateDir });
    expect(env.OPENCLAW_WEB_FETCH_BROWSER_PROXY).toBe('1');
    expect(env).not.toHaveProperty('openclaw_web_fetch_browser_proxy');
  });

  it('keeps the Gateway under host supervision despite inherited Node cache settings', () => {
    const inherited = {
      NODE_COMPILE_CACHE: 'host-cache',
      node_compile_cache: 'another-cache',
      node_disable_compile_cache: '0',
    };

    const env = buildGatewayLaunchEnvironment(inherited, { stateDir, platform: 'win32' });

    expect(Object.entries(env).filter(([key]) => key.toUpperCase().includes('COMPILE_CACHE')))
      .toEqual([['NODE_DISABLE_COMPILE_CACHE', '1']]);
    expect(inherited.NODE_COMPILE_CACHE).toBe('host-cache');
  });
});

describe('Windows Gateway file watching', () => {
  it('uses native polling options without modifying the host environment', () => {
    const inherited = { PATH: 'runtime-bin' };

    const env = buildGatewayLaunchEnvironment(inherited, {
      stateDir,
      platform: 'win32',
    });

    expect(env.CHOKIDAR_USEPOLLING).toBe('true');
    expect(env).not.toHaveProperty('CHOKIDAR_INTERVAL');
    expect(inherited).toEqual({ PATH: 'runtime-bin' });
  });

  it('replaces inherited polling settings and Windows casing aliases', () => {
    const env = buildGatewayLaunchEnvironment(
      {
        CHOKIDAR_USEPOLLING: 'false',
        chokidar_usepolling: '0',
        CHOKIDAR_INTERVAL: '1',
        chokidar_interval: '2',
      },
      { stateDir, platform: 'win32' },
    );

    expect(env.CHOKIDAR_USEPOLLING).toBe('true');
    expect(env).not.toHaveProperty('CHOKIDAR_INTERVAL');
    expect(env).not.toHaveProperty('chokidar_usepolling');
    expect(env).not.toHaveProperty('chokidar_interval');
  });

  it.each(['linux', 'darwin'] as const)('preserves watcher settings on %s', platform => {
    const env = buildGatewayLaunchEnvironment(
      { CHOKIDAR_USEPOLLING: 'false', CHOKIDAR_INTERVAL: '250' },
      { stateDir, platform },
    );

    expect(env.CHOKIDAR_USEPOLLING).toBe('false');
    expect(env.CHOKIDAR_INTERVAL).toBe('250');
  });
});

describe('buildGatewayLaunchArgs', () => {
  it('omits verbose mode for a packaged app', () => {
    expect(
      buildGatewayLaunchArgs({
        port: 42871,
        token: 'gateway-token',
        isPackaged: true,
      }),
    ).toEqual(['gateway', '--bind', 'loopback', '--port', '42871', '--token', 'gateway-token']);
  });

  it('enables verbose mode for development diagnostics', () => {
    expect(
      buildGatewayLaunchArgs({
        port: 42871,
        token: 'gateway-token',
        isPackaged: false,
      }),
    ).toContain('--verbose');
  });
});
