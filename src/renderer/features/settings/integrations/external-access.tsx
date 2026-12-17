import {
  ArrowPathIcon, CheckIcon, ChevronDownIcon, ClipboardDocumentIcon, ClockIcon, CommandLineIcon,
  InformationCircleIcon, LinkIcon, ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ExternalAccessStatus } from '@shared/app/external-access.js';
import { PRODUCT_NAME } from '@shared/productMetadata.js';
import { useLanguage } from '@/services/i18n';
import './external-access.css';

const labels = {
  zh: {
    title: '允许外部工具调用本地 Agent', description: '通过命令行或本机 WebSocket 调用助手，按客户端支持的协议选择接入方式。',
    cli: '命令行入口（CLI）', cliDescription: '用于命令行任务和通过命令行连接的客户端。',
    official: '官方 DeepSeek Harness CLI', cliHint: 'CLI 与 ACP 使用官方 DSH 配置，可独立于桌面应用运行。',
    command: '命令路径', common: '常用命令', copyCommand: '复制路径', commandCopied: '已复制路径',
    copyAcp: '复制 ACP 配置', acpCopied: '已复制 ACP 配置', cliExamples: '命令行与 ACP 示例',
    profile: 'CLI 与 ACP 会话目录', pickProfile: '选择 DSH 目录', resetProfile: '恢复默认目录',
    profileHint: '选择 DSH_HOME 后，可在左栏「外部会话」中只读查看会话。',
    acpWindows: '如果客户端无法直接启动 dsh.cmd，请填写受支持的 node.exe 完整路径，并将官方 DSH 的 lib/bin.js 完整路径和 acp 作为启动参数。',
    refreshCli: '重新检测会话目录', cliFailure: '无法读取 CLI 会话目录，请重新检测。',
    server: 'Codex app-server', serverDescription: '支持文本对话、模型列表、线程创建与恢复，以及流式进度和中断。选择下方连接方式。',
    stdio: 'stdio（命令行）', stdioDescription: '由客户端启动命令，通过标准输入输出连接。',
    arguments: '启动参数', disconnected: '标准输入输出入口尚不可用', ws: 'WebSocket', wsDescription: '连接本机客户端',
    address: '当前连接地址', refresh: '重新检测 WebSocket', loading: '正在检测…', ready: '服务已就绪',
    off: '监听已关闭', unavailable: '服务暂不可用', readFailed: '无法读取 WebSocket 状态，请重新检测。',
    settings: '连接设置', unsaved: '未保存', port: '监听端口', auto: '自动', fixed: '固定',
    autoHint: '每次启动时，连接地址可能变化', fixedHint: '每次启动使用同一端口',
    invalidPort: '请输入 1–65535 之间的整数端口', save: '保存更改', cancel: '取消', retry: '重试监听', portSaved: '端口设置已保存。',
    token: '连接令牌', tokenStored: '已保存 · 重启后保持不变', tokenUnset: '启用监听后生成',
    rotate: '重新生成', tokenSaved: '新令牌已保存。', tokenPending: '新令牌待重启生效',
    disable: '停止监听', stopped: '监听已关闭。', failed: '无法保存连接设置，请重试。',
    restartHint: '修改正在使用的端口或令牌后，重启应用生效。',
    restart: '新设置已保存，重启后生效。重启后请重新复制连接配置。',
    portBusy: '监听端口已被占用或保留。请在连接设置中更换端口。',
    listenerFailed: 'WebSocket 服务无法启动。请检查连接设置后重试。',
    copy: '复制配置', copied: '已复制配置', copyFailed: '复制失败，请重新检测后重试。',
    example: '接入示例：Multica', exampleHelp: '在客户端中填写下方各项。此示例使用 Codex app-server 协议。',
    exampleSteps: ['在 Multica 中新增运行时，基础协议选择 codex。', '填写下方配置并保存。', '为 Agent 选择该运行时，创建工作区开始对话。'],
    exampleProtocol: '基础协议', exampleName: '显示名称', exampleDescription: '描述',
    exampleRuntime: '本地桌面助手运行时',
    exampleLaunch: '客户端会以 app-server --listen stdio:// 启动命令。',
    exampleCopy: '复制', exampleCopied: '已复制',
  },
  en: {
    title: 'Allow external tools to invoke local agents', description: 'Invoke the assistant through the command line or a local WebSocket. Choose the protocol supported by your client.',
    cli: 'Command-line entry (CLI)', cliDescription: 'For command-line tasks and clients launched through this command.',
    official: 'Official DeepSeek Harness CLI', cliHint: 'CLI and ACP use the official DSH profile and can run independently of the desktop app.',
    command: 'Command path', common: 'Common commands', copyCommand: 'Copy path', commandCopied: 'Path copied',
    copyAcp: 'Copy ACP configuration', acpCopied: 'ACP configuration copied', cliExamples: 'Command-line and ACP examples',
    profile: 'CLI and ACP session directory', pickProfile: 'Choose DSH directory', resetProfile: 'Use default directory',
    profileHint: 'Choose DSH_HOME to view read-only sessions under External conversations in the sidebar.',
    acpWindows: 'If the client cannot launch dsh.cmd directly, use the full path to a supported node.exe and pass the full path to the official DSH lib/bin.js followed by acp.',
    refreshCli: 'Recheck session directory', cliFailure: 'Unable to read the CLI session directory. Please recheck.',
    server: 'Codex app-server', serverDescription: 'Supports text, model lists, thread creation and resume, streaming updates, and interrupts. Choose a connection below.',
    stdio: 'stdio (command line)', stdioDescription: 'The client launches the command and connects through standard input and output.',
    arguments: 'Launch arguments', disconnected: 'The stdio entry point is unavailable', ws: 'WebSocket', wsDescription: 'Connect local clients',
    address: 'Current connection address', refresh: 'Recheck WebSocket', loading: 'Checking…', ready: 'Service is ready',
    off: 'Listener off', unavailable: 'Service is unavailable', readFailed: 'Unable to read WebSocket status. Please recheck.',
    settings: 'Connection settings', unsaved: 'Unsaved', port: 'Listening port', auto: 'Auto', fixed: 'Fixed',
    autoHint: 'The connection address may change after restarting.', fixedHint: 'Use the same port each time the app starts.',
    invalidPort: 'Enter an integer port from 1 to 65535.', save: 'Save changes', cancel: 'Cancel', retry: 'Retry listening', portSaved: 'Port settings saved.',
    token: 'Connection token', tokenStored: 'Saved · persists across restarts', tokenUnset: 'Generated when listening starts',
    rotate: 'Regenerate', tokenSaved: 'New token saved.', tokenPending: 'New token applies after restart',
    disable: 'Stop listening', stopped: 'Listener stopped.', failed: 'Unable to save the connection settings. Please try again.',
    restartHint: 'Changes to a running listener’s port or token apply after restarting the app.',
    restart: 'New settings saved. Restart the app to apply them, then copy the connection configuration again.',
    portBusy: 'The listening port is in use or reserved. Choose a different port in Connection settings.',
    listenerFailed: 'The WebSocket service could not start. Check the connection settings and try again.',
    copy: 'Copy configuration', copied: 'Configuration copied', copyFailed: 'Unable to copy the configuration. Recheck and try again.',
    example: 'Connection example: Multica', exampleHelp: 'Enter the values below in your client. This example uses Codex app-server.',
    exampleSteps: ['Add a runtime in Multica and select codex as its Base protocol.', 'Enter the settings below and save.', 'Select this runtime for your Agent, then create a workspace and start a conversation.'],
    exampleProtocol: 'Base protocol', exampleName: 'Display name', exampleDescription: 'Description',
    exampleRuntime: 'Local desktop assistant runtime',
    exampleLaunch: 'The client launches the command with app-server --listen stdio://.',
    exampleCopy: 'Copy', exampleCopied: 'Copied',
  },
};

