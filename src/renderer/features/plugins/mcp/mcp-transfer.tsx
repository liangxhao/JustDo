import {
  ArrowDownTrayIcon, ArrowsRightLeftIcon, ArrowUpTrayIcon, ClipboardDocumentIcon, CodeBracketIcon, FolderOpenIcon,
} from '@heroicons/react/24/outline';
import { useId, useRef, useState } from 'react';
import type { ExtensionInfo } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';
import { PluginDetail } from '@/features/plugins/shared/plugin-hub';
import { collectMcpExports, inspectMcpImport, maxMcpImportBytes, serializeMcpExport, type McpEndpoint } from './mcp-transfer-format';
import './mcp-transfer.css';

export type { McpEndpoint } from './mcp-transfer-format';

const copy = {
  zh: {
    title: 'MCP 导入 / 导出', import: '导入', export: '导出', choose: '选择 JSON 文件',
    formats: 'JSON / JSONC · Claude、Cursor、Cherry Studio 或 VS Code',
    paste: '或粘贴配置 JSON', preview: '预览配置', example: '查看 JSON 示例', open: '检查并添加',
    importHint: '接受 mcpServers 或 servers 格式，支持 Streamable HTTP 和 stdio。逐项核对后保存连接。',
    credentials: '请在连接表单中补充凭据。导入时会清除原配置的凭据值。',
    results: '预览导入项', none: '没有可导入的连接。请查看上方提示。',
    invalid: '配置格式无效。请提供不超过 128 KiB 的 MCP JSON 或 JSONC。',
    omitted: (count: number) => '已略过 ' + count + ' 项。请检查重名、连接方式、地址和本地程序路径。',
    exportHint: '导出为 mcpServers JSON，包含所选连接的名称、地址或启动命令及参数。文件仅包含连接配置，凭据需要重新填写。',
    select: '选择要导出的配置', all: '全选', empty: '暂无可导出的自定义 MCP 连接。',
    skipped: (count: number) => count + ' 个连接含无效字段或可能含敏感信息，已略过。',
    json: 'JSON 预览', noSelection: '请选择要导出的连接。', download: '下载 JSON', copy: '复制 JSON',
    copied: '已复制 JSON', copyFailed: '复制失败。可下载 JSON 文件。',
  },
  en: {
    title: 'MCP Import / Export', import: 'Import', export: 'Export', choose: 'Choose a JSON file',
    formats: 'JSON / JSONC · Claude, Cursor, Cherry Studio, or VS Code',
    paste: 'Or paste configuration JSON', preview: 'Preview configuration', example: 'View JSON example', open: 'Review and Add',
    importHint: 'Accepts mcpServers or servers with Streamable HTTP and stdio. Review each connection before saving.',
    credentials: 'Enter credentials in the connection form. Credential values are cleared on import.',
    results: 'Import preview', none: 'There are no connections to import. See the details above.',
    invalid: 'Invalid configuration. Choose MCP JSON or JSONC up to 128 KiB.',
    omitted: (count: number) => 'Skipped ' + count + ' entries. Check duplicate names, transports, URLs, and local program paths.',
    exportHint: 'Exports mcpServers JSON with names, URLs, or launch commands and arguments. Enter credentials again after importing.',
    select: 'Select configurations to export', all: 'Select all', empty: 'There are no custom MCP connections to export.',
    skipped: (count: number) => 'Skipped ' + count + ' entries with invalid fields or potentially sensitive information.',
    json: 'JSON preview', noSelection: 'Select the connections to export.', download: 'Download JSON', copy: 'Copy JSON',
    copied: 'Copied JSON', copyFailed: 'Could not copy. You can download the JSON file.',
  },
};

const example = serializeMcpExport([
  { name: 'remote-example', url: 'https://example.com/mcp' },
  { name: 'local-example', stdio: { command: 'node', args: ['C:/path/to/server.mjs'] } },
]);

