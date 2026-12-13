export const ProxyChannel = 'network:proxy';

export type ProxyScope = 'application' | 'browser';
export interface ProxyConfig {
  mode: 'direct' | 'system' | 'manual';
  url: string;
  bypass: string;
  username?: string;
  /** Write-only. An empty password retains a credential for the same proxy and user. */
  password?: string;
  hasPassword?: boolean;
}
export type ProxySettings = Record<ProxyScope, ProxyConfig>;

export function normalizeProxy(scope: ProxyScope, raw: unknown): ProxyConfig {
  const { mode, url, bypass, username, password, hasPassword } = (raw ?? {}) as Partial<ProxyConfig>;
  if (scope !== 'application' && scope !== 'browser') throw new Error('Invalid proxy scope');
  if (mode === 'direct' || mode === 'system') return { mode, url: '', bypass: '' };
  if (mode !== 'manual' || typeof url !== 'string' || url.length > 512 ||
      typeof bypass !== 'string' || bypass.length > 2048 ||
      !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?\/?$/i.test(url.trim()))
    throw new Error('Invalid proxy settings');
  const endpoint = URL.parse(url.trim());
  if (!endpoint || !endpoint.hostname || endpoint.port === '0') throw new Error('Invalid proxy address');

  const hosts = bypass.trim() ? bypass.split(',').map(item => {
    const rule = item.trim().toLowerCase();
    const host = rule.replace(/^\*\./, '');
    // The same entries must be literal hosts in Chromium's bypass syntax and in Node.
    if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])$/.test(host) || host.startsWith('.') ||
        host.endsWith('.') || host.includes('..') || URL.parse('http://' + host)?.hostname !== host ||
        (rule !== host && (host.startsWith('[') || /^[0-9.]+$/.test(host))))
      throw new Error('Invalid proxy bypass rule');
    return rule;
  }) : [];
  if ((username !== undefined && (typeof username !== 'string' || username.length > 128 || /[:\p{Cc}]/u.test(username))) ||
      (password !== undefined && (typeof password !== 'string' || password.length > 512 || /\p{Cc}/u.test(password))) ||
      (password && !username?.trim())) throw new Error('Invalid proxy credentials');
  const user = username?.trim();
  return { mode, url: endpoint.origin, bypass: [...new Set(hosts)].join(','),
    ...(user && { username: user, ...(password && { password }), ...(hasPassword === true && { hasPassword }) }),
  };
}