type Labels = typeof labels.en;
const stdioArguments = ['app-server', '--listen', 'stdio://'];
const cliCommands = ['--help', 'headless --help', 'headless --json', 'acp'];
const cliExamples = [
  'dsh headless "Describe this project"',
  'dsh headless --json "Describe this project"',
  'dsh headless --session-id <id> "Continue"',
  'dsh acp',
];
const clipboard = (value: string) => window.harness.externalAccess.copyConfiguration(value);

function useCopy() {
  const [copied, setCopied] = useState<string>();
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const timer = useRef<number>();
  useEffect(() => () => { version.current++; window.clearTimeout(timer.current); }, []);
  async function copy(key: string, operation: () => Promise<void | boolean>) {
    const request = ++version.current;
    window.clearTimeout(timer.current);
    setCopied(undefined);
    setFailed(false);
    try {
      if (await operation() === false) throw new Error('Copy failed');
      if (request !== version.current) return;
      setCopied(key);
      timer.current = window.setTimeout(() => setCopied(undefined), 1800);
    } catch {
      if (request === version.current) setFailed(true);
    }
  }
  return { copied, failed, copy };
}

function CopyIcon({ copied }: { copied: boolean }) {
  return copied ? <CheckIcon className="external-copied-icon" aria-hidden="true" />
    : <ClipboardDocumentIcon aria-hidden="true" />;
}

