import { ArrowPathIcon, ClockIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useId, useRef, useState } from 'react';

import type { ExtensionInfo, McpProbe, McpProbeResource, McpProbeResourceResult } from '@shared/protocol.js';
import { PluginDetail } from '@/features/plugins/shared/plugin-hub';
import { i18nService } from '@/services/i18n';
import './mcp-probe-dialogs.css';

export type McpProbeTarget = Pick<ExtensionInfo, 'id' | 'name' | 'enabled'> &
  Partial<Pick<ExtensionInfo, 'kind' | 'stdio' | 'description'>>;
export type McpProbeState = McpProbe | 'pending' | undefined;

const copy = {
  zh: {
    all: '全部测试 MCP', ready: '可用', unavailable: '不可用', running: '正在测试 MCP 连接…', pending: '等待中',
    transport: '连接方式', inProcess: '扩展', server: '服务名称', time: '延迟', version: '版本',
    url: '服务地址', command: '启动命令', reason: '错误原因', instructions: '说明',
    empty: '暂无',
    truncated: '仅显示服务返回的部分数据。', listUnavailable: '读取列表失败。', details: '查看详情',
    inputSchema: '入参结构', outputSchema: '返回结构', arguments: '参数',
    previewLimit: '这项数据超出预览范围。',
    resourceUnavailable: '无法读取此资源。可以重新测试连接后再试。',
    error: '无法测试此连接。', connect: '连接或协议握手失败。', list: '读取工具列表失败。', cleanup: '未能确认测试连接已关闭。',
    toolsFound: (count: number) => count + ' 个工具',
    progress: (done: number, total: number) => '已测试 ' + done + '/' + total + ' 个 MCP',
  },
  en: {
    all: 'Test All MCP Servers', ready: 'Available', unavailable: 'Unavailable', running: 'Testing MCP connection…', pending: 'Pending',
    transport: 'Transport', inProcess: 'Extension', server: 'Server Name', time: 'Latency', version: 'Version',
    url: 'Endpoint', command: 'Launch Command', reason: 'Failure reason', instructions: 'Instructions',
    empty: 'None',
    truncated: 'Only part of the catalog is shown.', listUnavailable: 'Could not read the list.', details: 'View details',
    inputSchema: 'Input Schema', outputSchema: 'Output Schema', arguments: 'Arguments',
    previewLimit: 'This data exceeds the preview limits.',
    resourceUnavailable: 'Could not read this resource. Test the connection again and retry.',
    error: 'Could not test this connection.', connect: 'The connection or protocol handshake failed.',
    list: 'Could not read the tool list.', cleanup: 'Could not confirm that the test connection closed.',
    toolsFound: (count: number) => count + (count === 1 ? ' tool' : ' tools'),
    progress: (done: number, total: number) => 'Tested ' + done + '/' + total + ' MCP servers',
  },
};

type Copy = typeof copy.zh | typeof copy.en;
type CatalogKind = 'tools' | 'prompts' | 'resources';
type MetadataKind = 'input-schema' | 'output-schema' | 'arguments' | 'resource' | 'resource-content';
type ResourceRead = 'reading' | McpProbeResourceResult;

const catalogTitles: Record<CatalogKind, string> = {
  tools: 'Tools',
  prompts: 'Prompts',
  resources: 'Resources',
};

function transport(server: McpProbeTarget) {
  return server.kind === 'mcp' ? server.stdio ? 'stdio' : 'http' : 'internal';
}

function Transport({ server, t }: { server: McpProbeTarget; t: Copy }) {
  const type = transport(server);
  return <span className="mcp-transport-badge" data-transport={type}>
    {type === 'internal' ? t.inProcess : type.toUpperCase()}
  </span>;
}

function ProbeStatus({ result, t }: { result: McpProbeState; t: Copy }) {
  const status = result === 'pending' ? 'pending' : result?.status ?? 'waiting';
  const label = status === 'ok' ? t.ready : status === 'unavailable' ? t.unavailable
    : status === 'pending' ? t.running : t.pending;
  return <span className="mcp-test-status" data-result={status}>{label}</span>;
}

