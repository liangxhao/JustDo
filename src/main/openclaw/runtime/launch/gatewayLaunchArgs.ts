import path from 'node:path';

export const WEB_FETCH_BROWSER_PROXY_ENV = 'OPENCLAW_WEB_FETCH_BROWSER_PROXY';
export const INCLUDE_PERSONAL_SKILLS_ENV = 'OPENCLAW_INCLUDE_PERSONAL_SKILLS';

export type GatewayLaunchArgsOptions = {
  port: number;
  token: string;
  isPackaged: boolean;
};

export const buildGatewayLaunchEnvironment = (
  env: NodeJS.ProcessEnv,
  options: { stateDir: string; platform?: NodeJS.Platform; windowsRuntimePath?: string },
): NodeJS.ProcessEnv => {
  const inherited = { ...env };
  const isWindows = (options.platform ?? process.platform) === 'win32';
  const runtimePath = isWindows ? options.windowsRuntimePath : undefined;
  for (const key of Object.keys(inherited)) {
    const normalizedKey = key.toUpperCase();
    if (
      normalizedKey === 'JUSTDO_APIKEY_BUILTIN_MODELS' ||
      normalizedKey === 'JUSTDO_APP_STARTED_AT_MS' ||
      normalizedKey === 'NODE_COMPILE_CACHE' ||
      normalizedKey === 'NODE_DISABLE_COMPILE_CACHE' ||
      normalizedKey === 'OPENCLAW_TTS_PREFS' ||
      normalizedKey === WEB_FETCH_BROWSER_PROXY_ENV ||
      (isWindows &&
        (normalizedKey === 'CHOKIDAR_USEPOLLING' || normalizedKey === 'CHOKIDAR_INTERVAL' ||
          normalizedKey === 'OPENCLAW_PATH_BOOTSTRAPPED')) ||
      (runtimePath && normalizedKey === 'PATH')
    ) {
      delete inherited[key];
    }
  }
  return {
    ...inherited,
    // Native PATH bootstrap would put stock npm and npx ahead of the managed shims.
    ...(runtimePath ? { PATH: runtimePath, Path: runtimePath, OPENCLAW_PATH_BOOTSTRAPPED: '1' } : {}),
    // Polling avoids Windows directory handles that block skill changes. Let
    // native owners choose their intervals: skills scan trees every 30 seconds,
    // while configuration files need faster observation. A shared short interval
    // keeps all skill roots scanning and starves interactive Gateway requests.
    ...(isWindows ? { CHOKIDAR_USEPOLLING: 'true' } : {}),
    // JustDo owns discovery, process supervision, and the WebChat-only channel
    // lifecycle for its embedded Gateway.
    OPENCLAW_DISABLE_BONJOUR: '1',
    OPENCLAW_EXEC_SHELL_SNAPSHOT: '0',
    OPENCLAW_NO_RESPAWN: '1',
    // OpenClaw's foreground compile-cache recovery can replace the serving
    // process independently of OPENCLAW_NO_RESPAWN. Main needs the native
    // Gateway itself to own the IPC channel and graceful shutdown.
    NODE_DISABLE_COMPILE_CACHE: '1',
    OPENCLAW_SKIP_CHANNELS: '1',
    [WEB_FETCH_BROWSER_PROXY_ENV]: '1',
    // The persistent top-level tts schema has no prefsPath field. This native
    // override keeps tool preferences inside this Gateway's managed state.
    OPENCLAW_TTS_PREFS: path.join(options.stateDir, 'speech-tools', 'preferences.json'),
    NO_COLOR: '1',
    FORCE_COLOR: '0',
  };
};

export const buildGatewayLaunchArgs = ({
  port,
  token,
  isPackaged,
}: GatewayLaunchArgsOptions): string[] => [
  'gateway',
  '--bind',
  'loopback',
  '--port',
  String(port),
  '--token',
  token,
  ...(isPackaged ? [] : ['--verbose']),
];
