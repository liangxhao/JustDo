import { normalizeLanguageHeaderName, normalizeLanguageHeaderValue } from '../providers/language-models.js';

export const OutboundHeaderChannel = 'network:outbound-headers';
export const OutboundHeaderPolicyChannel = 'network:outbound-header-policy';
export const MAX_OUTBOUND_RULES = 32;
export const MAX_OUTBOUND_HEADERS = 16;
export const MAX_OUTBOUND_TARGET = 2048;
export const MAX_OUTBOUND_NAME = 120;

const reservedMcpHeaders = new Set(['last-event-id', 'mcp-protocol-version', 'mcp-session-id']);

interface OutboundHeader {
  name: string;
  value: string;
}

export interface OutboundHeaderRuleInfo {
  id: string;
  name: string;
  enabled: boolean;
  target: string;
  headerNames: string[];
}

export interface OutboundHeaderSettings {
  enabled: boolean;
  rules: OutboundHeaderRuleInfo[];
}

export interface OutboundHeaderPolicyView {
  enabled: boolean;
  inheritedRowsOmitted?: boolean;
  rules: Array<{
    target: string;
    headers: Array<{
      name: string;
      source: 'manual' | 'extension';
      owner: string;
      binding?: string;
      status: 'active' | 'disabled' | 'unresolved' | 'overridden';
    }>;
  }>;
  issues: Array<{ owner: string; reason: 'changed' | 'invalid' }>;
}

export interface OutboundHeaderUpdate {
  enabled: boolean;
  rules: Array<{
    id?: string;
    name: string;
    enabled: boolean;
    target: string;
    headers: Array<{ name: string; value?: string }>;
  }>;
}

export interface OutboundHeaderRule<Header extends { name: string } = OutboundHeader> {
  target: string;
  headers: Header[];
}

export function normalizeOutboundHeaderName(raw: unknown) {
  const name = typeof raw === 'string' ? normalizeLanguageHeaderName(raw) : undefined;
  if (name && !reservedMcpHeaders.has(name)) return name;
}

export function normalizeOutboundHeaderValue(raw: unknown) {
  return typeof raw === 'string' ? normalizeLanguageHeaderValue(raw) : undefined;
}

function parseEndpoint(raw: string) {
  // Inspect the unparsed path before WHATWG rewrites dot segments or backslashes.
  const parts = /^https?:\/\/([^/?#]+)([^?#]*)(?:[?#]|$)/i.exec(raw);
  // eslint-disable-next-line no-control-regex -- URL parsing can silently drop these characters.
  if (!parts || /[@%]/.test(parts[1]) || /[\\\u0000-\u0020\u007f]/.test(parts[0])) return;
  const path = parts[2];
  const dotSegment = /(?:^|\/)\.{1,2}(?:\/|;|%3b|$)/i;
  const ambiguousEscape = /%(?:0[0-9a-f]|1[0-9a-f]|25|2e|2f|5c|7f)|%(?![0-9a-f]{2})/i;
  if (dotSegment.test(path) || ambiguousEscape.test(path)) return;
  const url = URL.parse(raw);
  if (url?.hostname && !url.username && !url.password) {
    const pathname = url.pathname.replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase());
    return { origin: url.origin, pathname };
  }
}

export function normalizeOutboundTarget(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_OUTBOUND_TARGET) return;
  const target = raw.trim();
  if (/[?#]/.test(target)) return;
  const endpoint = parseEndpoint(target);
  if (!endpoint) return;
  const pathname = endpoint.pathname.replace(/\/+$/, '') || '/';
  if (pathname.includes('//')) return;
  const normalized = endpoint.origin + pathname;
  if (normalized.length <= MAX_OUTBOUND_TARGET) return normalized;
}

export function matchOutboundHeaders<Header extends { name: string; firstMatch?: true }>(
  rules: readonly OutboundHeaderRule<Header>[], target: URL | string,
): Header[] {
  if (rules.length === 0) return [];
  const endpoint = parseEndpoint(typeof target === 'string' ? target : target.href);
  if (!endpoint) return [];
  const matched = new Map<string, Header>();
  for (const rule of rules) {
    // Host scopes can come from configured model/MCP endpoint URLs.
    const scope = parseEndpoint(rule.target);
    if (scope?.origin !== endpoint.origin) continue;
    const path = scope.pathname;
    if (path !== '/' && endpoint.pathname !== path && !endpoint.pathname.startsWith(path + '/')) continue;
    for (const header of rule.headers) {
      if (!header.firstMatch || !matched.has(header.name)) matched.set(header.name, header);
    }
  }
  return [...matched.values()];
}
