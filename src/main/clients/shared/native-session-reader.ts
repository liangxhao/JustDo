import { execFile } from 'node:child_process';
import { join } from 'node:path';

import type { NativeSessionCursor, NativeSessionEncoding, NativeSessionQuery, NativeSessionReply } from '../../../shared/native-session-reader.js';

// Callers supply a profile authorized by Main. Renderer IDs must be resolved
// to a registered native session before invoking this service.
export class NativeSessionReader {
  constructor(private readonly nodePath: string, private readonly entry = join(__dirname, 'official-sessions.mjs')) {}

  listPage(home: string, cursor?: NativeSessionCursor, encoding: NativeSessionEncoding = 'auto', limit = 40) {
    return this.query({ kind: 'catalog', home, encoding, cursor, limit });
  }

  read(home: string, id: string, encoding: NativeSessionEncoding = 'auto', chromeView = false) {
    return this.query({ kind: 'read', home, encoding, id, ...(chromeView && { chromeView: true }) });
  }

  preview(home: string, id: string, messageId: string | number, index: number, encoding: NativeSessionEncoding = 'auto') {
    return this.query({ kind: 'preview', home, encoding, id, messageId, index });
  }

  private query<Query extends NativeSessionQuery>(request: Query): Promise<NativeSessionReply[Query['kind']]> {
    return new Promise((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        TMPDIR: process.env.TMPDIR,
      };
      const unavailable = () => new Error('Unable to read the selected session profile.');
      const child = execFile(this.nodePath, ['--max-old-space-size=384', this.entry], {
        env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 35_000, windowsHide: true,
      }, (error, stdout) => {
        if (error) return reject(unavailable());
        try {
          const result = JSON.parse(stdout) as { result: NativeSessionReply[Query['kind']] };
          resolve(result.result);
        } catch { reject(unavailable()); }
      });
      child.stdin?.on('error', () => reject(unavailable()));
      child.stdin?.end(JSON.stringify(request));
    });
  }
}
