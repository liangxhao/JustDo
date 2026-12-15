import { ArrowDownTrayIcon, ArrowsRightLeftIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline';
import { useRef, useState } from 'react';
import type { ExtensionInfo } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';
import { PluginDetail } from '@/features/plugins/shared/plugin-hub';

const copy = {
  zh: {
    title: 'MCP 导入 / 导出', import: '导入', export: '导出', choose: '选择 JSON 文件',
    preview: '预览配置', open: '检查并添加', download: '下载 JSON', input: '或粘贴配置 JSON',
    hint: '粘贴配置或选择 JSON 文件。选择连接后可核对地址并补充凭据，保存时才会连接。',
    exported: '导出包含 HTTP 连接名称和地址。',
    none: '没有可导入的 HTTP 连接。检查地址、传输方式和是否重名。',
    empty: '没有可导出的 HTTP 连接。', invalid: '无法读取配置。请选择不超过 128 KiB 的 MCP JSON 文件。',
    omitted: (count: number) => '已略过 ' + count + ' 项（重复、格式无效或非 HTTP 连接）。',
  },
  en: {
    title: 'MCP Import / Export', import: 'Import', export: 'Export', choose: 'Choose JSON file',
    preview: 'Preview configuration', open: 'Review and Add', download: 'Download JSON', input: 'Or paste configuration JSON',
    hint: 'Paste configuration or choose a JSON file. Select an endpoint to review its address and enter credentials. Saving starts the connection.',
    exported: 'The export contains HTTP connection names and addresses.',
    none: 'No HTTP connections can be imported. Check the addresses, transports and duplicate names.',
    empty: 'There are no HTTP connections to export.', invalid: 'Invalid configuration. Choose an MCP JSON file up to 128 KiB.',
    omitted: (count: number) => 'Skipped ' + count + ' entries with duplicate names, invalid fields, or other transports.',
  },
};

const MAX_BYTES = 128 * 1024;
const MAX_CONNECTIONS = 100;
export type McpEndpoint = { name: string; url: string };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeUrl(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\p{Cc}\p{Cs}]/u.test(raw)) return;
  const url = URL.parse(raw);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
      !url.search && !url.hash && url.href.length <= 4096) return url.href;
}

function readEndpoints(text: string, items: ExtensionInfo[]) {
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES) throw new Error('MCP JSON is too large');
  const config: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!object(config)) throw new Error('Invalid MCP JSON');
  const entries = config.mcpServers ?? config.servers;
  if (!object(entries) || Object.keys(entries).length > MAX_CONNECTIONS) throw new Error('Invalid MCP connections');
  const used = new Set(items.filter(item => item.kind === 'mcp').map(item => item.name.toLowerCase()));
  const rows: McpEndpoint[] = [];
  let omitted = 0;
  for (const [name, entry] of Object.entries(entries)) {
    const url = object(entry) && normalizeUrl(entry.url);
    if (!url || !object(entry) || !/^[A-Za-z][\w-]{0,23}$/.test(name) || used.has(name.toLowerCase()) ||
        (entry.type !== undefined && entry.type !== 'http' && entry.type !== 'streamable-http') ||
        'command' in entry) {
      omitted++;
      continue;
    }
    used.add(name.toLowerCase());
    rows.push({ name, url });
  }
  return { rows, omitted };
}

export function TransferDialog({ items, onClose, onImport }: {
  items: ExtensionInfo[]; onClose(): void; onImport(endpoint: McpEndpoint): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const [mode, select] = useState<'import' | 'export'>('import');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<ReturnType<typeof readEndpoints>>();
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const exported = items.flatMap(item => {
    const url = item.kind === 'mcp' && !item.stdio && normalizeUrl(item.description);
    return url ? [{ name: item.name, url }] : [];
  });
  function inspect(value: string) {
    try { setEntries(readEndpoints(value, items)); setInvalid(false); }
    catch { setEntries(undefined); setInvalid(true); }
  }
  function download() {
    const catalog = Object.fromEntries(exported.map(item => [item.name, { type: 'http', url: item.url }]));
    const text = JSON.stringify({ mcpServers: catalog }, null, 2) + '\n';
    const href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'mcp-servers.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  return <PluginDetail className="mcp-transfer" title={t.title} icon={<ArrowsRightLeftIcon aria-hidden="true" />} tone="sky" onClose={onClose}
    actions={mode === 'export' && <button type="button" id="export-mcp" className="plugin-hub-action" data-primary="true"
      disabled={!exported.length} onClick={download}><ArrowDownTrayIcon aria-hidden="true" />{t.download}</button>}>
    <div className="extension-transfer-tabs" role="group" aria-label={t.title}>
      {(['import', 'export'] as const).map(tab => <button type="button" key={tab}
        aria-pressed={mode === tab} onClick={() => select(tab)}>{t[tab]}</button>)}
    </div>
    {mode === 'import' ? <>
      <p>{t.hint}</p>
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        if (file.size > MAX_BYTES) { setEntries(undefined); setInvalid(true); return; }
        void file.text().then(value => { setText(value); inspect(value); }, () => setInvalid(true));
      }} />
      <div className="extension-transfer-controls">
        <button type="button" className="plugin-hub-action" onClick={() => input.current?.click()}>
          <ArrowUpTrayIcon aria-hidden="true" />{t.choose}
        </button>
      </div>
      <label className="transfer-json-label">{t.input}<textarea id="mcp-import-input" rows={6} value={text}
        maxLength={MAX_BYTES} spellCheck={false} onChange={event => {
          setText(event.currentTarget.value); setEntries(undefined); setInvalid(false);
        }} /></label>
      <div className="extension-transfer-controls">
        <button type="button" className="plugin-hub-action" data-primary="true" id="preview-mcp-import"
          disabled={!text.trim()} onClick={() => inspect(text)}>{t.preview}</button>
      </div>
      {invalid && <p role="alert">{t.invalid}</p>}
      {entries && <>
        {entries.omitted > 0 && <p role="status">{t.omitted(entries.omitted)}</p>}
        {entries.rows.length ? <ul className="extension-transfer-entries">
          {entries.rows.map(endpoint => <li key={endpoint.name}>
            <div><strong>{endpoint.name}</strong><code>{endpoint.url}</code></div>
            <button type="button" className="plugin-hub-action" aria-label={t.open + ' · ' + endpoint.name}
              onClick={() => onImport(endpoint)}>{t.open}</button>
          </li>)}
        </ul> : <p role="status">{t.none}</p>}
      </>}
    </> : <>
      <p>{exported.length ? t.exported : t.empty}</p>
      {!!exported.length && <ul className="extension-transfer-entries">
        {exported.map(endpoint => <li key={endpoint.name}><div><strong>{endpoint.name}</strong><code>{endpoint.url}</code></div></li>)}
      </ul>}
    </>}
  </PluginDetail>;
}