function CommandLineCard({ t }: { t: Labels }) {
  const titleId = useId();
  const [profile, setProfile] = useState<string>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);
  const profileRequest = useRef(0);
  const { copied, failed, copy } = useCopy();
  const updateProfile = useCallback(async (select?: 'choose' | 'reset') => {
    const request = ++profileRequest.current;
    setPending(true);
    setFailure(false);
    try {
      const next = select ? await window.harness.externalAccess.selectOfficialProfile(select === 'reset' ? true : undefined)
        : await window.harness.externalAccess.officialProfile();
      if (request === profileRequest.current && next !== undefined) setProfile(next);
    } catch {
      if (request === profileRequest.current) setFailure(true);
    } finally {
      if (request === profileRequest.current) setPending(false);
    }
  }, []);
  useEffect(() => {
    void updateProfile();
    return () => { profileRequest.current += 1; };
  }, [updateProfile]);
  return <section className="external-card external-cli" aria-labelledby={titleId}>
    <div className="external-card-header">
      <div className="external-card-heading">
        <span className="external-card-icon"><CommandLineIcon aria-hidden="true" /></span>
        <div><h3 id={titleId}>{t.cli}</h3><p>{t.cliDescription}</p></div>
      </div>
      <div className="external-inline">
        <span className="external-badge">{t.official}</span>
        <button type="button" className="external-plain" disabled={pending} onClick={() => void updateProfile()}>
          <ArrowPathIcon className={pending ? 'external-refreshing' : undefined} aria-hidden="true" />{t.refreshCli}
        </button>
      </div>
    </div>
    <div className="external-command-line">
      <span>{t.command}</span><code>dsh</code>
      <button type="button" className="external-plain" onClick={() => void copy('command', () => clipboard('dsh'))}>
        <CopyIcon copied={copied === 'command'} />{copied === 'command' ? t.commandCopied : t.copyCommand}
      </button>
    </div>
    <div className="external-card-header">
      <div className="external-inline external-common-commands">
        <span>{t.common}</span>
        {cliCommands.map(command => <code key={command}>{command}</code>)}
        <button type="button" className="external-copy external-copy-small" onClick={() => void copy('acp', () =>
          clipboard(JSON.stringify({ command: 'dsh', args: ['acp'] }, null, 2)))}>
          <CopyIcon copied={copied === 'acp'} />{copied === 'acp' ? t.acpCopied : t.copyAcp}
        </button>
      </div>
      <p className="external-cli-hint">{t.cliHint}</p>
    </div>
    <details className="external-connection-example external-cli-profile">
      <summary>{t.profile}<ChevronDownIcon aria-hidden="true" /></summary>
      <div className="external-example-body">
        <div className="external-card-header">
          <p>{t.profileHint}</p>
          <div className="external-inline">
            <button type="button" className="external-outline" disabled={pending} onClick={() => void updateProfile('choose')}>{t.pickProfile}</button>
            <button type="button" className="external-plain" disabled={pending} onClick={() => void updateProfile('reset')}>{t.resetProfile}</button>
          </div>
        </div>
        <code className="external-code">{profile ?? '—'}</code>
        <h4>{t.cliExamples}</h4>
        <pre className="external-code">{cliExamples.join('\n')}</pre>
        <p>{t.acpWindows}</p>
      </div>
    </details>
    {failed && <p className="external-error" role="alert">{t.copyFailed}</p>}
    {failure && <p className="external-error" role="alert">{t.cliFailure}</p>}
    <span className="sr-only" aria-live="polite">{copied === 'command' ? t.commandCopied : copied === 'acp' ? t.acpCopied : ''}</span>
  </section>;
}

