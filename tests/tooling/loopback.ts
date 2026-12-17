import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';

/** Listen on an OS-assigned port that the Fetch client can actually reach. */
export async function listenOnFetchPort(server: Server, probePath: string) {
  for (let attempt = 0; attempt < 10; attempt++) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    try {
      const response = await fetch('http://127.0.0.1:' + address.port + probePath, { signal: AbortSignal.timeout(5000) });
      await response.body?.cancel();
      return address;
    } catch (error) {
      await new Promise<void>(done => {
        server.close(() => done());
        server.closeAllConnections();
      });
      if (!(error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port')) throw error;
    }
  }
  throw new Error('Could not allocate a port accepted by Fetch');
}
