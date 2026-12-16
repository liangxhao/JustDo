import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from '@deepseek-ai/cordis';
import type { McpClientHost } from '@deepseek-ai/dsh-mcp-client';
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Installed } from '../../node/plugins/store.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import { type Credentials, prepareMcpTransport } from './mcp-transport.js';

const probeFetch = new AsyncLocalStorage<typeof fetch>();
const inheritedEnv = new Set(DEFAULT_INHERITED_ENV_VARS.map(name => name.toUpperCase()));

// The official probe uses the process fetch for HTTP without its own OAuth
// owner. Dispatch only that probe's requests through our existing MCP policy,
// then clear the scope before the policy calls the application's proxy fetch.
export function withMcpProbeFetch(fetchWithProxy: typeof fetch): typeof fetch {
  return (input, init) => {
    const target = probeFetch.getStore();
    return target ? probeFetch.exit(() => target(input, init)) : fetchWithProxy(input, init);
  };
}

export function createMcpProbe(ctx: Context, servers: readonly Installed[], credentials: Credentials,
  rules: readonly OutboundHeaderRule[]) {
  const entries = new Map(servers.map(entry => [entry.id, entry]));
  let host: Promise<McpClientHost> | undefined;
  return async (id: string, signal: AbortSignal) => {
    const entry = entries.get(id);
    if (!entry) throw new Error('MCP connection unavailable');
    const transport = prepareMcpTransport(entry, credentials, signal, rules);
    const service = await (host ??= import('@deepseek-ai/dsh-mcp-client').then(module => new module.McpClientHost(ctx)));
    // Probes do not publish a tool namespace. Use an internal valid name
    // independent of the display name accepted by the current plugin page.
    const options = { serverName: 'probe', startupTimeoutMs: 30_000 };
    const probe = transport.kind === 'http' ? probeFetch.run(transport.fetch, () => service.probe(
      service.validate({ ...options, transport: 'streamable-http', url: transport.url }, []), { signal },
    )) : service.probe(service.validate({
      ...options, transport: 'stdio', ...transport.options,
      // Harness defaults to a broader ambient env than the live stdio
      // transport. Blank those inherited values before layering in explicit env.
      env: {
        ...Object.fromEntries(Object.keys(process.env).filter(name => !inheritedEnv.has(name.toUpperCase()))
          .map(name => [name, ''])),
        ...transport.options.env,
      },
    }, []), { signal });
    const result = await probe;
    if (!result.ok || !result.closeConfirmed || result.cleanupError) throw new Error('MCP probe failed');
    return [...new Set(result.toolNames.map(name => name.slice(0, 128)))];
  };
}
