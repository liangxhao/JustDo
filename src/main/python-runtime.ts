import { existsSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';

function pathKey(entry: string) {
  return normalize(entry.trim().replace(/^"(.*)"$/, '$1')).replace(/\\$/, '').toLowerCase();
}

export function pythonRuntime(packaged: boolean, inherited: NodeJS.ProcessEnv) {
  if (process.platform !== 'win32') return;
  const directory = packaged ? join(process.resourcesPath, 'python-win')
    : resolve(__dirname, '..', 'build', 'runtimes', 'python-win');
  const executable = join(directory, 'python.exe');
  if (!existsSync(executable)) return;

  const key = pathKey(directory);
  const entries = inherited.PATH?.split(';').filter(entry => pathKey(entry) !== key) ?? [];
  return {
    executable,
    shellEnv: { PATH: [directory, ...entries].join(';'), PATHEXT: inherited.PATHEXT || '.COM;.EXE;.BAT;.CMD' },
  };
}