function elapsed(milliseconds: number) {
  return milliseconds + 'ms';
}

function Metric({ name, label, children }: { name: string; label: string; children: ReactNode }) {
  return <div className="mcp-probe-metric" data-probe-field={name}>
    <dt>{label}</dt><dd>{children}</dd>
  </div>;
}

function ProbeCatalog({ kind, count, truncated, failed, t, children }: {
  kind: CatalogKind; count: number; truncated?: boolean; failed?: boolean; t: Copy; children: ReactNode;
}) {
  return <section className={'mcp-probe-catalog mcp-probe-' + kind}>
    <div className="mcp-probe-catalog-heading">
      <h3>{catalogTitles[kind]}</h3>
      {(!failed || count > 0) && <span>{count}</span>}
    </div>
    {count > 0 ? <ul>{children}</ul> : !failed && <p>{t.empty}</p>}
    {failed && <p className="mcp-probe-catalog-failure">{t.listUnavailable}</p>}
    {truncated && <p>{t.truncated}</p>}
  </section>;
}

function ProbeEntry({ kind, name, title, description, children }: {
  kind: 'tool' | 'prompt'; name: string; title?: string; description: string; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const display = title || name;
  return <li className="mcp-probe-entry">
    <details data-probe-entry={kind} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <span className="mcp-probe-entry-text">
          <span className="mcp-probe-entry-title">
            <strong>{display}</strong>
            {title && title !== name && <span className="mcp-probe-entry-name">{name}</span>}
          </span>
          <span className="mcp-probe-entry-description">{description}</span>
        </span>
        <span className="mcp-probe-entry-toggle" aria-hidden="true">{expanded ? '-' : '+'}</span>
      </summary>
      {expanded && <div className="mcp-probe-entry-detail">{children}</div>}
    </details>
  </li>;
}

function canIndent(value: unknown, depth = 0): boolean {
  return value === null || typeof value !== 'object' ||
    (depth < 12 && Object.values(value).every(entry => canIndent(entry, depth + 1)));
}

function formatMetadata(value: unknown) {
  if (value === undefined) return;
  try {
    // Indentation can amplify a small, deeply nested JSON schema.
    const compact = JSON.stringify(value);
    return compact && compact.length <= 8192 && canIndent(value) ? JSON.stringify(value, null, 2) : compact;
  } catch { return; }
}

function ProbeBlock({ kind, label, children }: { kind: MetadataKind; label: string; children: ReactNode }) {
  return <div className="mcp-probe-metadata" data-probe-metadata={kind}>
    <h4>{label}</h4>{children}
  </div>;
}

function ProbeMetadata({ kind, label, value, t }: { kind: MetadataKind; label: string; value: unknown; t: Copy }) {
  const text = formatMetadata(value);
  return <ProbeBlock kind={kind} label={label}>
    {text === undefined ? <p>{value === undefined ? t.empty : t.previewLimit}</p> : <pre>{text}</pre>}
  </ProbeBlock>;
}

function ProbeResourceContent({ read, t }: { read: ResourceRead; t: Copy }) {
  if (read !== 'reading' && read.status === 'ok') {
    const source = read.contents.map(item => 'blob' in item ? { mimeType: item.mimeType, blob: item.blob } : item.text);
    const value = source.map((item, index) => {
      if (typeof item === 'string' && read.contents[index].mimeType?.toLowerCase().includes('json')) {
        try { return JSON.parse(item) as unknown; } catch { /* Display the original text. */ }
      }
      return item;
    });
    // A deeply nested JSON document can parse but exceed the formatter's call stack.
    const text = formatMetadata(value) ?? formatMetadata(source);
    return <ProbeBlock kind="resource-content" label="Content">
      {text === undefined ? <p>{t.previewLimit}</p> : <pre>{text}</pre>}
    </ProbeBlock>;
  }
  return <ProbeBlock kind="resource-content" label="Content">
    {read === 'reading' ? <p role="status">Reading...</p>
      : <p className="mcp-probe-catalog-failure" role="alert">
        {read.status === 'too-large' ? t.previewLimit : t.resourceUnavailable}
      </p>}
  </ProbeBlock>;
}

function ProbeResourceEntry({ serverId, resource, t }: { serverId: string; resource: McpProbeResource; t: Copy }) {
  const [read, setRead] = useState<ResourceRead>();
  const pending = useRef(false);
  const detailsId = useId();
  const { readGrant, ...metadata } = resource;
  const { name, uri, title, description, mimeType } = metadata;
  const display = title || name || uri;
  const expanded = read !== undefined;
  const loading = read === 'reading';

  async function toggle() {
    if (pending.current) return;
    if (expanded) {
      setRead(undefined);
      return;
    }
    if (!readGrant) {
      setRead({ status: 'unavailable' });
      return;
    }
    pending.current = true;
    setRead('reading');
    try { setRead(await window.harness.readMcpProbeResource(serverId, uri, readGrant)); }
    catch { setRead({ status: 'unavailable' }); }
    finally { pending.current = false; }
  }

  const action = loading ? 'Reading...' : expanded ? 'Hide' : 'Show';
  return <li className="mcp-probe-entry" data-probe-entry="resource">
    <div className="mcp-probe-resource-heading">
      <div className="mcp-probe-entry-text">
        <div className="mcp-probe-entry-title">
          <strong>{display}</strong>
          {mimeType && <code className="mcp-probe-mime-type">{mimeType}</code>}
        </div>
        <code className="mcp-probe-entry-id">{uri}</code>
        {description && <div className="mcp-probe-entry-description">{description}</div>}
      </div>
      <button type="button" className="mcp-probe-resource-toggle" disabled={loading}
        aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined} aria-label={action + ' · ' + display}
        onClick={() => void toggle()}>{action}</button>
    </div>
    {read && <div className="mcp-probe-entry-detail mcp-probe-resource-detail" id={detailsId}>
      <ProbeMetadata kind="resource" label="Metadata" value={metadata} t={t} />
      <ProbeResourceContent read={read} t={t} />
    </div>}
  </li>;
}

