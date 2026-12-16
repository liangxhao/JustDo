import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface McpAppLaunch {
  owner: string;
  tool: string;
  seq?: number;
  fileExtension?: string;
}

// Electron owns the visible view and its approval. This lease also binds calls
// in the Host to the connection and exact launch admitted by the Host.
export function mcpAppLeases() {
  const key = randomBytes(32);
  const digest = (launch: McpAppLaunch, resource?: string) => createHmac('sha256', key)
    .update(JSON.stringify([launch.owner, launch.tool, launch.seq ?? null, launch.fileExtension ?? null, resource ?? null])).digest();
  return {
    issue: (launch: McpAppLaunch, resource?: string) => digest(launch, resource).toString('hex'),
    accepts(launch: McpAppLaunch, lease: unknown, resource?: string) {
      return typeof lease === 'string' && /^[a-f0-9]{64}$/.test(lease) &&
        timingSafeEqual(digest(launch, resource), Buffer.from(lease, 'hex'));
    },
  };
}
