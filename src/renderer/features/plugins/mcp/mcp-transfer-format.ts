import { getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser';
import type { ExtensionInfo } from '@shared/protocol.js';
import { isMcpStdioCommand, type McpStdioPlatform } from '@shared/plugins/mcp-stdio.js';

export const maxMcpImportBytes = 128 * 1024;
const maxConnections = 100;
const validName = /^[A-Za-z][\w-]{0,23}$/;
const inputReference = /\$\{[^}]+\}/u;
const secretFragment = /(?:Bearer\s+[^\s]+|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b|(?:password|passwd|token|secret|api[-_]?key|access[-_]?key|authorization|cookie|credential|signature)\s*[:=])/i;
const secretFlag = /^--?[\w-]*(?:password|passwd|token|secret|api[-_]?key|access[-_]?key|authorization|cookie|credential|signature)/i;

type Stdio = NonNullable<ExtensionInfo['stdio']>;
export type McpEndpoint = { name: string; needsCredentials?: true } & (
  { url: string; stdio?: never } | { stdio: Stdio; url?: never }
);

const plainText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 4096 && !/[\p{Cc}\p{Cs}]/u.test(value) && !inputReference.test(value);

function normalizeUrl(raw: unknown) {
  if (!plainText(raw)) return;
  const url = URL.parse(raw);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
      !url.search && !url.hash && url.href.length <= 4096) return url.href;
}

function localCommand(entry: Record<string, unknown>, platform: McpStdioPlatform) {
  const { command, cwd } = entry;
  const args = entry.args ?? [];
  if (!plainText(command) || !Array.isArray(args) || args.length > 64 || !args.every(plainText) ||
      JSON.stringify(args).length > 8192 || (cwd !== undefined && !plainText(cwd)) ||
      !isMcpStdioCommand(command, args, cwd, platform)) return;
  if ([command, cwd ?? '', ...args].some(value => secretFragment.test(value) || secretFlag.test(value))) return;
  return { command, args, ...(cwd && { cwd }) };
}

function transport(value: unknown) {
  const name = typeof value === 'string' ? value.toLowerCase() : '';
  if (name === 'http' || name === 'streamable-http' || name === 'streamablehttp') return 'http';
  if (name === 'stdio') return name;
}

function containsAmbiguousKeys(node: Node): boolean {
  const seen = new Set<string>();
  if (node.type === 'object') {
    for (const property of node.children ?? []) {
      const key = String(property.children?.[0]?.value);
      if (seen.has(key) || key === '__proto__') return true;
      seen.add(key);
    }
  }
  return node.children?.some(containsAmbiguousKeys) ?? false;
}

export function inspectMcpImport(text: string, items: readonly ExtensionInfo[], platform: McpStdioPlatform) {
  if (new TextEncoder().encode(text).byteLength > maxMcpImportBytes) throw new Error('MCP JSON is too large');
  const errors: ParseError[] = [];
  const tree = parseTree(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
  if (!tree || tree.type !== 'object' || errors.length) throw new Error('Invalid MCP JSON');
  const maps = tree.children?.filter(property => {
    const key = property.children?.[0]?.value;
    return key === 'mcpServers' || key === 'servers';
  }) ?? [];
  const [map] = maps;
  const connections = map?.children?.[1];
  if (maps.length !== 1 || connections?.type !== 'object' ||
      (connections.children?.length ?? 0) > maxConnections) throw new Error('Invalid MCP connections');
  const format: 'mcpServers' | 'servers' = map.children?.[0].value;
  const used = new Set(items.filter(item => item.kind === 'mcp').map(item => item.name.toLowerCase()));
  const rows: McpEndpoint[] = [];
  const entries = connections.children ?? [];
  const names = new Map<string, number>();
  for (const property of entries) {
    const key = String(property.children?.[0]?.value).toLowerCase();
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  let omitted = 0;
  for (const property of entries) {
    const [nameNode, row] = property.children ?? [];
    const name = String(nameNode?.value);
    const lower = name.toLowerCase();
    if (!validName.test(name) || (names.get(lower) ?? 0) > 1 || used.has(lower) || row?.type !== 'object' ||
        containsAmbiguousKeys(row)) { omitted++; continue; }
    const entry: Record<string, unknown> = getNodeValue(row);
    const declared = entry.type ?? entry.transport;
    const kind = declared === undefined ? ('command' in entry ? 'stdio' : 'http') : transport(declared);
    if (entry.type !== undefined && entry.transport !== undefined && transport(entry.type) !== transport(entry.transport)) {
      omitted++;
      continue;
    }
    const stdio = kind === 'stdio' && !('url' in entry) ? localCommand(entry, platform) : undefined;
    const url = kind === 'http' && !('command' in entry) ? normalizeUrl(entry.url) : undefined;
    if (!stdio && !url) { omitted++; continue; }
    const needsCredentials = ['env', 'headers', 'oauth', 'auth'].some(key => key in entry);
    const metadata = { name, ...(needsCredentials && { needsCredentials: true as const }) };
    if (stdio) rows.push({ ...metadata, stdio });
    else if (url) rows.push({ ...metadata, url });
  }
  return { rows, omitted, format };
}

export function collectMcpExports(items: readonly ExtensionInfo[], platform: McpStdioPlatform) {
  const rows: (McpEndpoint & { id: string })[] = [];
  let omitted = 0;
  for (const item of items) {
    if (item.kind !== 'mcp') continue;
    const url = !item.stdio && normalizeUrl(item.description);
    const stdio = item.stdio && localCommand(item.stdio, platform);
    if (!validName.test(item.name) || (!stdio && !url) || (url && secretFragment.test(url))) { omitted++; continue; }
    const metadata = { id: item.id, name: item.name, ...(item.auth && { needsCredentials: true as const }) };
    if (stdio) rows.push({ ...metadata, stdio });
    else if (url) rows.push({ ...metadata, url });
  }
  return { rows, omitted };
}

export function serializeMcpExport(rows: readonly McpEndpoint[]) {
  const mcpServers = Object.fromEntries(rows.map(row => [
    row.name, row.stdio ? { type: 'stdio', ...row.stdio } : { type: 'http', url: row.url },
  ]));
  return JSON.stringify({ mcpServers }, null, 2) + '\n';
}