function ProbeCatalogs({ serverId, data, t }: { serverId: string; data: McpProbe; t: Copy }) {
  const prompts = data.prompts ?? [];
  const resources = data.resources ?? [];
  return <>
    <ProbeCatalog kind="tools" count={data.tools.length} t={t} truncated={data.partial?.includes('tools')}>
      {data.tools.map(tool => <ProbeEntry key={tool.name} kind="tool" {...tool} description={tool.description || t.empty}>
        <ProbeMetadata kind="input-schema" label={t.inputSchema} value={tool.inputSchema} t={t} />
        <ProbeMetadata kind="output-schema" label={t.outputSchema} value={tool.outputSchema} t={t} />
      </ProbeEntry>)}
    </ProbeCatalog>
    <ProbeCatalog kind="prompts" count={prompts.length} t={t} truncated={data.partial?.includes('prompts')}
      failed={data.listFailures?.includes('prompts')}>
      {prompts.map(prompt => <ProbeEntry key={prompt.name} kind="prompt" {...prompt} description={prompt.description || t.empty}>
        <ProbeMetadata kind="arguments" label={t.arguments} value={prompt.arguments?.length ? prompt.arguments : undefined} t={t} />
      </ProbeEntry>)}
    </ProbeCatalog>
    <ProbeCatalog kind="resources" count={resources.length} t={t} truncated={data.partial?.includes('resources')}
      failed={data.listFailures?.includes('resources')}>
      {resources.map(resource => <ProbeResourceEntry key={JSON.stringify([resource.uri, resource.readGrant])}
        serverId={serverId} resource={resource} t={t} />)}
    </ProbeCatalog>
  </>;
}