function ConnectionExample({ t, command }: { t: Labels; command?: string }) {
  const { copied, failed, copy } = useCopy();
  const fields = [
    [t.exampleProtocol, 'codex'],
    [t.exampleName, PRODUCT_NAME],
    [t.command, command],
    [t.exampleDescription, t.exampleRuntime],
  ] as const;
  return <details className="external-connection-example">
    <summary>{t.example}<ChevronDownIcon aria-hidden="true" /></summary>
    <div className="external-example-body">
      <p>{t.exampleHelp}</p>
      <ol>{t.exampleSteps.map((step, index) => <li key={step}><span>{index + 1}</span>{step}</li>)}</ol>
      <dl>{fields.map(([label, value]) => <div key={label}>
        <dt>{label}<button type="button" className="external-plain" disabled={!value} aria-label={t.exampleCopy + ' ' + label}
          onClick={() => { if (value) void copy(label, () => clipboard(value)); }}>
          <CopyIcon copied={copied === label} />{copied === label ? t.exampleCopied : t.exampleCopy}
        </button></dt>
        <dd>{value || '—'}</dd>
      </div>)}</dl>
      <p>{t.exampleLaunch}</p>
      {failed && <p className="external-error" role="alert">{t.copyFailed}</p>}
      <span className="sr-only" aria-live="polite">{copied ? t.exampleCopied + ' ' + copied : ''}</span>
    </div>
  </details>;
}

function StdioCard({ t, status }: { t: Labels; status?: ExternalAccessStatus }) {
  const titleId = useId();
  const command = status?.bridgeReady ? status.launcher : undefined;
  const { copied, failed, copy } = useCopy();
  return <section className="external-transport-card external-stdio" aria-labelledby={titleId}>
    <div><h4 id={titleId}>{t.stdio}</h4><p>{t.stdioDescription}</p></div>
    <div className="external-stdio-arguments">
      <span>{t.arguments}</span><code>{stdioArguments.join(' ')}</code>
    </div>
    <button type="button" className="external-copy" disabled={!command} onClick={() => {
      if (command) void copy('stdio', () => clipboard(JSON.stringify({ command, args: stdioArguments }, null, 2)));
    }}><CopyIcon copied={copied === 'stdio'} />{copied === 'stdio' ? t.copied : t.copy}</button>
    {status && !command && <p>{t.disconnected}</p>}
    {failed && <p className="external-error" role="alert">{t.copyFailed}</p>}
    <span className="sr-only" aria-live="polite">{copied === 'stdio' ? t.copied : ''}</span>
    <ConnectionExample t={t} command={command} />
  </section>;
}

const readExternalAccess = () => window.harness.externalAccess.status();

