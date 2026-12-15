import {
  CheckIcon, ChevronUpIcon, ExclamationCircleIcon, HandRaisedIcon, ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { PermissionMode } from '@shared/protocol.js';
import { useComposerMenu } from './composer-menu';
import { useLanguage } from '@/services/i18n';
import './composer-permission-picker.css';

const copy = {
  zh: {
    title: '会话权限模式',
    [PermissionMode.ReadOnly]: { name: '只读', description: '只能查看和搜索工作目录中的文件。' },
    [PermissionMode.Workspace]: { name: '工作区', description: '写入文件或执行命令时逐次请求批准。' },
    [PermissionMode.Full]: { name: '完全权限', description: '已启用的工作目录写入和命令工具无需逐次批准。' },
    confirm: '为此会话启用完全权限？', enable: '启用完全权限', cancel: '取消',
    detail: '命令遵循「沙箱与隔离」中的执行方式。本机执行时可以读取或修改工作目录之外的文件。',
  },
  en: {
    title: 'Session permissions',
    [PermissionMode.ReadOnly]: { name: 'Read only', description: 'Browse and search files in the working folder.' },
    [PermissionMode.Workspace]: { name: 'Workspace', description: 'Ask before writing files or running commands.' },
    [PermissionMode.Full]: { name: 'Full access', description: 'Run enabled workspace write and command tools without individual approval.' },
    confirm: 'Enable full access for this chat?', enable: 'Enable full access', cancel: 'Cancel',
    detail: 'Commands follow Sandbox & isolation settings. Local execution can read or change files outside the working folder.',
  },
};

const icons = {
  [PermissionMode.ReadOnly]: HandRaisedIcon,
  [PermissionMode.Workspace]: ShieldCheckIcon,
  [PermissionMode.Full]: ExclamationCircleIcon,
};

export function ComposerPermissionPicker({ mode, disabled, choose }: {
  mode: PermissionMode;
  disabled: boolean;
  choose(mode: PermissionMode): void;
}) {
  const t = copy[useLanguage()];
  const id = useId();
  const heading = useId();
  const detail = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [confirming, confirm] = useState(false);
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(!disabled);
  const ModeIcon = icons[mode];
  useLayoutEffect(() => {
    if (!expanded) confirm(false);
    else if (confirming) cancel.current?.focus();
  }, [expanded, confirming]);

  return <div className="composer-permissions">
    <button ref={trigger} type="button" id="composer-permission-picker" data-permission-mode={mode}
      disabled={disabled} aria-label={t.title + ' · ' + t[mode].name} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={toggle} onKeyDown={triggerKey}>
      <ModeIcon aria-hidden="true" />{t[mode].name}<ChevronUpIcon aria-hidden="true" />
    </button>
    {expanded && createPortal(<div ref={menu} id={id} className="composer-menu composer-permission-menu" role="menu"
      aria-label={t.title} onKeyDown={menuKey}>
      {confirming ? <div className="composer-permission-confirm" role="group" aria-labelledby={heading} aria-describedby={detail}>
        <strong id={heading}>{t.confirm}</strong>
        <p id={detail}>{t.detail}</p>
        <div>
          <button type="button" role="menuitem" tabIndex={-1} ref={cancel} id="cancel-full-permission" onClick={close}>
            {t.cancel}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} id="confirm-full-permission"
            aria-describedby={detail}
            onClick={() => { close(); choose(PermissionMode.Full); }}>
            {t.enable}
          </button>
        </div>
      </div> : Object.values(PermissionMode).map(option => {
        const Icon = icons[option];
        return <button type="button" role="menuitemradio" tabIndex={-1} key={option} data-permission-option={option}
          aria-checked={option === mode} onClick={() => {
            if (option !== mode && option === PermissionMode.Full) confirm(true);
            else {
              close();
              if (option !== mode) choose(option);
            }
          }}>
          <Icon aria-hidden="true" />
          <span><strong>{t[option].name}</strong><small>{t[option].description}</small></span>
          <i aria-hidden="true">{option === mode && <CheckIcon />}</i>
        </button>;
      })}
    </div>, document.body)}
  </div>;
}
