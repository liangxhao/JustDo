import {
  CheckIcon, ChevronDownIcon, ExclamationCircleIcon, HandRaisedIcon, ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { useId, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { PermissionMode } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { PermissionConfirmation } from '../approvals/permission-confirmation';
import { permissionCopy } from '../approvals/permission-copy';
import { useComposerMenu } from './composer-menu';
import './composer-permission-picker.css';

const icons = {
  [PermissionMode.ReadOnly]: HandRaisedIcon,
  [PermissionMode.Workspace]: ShieldCheckIcon,
  [PermissionMode.Full]: ExclamationCircleIcon,
};

export function ComposerPermissionPicker({ mode, disabled, choose }: {
  mode: PermissionMode; disabled: boolean; choose(mode: PermissionMode): void;
}) {
  const t = permissionCopy[useLanguage()];
  const id = useId();
  const [confirming, confirm] = useState(false);
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(!disabled, 'left');
  const ModeIcon = icons[mode];
  useLayoutEffect(() => {
    if (disabled) confirm(false);
  }, [disabled]);

  return <div className="composer-permissions">
    <button ref={trigger} type="button" id="composer-permission-picker" data-permission-mode={mode}
      disabled={disabled} aria-label={t.title + ' · ' + t[mode].name} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={toggle} onKeyDown={triggerKey}>
      <ModeIcon aria-hidden="true" />{t[mode].name}<ChevronDownIcon aria-hidden="true" />
    </button>
    {expanded && createPortal(<div ref={menu} id={id} className="composer-menu composer-permission-menu" role="menu"
      aria-label={t.title} onKeyDown={menuKey}>
      {Object.values(PermissionMode).map(option => {
        const Icon = icons[option];
        return <button type="button" role="menuitemradio" tabIndex={-1} key={option} data-permission-option={option}
          aria-checked={option === mode} onClick={() => {
            close();
            if (option === mode) return;
            if (option === PermissionMode.Full) confirm(true);
            else choose(option);
          }}>
          <Icon aria-hidden="true" />
          <span><strong>{t[option].name}</strong><small>{t[option].description}</small></span>
          <i aria-hidden="true">{option === mode && <CheckIcon />}</i>
        </button>;
      })}
    </div>, document.body)}
    {!disabled && confirming && <PermissionConfirmation cancel={() => confirm(false)} confirm={() => {
      confirm(false);
      choose(PermissionMode.Full);
    }} />}
  </div>;
}
