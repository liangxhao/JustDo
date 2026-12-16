import { PaperClipIcon, PlusIcon } from '@heroicons/react/24/outline';
import { useId } from 'react';
import { createPortal } from 'react-dom';

import { useComposerMenu } from './composer-menu';
import type { ComposerCommand } from './presets/preset-commands';
import { useLanguage } from '@/services/i18n';

const copy = {
  zh: { add: '添加', commands: '快捷命令', attach: '添加文件' },
  en: { add: 'Add', commands: 'Commands', attach: 'Attach files' },
};

export function ComposerAddMenu({ canAttach, attach, commands, chooseCommand }: {
  canAttach: boolean;
  attach(): void;
  commands: readonly ComposerCommand[];
  chooseCommand(command: ComposerCommand): void;
}) {
  const t = copy[useLanguage()];
  const id = useId();
  const available = canAttach || commands.length > 0;
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(available, 'left', 340);
  function commandRow(command: ComposerCommand) {
    const Icon = command.icon;
    return <button key={command.name} type="button" role="menuitem" tabIndex={-1} id={'composer-command-' + command.name}
      title={command.description} onClick={() => { close(); chooseCommand(command); }}>
      <Icon aria-hidden="true" />
      <span className="composer-command-label">{command.label}</span>
      <kbd>{command.line}</kbd>
      <span className="composer-command-description">{command.description}</span>
    </button>;
  }

  return <>
    <button ref={trigger} type="button" id="composer-add" disabled={!available}
      title={t.add} aria-label={t.add}
      aria-haspopup="menu" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      onClick={toggle} onKeyDown={triggerKey}><PlusIcon aria-hidden="true" /></button>
    {expanded && createPortal(<div ref={menu} id={id} className="composer-menu composer-add-menu"
      role="menu" aria-label={t.add} onKeyDown={menuKey}>
      <div role="group" aria-label={t.add}>
        {!!commands.length && <div className="composer-add-heading" aria-hidden="true">{t.add}</div>}
        <button type="button" role="menuitem" tabIndex={-1} id="attach-files" disabled={!canAttach}
          onClick={() => { close(); attach(); }}><PaperClipIcon aria-hidden="true" />
          <span className="composer-add-label">{t.attach}</span>
        </button>
        {commands.filter(command => command.group === 'add').map(commandRow)}
      </div>
      {!!commands.length && <div role="group" aria-label={t.commands}>
        <div className="composer-add-heading" aria-hidden="true">{t.commands}</div>
        {commands.filter(command => command.group === 'commands').map(commandRow)}
      </div>}
    </div>, document.body)}
  </>;
}
