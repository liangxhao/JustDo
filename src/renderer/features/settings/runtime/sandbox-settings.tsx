import { ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import { CommandMode, type CommandSandboxSettings, SandboxStatus } from '@shared/security/command-sandbox.js';
import { useLanguage } from '@/services/i18n';
import './sandbox-settings.css';

const copy = {
  zh: {
    title: '任务执行方式', description: '选择模型如何执行工作目录中的命令。',
    local: '本机执行', localHelp: '直接使用当前系统用户权限运行命令。',
    sandbox: '沙盒执行', sandboxHelp: '主要将命令写入限制在工作目录和私有临时目录。读取和联网仍按当前用户权限进行。',
    acl: '需要能调整工作目录权限。Windows 会保留沙盒创建的权限更改。',
    [SandboxStatus.Ready]: '部分写入隔离已就绪', [SandboxStatus.Unavailable]: '写入隔离自检未通过',
    [SandboxStatus.Unsupported]: '当前系统不支持此沙盒',
    checking: '正在检查沙盒…', switching: '正在切换执行方式…', refresh: '刷新',
    saveFailed: '无法切换执行方式，请稍后重试。',
  },
  en: {
    title: 'Task execution mode', description: 'Choose how the model runs commands in the working folder.',
    local: 'Run locally', localHelp: 'Commands run directly with your current system permissions.',
    sandbox: 'Run in sandbox', sandboxHelp: 'Restrict most writes to the working folder and private temporary folder. Reads and networking retain your system permissions.',
    acl: 'You need permission to adjust the working folder. Windows retains the access changes made by the sandbox.',
    [SandboxStatus.Ready]: 'Partial write isolation ready', [SandboxStatus.Unavailable]: 'Write isolation check failed',
    [SandboxStatus.Unsupported]: 'This sandbox is unavailable on this platform',
    checking: 'Checking the sandbox…', switching: 'Switching execution mode…', refresh: 'Refresh',
    saveFailed: 'Could not switch execution mode. Try again.',
  },
};

export function SandboxSettings({ busy, lock }: { busy: boolean; lock(value: boolean): void }) {
  const t = copy[useLanguage()];
  const [settings, setSettings] = useState<CommandSandboxSettings>();
  const [revision, refresh] = useState(0);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setChecking(true);
    setCheckFailed(false);
    void window.harness.commandSandbox(revision ? 'refresh' : undefined).then(value => {
      if (current) setSettings(value);
    }, () => {
      if (current) setCheckFailed(true);
    }).finally(() => {
      if (current) setChecking(false);
    });
    return () => { current = false; };
  }, [revision]);

  async function select(mode: CommandMode) {
    if (busy || !settings || saving || checking || settings.mode === mode) return;
    lock(true);
    setSaving(true);
    setSaveFailed(false);
    try { setSettings(await window.harness.commandSandbox(mode)); }
    catch { setSaveFailed(true); }
    finally { setSaving(false); lock(false); }
  }

  const disabled = busy || saving || checking || !settings;
  const status = checkFailed ? SandboxStatus.Unavailable : settings?.status ?? SandboxStatus.Unavailable;
  const ready = status === SandboxStatus.Ready;
  const StatusIcon = checking ? ArrowPathIcon : ready ? CheckCircleIcon : ExclamationTriangleIcon;
  return <section id="sandbox-settings" aria-labelledby="sandbox-settings-heading">
    <h2 id="sandbox-settings-heading">{t.title}</h2>
    <p>{t.description}</p>
    {saving && <p role="status">{t.switching}</p>}
    <div className="sandbox-options" role="radiogroup" aria-labelledby="sandbox-settings-heading">
      <div className="sandbox-option">
        <label>
          <input id="sandbox-local" type="radio" name="command-execution-mode" disabled={disabled}
            checked={settings?.mode === CommandMode.Local} onChange={() => void select(CommandMode.Local)} />
          <span><strong>{t.local}</strong><small>{t.localHelp}</small></span>
        </label>
      </div>
      <div className="sandbox-option">
        <label>
          <input id="sandbox-isolated" type="radio" name="command-execution-mode" disabled={disabled || !ready}
            checked={settings?.mode === CommandMode.Sandbox} onChange={() => void select(CommandMode.Sandbox)} />
          <span><strong>{t.sandbox}</strong><small>{t.sandboxHelp}</small><small>{t.acl}</small></span>
        </label>
        <div className="sandbox-status">
          <span role="status" data-sandbox-status={checking ? 'checking' : status}>
            <StatusIcon aria-hidden="true" />{checking ? t.checking : t[status]}
          </span>
          {settings?.status !== SandboxStatus.Unsupported && <button type="button" id="refresh-sandbox-status"
            disabled={checking || saving} onClick={() => refresh(value => value + 1)}>
            <ArrowPathIcon aria-hidden="true" />{t.refresh}
          </button>}
        </div>
      </div>
    </div>
    {saveFailed && <p role="alert">{t.saveFailed}</p>}
  </section>;
}
