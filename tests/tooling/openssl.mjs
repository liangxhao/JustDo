import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export function findOpenSSL() {
  const paths = ['openssl'];
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    for (const folder of ['usr', 'mingw64']) paths.push(join(process.env.ProgramFiles, 'Git', folder, 'bin', 'openssl.exe'));
  }
  return paths.find(file => spawnSync(file, ['version'], { windowsHide: true, stdio: 'ignore' }).status === 0);
}