export function McpProbeDialog({ server, result, onClose }: {
  server: McpProbeTarget; result: McpProbeState; onClose(): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const data = result === 'pending' ? undefined : result;
  const command = server.stdio?.command;
  const endpoint = command || (server.kind === 'mcp' ? server.description : undefined);

  return <PluginDetail className="mcp-probe-detail" title={server.name} tone="sky"
    closeOnBackdrop={false} textClose onClose={onClose}
    headerMeta={data && <div className="mcp-probe-heading-status" role="status"><ProbeStatus result={data} t={t} /></div>}>
    {data ? <>
      <dl className="mcp-probe-metrics">
        <Metric name="transport" label={t.transport}><Transport server={server} t={t} /></Metric>
        <Metric name="server" label={t.server}>{data.serverName || server.name}</Metric>
        {data.latencyMs !== undefined && <Metric name="latency" label={t.time}>{elapsed(data.latencyMs)}</Metric>}
        <Metric name="version" label={t.version}>{data.serverVersion || t.empty}</Metric>
      </dl>
      {endpoint && <dl className="mcp-probe-endpoint">
        <div><dt>{command ? t.command : t.url}</dt><dd><code>{endpoint}</code></dd></div>
      </dl>}
      {data.status === 'unavailable' && <section className="mcp-probe-error">
        <h3>{t.reason}</h3>
        <p>{data.failure ? t[data.failure] : t.error}</p>
      </section>}
      {data.instructions && <section className="mcp-probe-instructions">
        <h3>{t.instructions}</h3>
        <p>{data.instructions}</p>
      </section>}
      {data.status === 'ok' && <ProbeCatalogs key={server.id} serverId={server.id} data={data} t={t} />}
    </> : <div className="mcp-probe-pending" role="status">
      <ArrowPathIcon aria-hidden="true" />{t.running}
    </div>}
  </PluginDetail>;
}

export function McpBulkProbeDialog({ servers, results, active, onSelect, onClose }: {
  servers: readonly McpProbeTarget[]; results: Partial<Record<string, McpProbeState>>;
  active: boolean; onSelect(server: McpProbeTarget): void; onClose(): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const completed = servers.flatMap(server => {
    const result = results[server.id];
    return result && result !== 'pending' ? [result] : [];
  });
  const available = completed.filter(result => result.status === 'ok').length;

  return <PluginDetail className="mcp-bulk-probe" title={t.all} icon={<ClockIcon aria-hidden="true" />} tone="sky"
    busy={active} closeOnBackdrop={false} onClose={onClose}
    headerMeta={<p className="mcp-probe-progress" role="status">{t.progress(completed.length, servers.length)}</p>}>
    <div className="mcp-probe-counts">
      <span className="mcp-probe-total" data-summary="ok">{t.ready} {available}</span>
      <span className="mcp-probe-total" data-summary="unavailable">{t.unavailable} {completed.length - available}</span>
    </div>
    <ul className="mcp-bulk-results">
      {servers.map(server => {
        const result = results[server.id];
        const data = result === 'pending' ? undefined : result;
        const summary = data?.status === 'ok' ? t.toolsFound(data.tools.length) :
          data?.status === 'unavailable' ? (data.failure ? t[data.failure] : t.error) : undefined;

        return <li key={server.id} data-probe-id={server.id}>
          <div className="mcp-probe-row-content">
            <div className="mcp-probe-row-heading">
              <strong>{server.name}</strong>
              <Transport server={server} t={t} />
            </div>
            {data && <p>
              {data.latencyMs === undefined ? summary : elapsed(data.latencyMs) + ' · ' + summary}
            </p>}
          </div>
          <div className="mcp-probe-row-actions">
            <ProbeStatus result={result} t={t} />
            {data && <button type="button" className="plugin-hub-action mcp-probe-row-detail" aria-haspopup="dialog"
              aria-label={t.details + ' · ' + server.name} onClick={() => onSelect(server)}>{t.details}</button>}
          </div>
        </li>;
      })}
    </ul>
  </PluginDetail>;
}