function WebSocketCard({ t, status, setStatus }: {
  t: Labels; status?: ExternalAccessStatus; setStatus: (value: ExternalAccessStatus) => void;
}) {
  const titleId = useId();
  const settingsId = useId();
  const portHelpId = useId();
  const portErrorId = useId();
  const portField = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  const dirtyPort = useRef(false);
  const [operation, setOperation] = useState<'read' | 'save' | 'rotate' | 'stop'>();
  const [expanded, setExpanded] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [input, setInput] = useState('');
  const [touched, setTouched] = useState(false);
  const [rotated, setRotated] = useState(false);
  const [result, setResult] = useState<'save' | 'rotate' | 'stop'>();
  const [failure, setFailure] = useState<'read' | 'write'>();
  const { copied, failed, copy } = useCopy();

  const reset = useCallback((next: ExternalAccessStatus) => {
    dirtyPort.current = false;
    setAutomatic(!next.configuredPort);
    const activePort = next.webSocketUrl ? new URL(next.webSocketUrl).port : '';
    setInput(next.configuredPort ? String(next.configuredPort) : activePort);
    setTouched(false);
    setResult(undefined);
  }, []);
  const update = useCallback(async (kind: 'read' | 'save' | 'rotate' | 'stop', action: () => Promise<ExternalAccessStatus>) => {
    const request = ++latest.current;
    setOperation(kind);
    setFailure(undefined);
    setResult(undefined);
    try {
      const next = await action();
      if (request !== latest.current) return;
      setStatus(next);
      if (kind === 'save' || kind === 'stop' || (kind === 'read' && !dirtyPort.current)) reset(next);
      if (kind === 'rotate') setRotated(next.restartRequired);
      else if (!next.restartRequired) setRotated(false);
      if (kind !== 'read') setResult(kind);
    } catch {
      if (request === latest.current) setFailure(kind === 'read' ? 'read' : 'write');
    } finally {
      if (request === latest.current) setOperation(undefined);
    }
  }, [reset, setStatus]);
  useEffect(() => {
    void update('read', readExternalAccess);
    return () => { latest.current += 1; };
  }, [update]);

  const busy = operation !== undefined;
  const port = automatic ? 0 : Number(input);
  const valid = automatic || /^\d{1,5}$/.test(input) && port > 0 && port <= 65535;
  const changed = !!status && (!valid || port !== status.configuredPort);
  const ready = !!status?.webSocketUrl;
  const configured = status?.configuredPort !== undefined;
  const retryable = configured && !!status?.webSocketError;
  const save = () => {
    if (!valid) { setTouched(true); portField.current?.focus(); return; }
    void update('save', () => window.harness.externalAccess.configure(port));
  };
  const resetDraftFeedback = () => {
    dirtyPort.current = true;
    setTouched(false);
    setResult(undefined);
  };
  return <section className="external-transport-card app-server-connection" aria-labelledby={titleId}>
    <div className="external-card-header">
      <div className="external-card-heading">
        <span className="external-card-icon external-websocket-icon"><LinkIcon aria-hidden="true" /></span>
        <div><h4 id={titleId}>{t.ws}</h4><p>{t.wsDescription}</p></div>
      </div>
      <div className="external-inline">
        <span className="external-websocket-status" data-ready={ready && !busy} role="status">
          <i aria-hidden="true" />{operation === 'read' ? t.loading : ready ? t.ready : status?.webSocketError || failure ? t.unavailable : t.off}
        </span>
        <button type="button" className="external-plain external-icon-button" disabled={busy} aria-label={t.refresh} title={t.refresh}
          onClick={() => void update('read', readExternalAccess)}>
          <ArrowPathIcon className={operation === 'read' ? 'external-refreshing' : undefined} aria-hidden="true" />
        </button>
      </div>
    </div>
    <div className="external-websocket-address"><span>{t.address}</span><code>{status?.webSocketUrl ?? '—'}</code></div>
    <button type="button" className="external-copy" disabled={!ready || busy}
      onClick={() => void copy('websocket', () => window.harness.externalAccess.copyWebSocket())}>
      <CopyIcon copied={copied === 'websocket'} />{copied === 'websocket' ? t.copied : t.copy}
    </button>
    <div className="external-websocket-settings">
      <button type="button" className="external-plain external-settings-toggle" aria-expanded={expanded}
        aria-controls={settingsId} onClick={() => setExpanded(value => !value)}>
        <span>{t.settings}</span>
        <span className="external-inline">{changed && dirtyPort.current && <span className="external-warning">{t.unsaved}</span>}
          <ChevronDownIcon className="app-server-settings-chevron" aria-hidden="true" /></span>
      </button>
      <div className="external-expanded-settings" id={settingsId} hidden={!expanded}>
        <form className="app-server-port-row" noValidate onSubmit={event => {
          event.preventDefault();
          if ((changed || retryable) && !busy) save();
        }}>
          <span className="app-server-port-label">{t.port}</span>
          <div className="app-server-port-controls">
            <div className="app-server-port-modes" role="group" aria-label={t.port}>
              {[true, false].map(mode => <button key={String(mode)} type="button" aria-pressed={automatic === mode}
                disabled={busy || !status} onClick={() => { setAutomatic(mode); resetDraftFeedback(); }}>
                {mode ? t.auto : t.fixed}
              </button>)}
            </div>
            {!automatic && <input ref={portField} type="number" inputMode="numeric" min={1} max={65535} step={1}
              className="app-server-port-input" disabled={busy || !status} value={input} aria-label={t.port}
              aria-invalid={touched && !valid} aria-describedby={portHelpId + (touched && !valid ? ' ' + portErrorId : '')}
              onChange={event => { setInput(event.currentTarget.value); resetDraftFeedback(); }}
              onBlur={() => setTouched(true)} />}
          </div>
          <div className="app-server-port-detail">
            <p id={portHelpId}>{automatic ? t.autoHint : t.fixedHint}</p>
            {touched && !valid && <p id={portErrorId} className="external-error" role="alert">{t.invalidPort}</p>}
            {(changed || retryable) && <div className="external-inline">
              <button type="submit" className="external-outline" disabled={busy}>{changed ? t.save : t.retry}</button>
              {changed && dirtyPort.current && <button type="button" className="external-plain" disabled={busy}
                onClick={() => { if (status) reset(status); }}>{t.cancel}</button>}
            </div>}
          </div>
        </form>
        <div className="app-server-token-row">
          <span>{t.token}</span>
          <div className="external-token-controls">
            <span><ShieldCheckIcon aria-hidden="true" data-ready={configured} />{configured ?
              rotated && status?.restartRequired ? t.tokenPending : t.tokenStored : t.tokenUnset}</span>
            <button type="button" className="external-plain external-text-action" disabled={!configured || busy}
              onClick={() => void update('rotate', () => window.harness.externalAccess.rotate())}>{t.rotate}</button>
          </div>
        </div>
        {configured && <button type="button" className="external-outline external-stop-listener" disabled={busy}
          onClick={() => void update('stop', () => window.harness.externalAccess.configure())}>{t.disable}</button>}
        {!status?.restartRequired && <p className="external-restart-hint"><InformationCircleIcon aria-hidden="true" />{t.restartHint}</p>}
      </div>
    </div>
    {status?.restartRequired && <p className="app-server-pending-notice" role="status">
      <ClockIcon aria-hidden="true" />{t.restart}
    </p>}
    {status?.webSocketError && <p className="external-error" role="alert">{status.webSocketError === 'port-in-use' ? t.portBusy : t.listenerFailed}</p>}
    {(failure || failed) && <p className="external-error" role="alert">
      {failure === 'read' ? t.readFailed : failure === 'write' ? t.failed : t.copyFailed}
    </p>}
    {result && !status?.restartRequired && !status?.webSocketError && <p className="external-saved" role="status">
      {result === 'save' ? t.portSaved : result === 'rotate' ? t.tokenSaved : t.stopped}
    </p>}
    <span className="sr-only" aria-live="polite">{copied === 'websocket' ? t.copied : ''}</span>
  </section>;
}

export function ExternalAccessSettings() {
  const t = labels[useLanguage()];
  const titleId = useId();
  const [status, setStatus] = useState<ExternalAccessStatus>();
  return <div className="external-access-settings">
    <header className="external-access-intro"><h2>{t.title}</h2><p>{t.description}</p></header>
    <CommandLineCard t={t} />
    <section className="external-card external-protocol" aria-labelledby={titleId}>
      <header className="external-card-heading">
        <span className="external-card-icon"><LinkIcon aria-hidden="true" /></span>
        <div><h3 id={titleId}>{t.server}</h3><p>{t.serverDescription}</p></div>
      </header>
      <div className="external-transport-grid">
        <StdioCard t={t} status={status} />
        <WebSocketCard t={t} status={status} setStatus={setStatus} />
      </div>
    </section>
  </div>;
}