export function TransferDialog({ items, onClose, onImport }: {
  items: ExtensionInfo[]; onClose(): void; onImport(endpoint: McpEndpoint): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const tabPrefix = useId();
  const [mode, select] = useState<'import' | 'export'>('import');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<ReturnType<typeof inspectMcpImport>>();
  const [invalid, setInvalid] = useState(false);
  const [fileName, setFileName] = useState('');
  const [unselected, setUnselected] = useState<ReadonlySet<string>>(() => new Set());
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed'>();
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const platform = navigator.platform.startsWith('Win') ? 'win32' : 'posix';
  const exported = collectMcpExports(items, platform);
  const selected = exported.rows.filter(row => !unselected.has(row.id));
  const exportJson = serializeMcpExport(selected);
  const transport = (row: McpEndpoint) => row.stdio ? 'stdio' : 'Streamable HTTP';
  const connection = (row: McpEndpoint) => row.stdio ? row.stdio.command : row.url;

  function inspect(value: string) {
    try { setEntries(inspectMcpImport(value, items, platform)); setInvalid(false); }
    catch { setEntries(undefined); setInvalid(true); }
  }
  async function readFile(file: File) {
    const version = ++revision.current;
    setEntries(undefined);
    setInvalid(false);
    setFileName('');
    try {
      if (file.size > maxMcpImportBytes) throw new Error('MCP JSON is too large');
      const value = await file.text();
      if (version !== revision.current) return;
      setText(value);
      setFileName(file.name);
      inspect(value);
    } catch {
      if (version === revision.current) { setText(''); setInvalid(true); }
    }
  }
  function download() {
    const href = URL.createObjectURL(new Blob([exportJson], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'mcp-servers.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  function selectConnection(id: string, checked: boolean) {
    setUnselected(previous => {
      const next = new Set(previous);
      if (checked) next.delete(id);
      else next.add(id);
      return next;
    });
    setCopyStatus(undefined);
  }
  async function copyJson() {
    try { await navigator.clipboard.writeText(exportJson); setCopyStatus('copied'); }
    catch { setCopyStatus('copyFailed'); }
  }

  return <PluginDetail className="mcp-transfer" title={t.title} icon={<ArrowsRightLeftIcon aria-hidden="true" />} tone="sky" onClose={onClose}
    actions={mode === 'export' && <div className="mcp-transfer-export-actions">
      <button type="button" id="copy-mcp-export" className="plugin-hub-action" disabled={!selected.length} onClick={() => void copyJson()}>
        <ClipboardDocumentIcon aria-hidden="true" />{t.copy}
      </button>
      <button type="button" id="export-mcp" className="plugin-hub-action" data-primary="true" disabled={!selected.length} onClick={download}>
        <ArrowDownTrayIcon aria-hidden="true" />{t.download}
      </button>
    </div>}>
    <div className="extension-transfer-tabs" role="tablist" aria-label={t.title} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' || (event.key !== 'End' && mode === 'export') ? 'import' : 'export';
      select(next);
      setCopyStatus(undefined);
      document.getElementById(tabPrefix + next)?.focus();
    }}>
      {(['import', 'export'] as const).map(tab => {
        const Icon = tab === 'import' ? ArrowUpTrayIcon : ArrowDownTrayIcon;
        return <button type="button" key={tab} role="tab" id={tabPrefix + tab} aria-controls={tabPrefix + 'panel-' + tab}
          aria-selected={mode === tab} tabIndex={mode === tab ? 0 : -1} data-dialog-focus={mode === tab ? '' : undefined}
          onClick={() => { select(tab); setCopyStatus(undefined); }}><Icon aria-hidden="true" />{t[tab]}</button>;
      })}
    </div>
    <section className="mcp-transfer-panel" role="tabpanel" id={tabPrefix + 'panel-import'} aria-labelledby={tabPrefix + 'import'} hidden={mode !== 'import'}>
      <input ref={input} type="file" accept=".json,.jsonc,application/json" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void readFile(file);
      }} />
      <button type="button" className="mcp-transfer-file" onClick={() => input.current?.click()}>
        <span className="mcp-transfer-file-icon"><CodeBracketIcon aria-hidden="true" /></span>
        <span><strong>{t.choose}</strong><small>{t.formats}</small></span>
        <FolderOpenIcon aria-hidden="true" />
      </button>
      <label className="transfer-json-label">{t.paste}<textarea id="mcp-import-input" rows={5} value={text}
        placeholder={'{ "mcpServers": { … } }'} maxLength={maxMcpImportBytes} spellCheck={false} onChange={event => {
          revision.current++;
          setText(event.currentTarget.value); setEntries(undefined); setInvalid(false); setFileName('');
        }} /></label>
      <p className="mcp-transfer-note">{t.importHint}</p>
      <details className="mcp-transfer-preview">
        <summary>{t.example}</summary>
        <pre id="mcp-import-example">{example}</pre>
      </details>
      <div className="extension-transfer-controls">
        <button type="button" className="plugin-hub-action" data-primary="true" id="preview-mcp-import"
          disabled={!text.trim()} onClick={() => inspect(text)}>{t.preview}</button>
      </div>
      {invalid && <p className="mcp-transfer-error" role="alert">{t.invalid}</p>}
      {entries && <section aria-label={t.results} className="mcp-transfer-results">
        <header><h3>{t.results}</h3><code>{[fileName, entries.format].filter(Boolean).join(' · ')}</code></header>
        {entries.omitted > 0 && <p role="status" className="mcp-transfer-note">{t.omitted(entries.omitted)}</p>}
        {entries.rows.length ? <ul className="extension-transfer-entries">
          {entries.rows.map(endpoint => <li key={endpoint.name}>
            <div className="mcp-transfer-summary">
              <strong>{endpoint.name}</strong><code className="mcp-transfer-transport">{transport(endpoint)}</code>
              <small>{connection(endpoint)}</small>
              {endpoint.needsCredentials && <small>{t.credentials}</small>}
            </div>
            <button type="button" className="plugin-hub-action" aria-label={t.open + ' · ' + endpoint.name}
              onClick={() => onImport(endpoint)}>{t.open}</button>
          </li>)}
        </ul> : <p role="status">{t.none}</p>}
      </section>}
    </section>
    <section className="mcp-transfer-panel" role="tabpanel" id={tabPrefix + 'panel-export'} aria-labelledby={tabPrefix + 'export'} hidden={mode !== 'export'}>
      <p className="mcp-transfer-note">{t.exportHint}</p>
      {!exported.rows.length ? <p role="status">{t.empty}</p> : <section className="mcp-transfer-results" aria-label={t.select}>
        <header><h3>{t.select}</h3><span>{selected.length} / {exported.rows.length}</span></header>
        <label className="mcp-transfer-select-all"><input type="checkbox"
          checked={selected.length === exported.rows.length} onChange={event => {
            setUnselected(new Set(event.currentTarget.checked ? [] : exported.rows.map(row => row.id)));
            setCopyStatus(undefined);
          }} />{t.all}</label>
        <ul className="extension-transfer-entries">
          {exported.rows.map(endpoint => <li key={endpoint.id}>
            <label className="mcp-transfer-export-row">
              <input type="checkbox" checked={!unselected.has(endpoint.id)}
                onChange={event => selectConnection(endpoint.id, event.currentTarget.checked)} />
              <span className="mcp-transfer-summary">
                <strong>{endpoint.name}</strong><code className="mcp-transfer-transport">{transport(endpoint)}</code>
                <small>{connection(endpoint)}</small>
              </span>
            </label>
          </li>)}
        </ul>
      </section>}
      {exported.omitted > 0 && <p role="status" className="mcp-transfer-note">{t.skipped(exported.omitted)}</p>}
      {!!exported.rows.length && <details className="mcp-transfer-preview" open>
        <summary>{t.json}</summary>
        {selected.length ? <pre id="mcp-export-preview">{exportJson}</pre> : <p>{t.noSelection}</p>}
      </details>}
      {copyStatus && <p role="status" className="mcp-transfer-copy-status">{t[copyStatus]}</p>}
    </section>
  </PluginDetail>;
}
