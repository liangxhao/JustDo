export interface LocalMcpGateway {
  port: number;
  isCurrent(): boolean;
}

export function isLocalMcpGatewayUrl(input: unknown, port: number): boolean {
  if (typeof input !== 'string' || input.length > 512) return false;
  const url = URL.parse(input);
  return Boolean(url && url.protocol === 'ws:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port || '80') === port &&
    url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password);
}
