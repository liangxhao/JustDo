import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import './group-dialog.css';

const colors = [
  ['#ef6a6a', '珊瑚红', 'Coral'],
  ['#e9894a', '琥珀橙', 'Amber'],
  ['#d6a51d', '赭黄', 'Ochre'],
  ['#84b83f', '叶绿', 'Leaf green'],
  ['#3daf7d', '翡翠绿', 'Emerald'],
  ['#359daf', '青色', 'Cyan'],
  ['#4f8edc', '蓝色', 'Blue'],
  ['#6f7ed8', '靛蓝', 'Indigo'],
  ['#956fd1', '紫罗兰', 'Violet'],
  ['#bf68bd', '兰花紫', 'Orchid'],
  ['#d96893', '玫瑰粉', 'Rose'],
  ['#8b72ca', '紫水晶', 'Amethyst'],
  ['#52a96a', '绿色', 'Green'],
  ['#74839a', '蓝灰', 'Slate'],
  ['#81766f', '石灰色', 'Stone'],
  ['#9297a3', '灰色', 'Gray'],
] as const;

const groupColors = colors.map(([value]) => value);

const labels = {
  zh: {
    createTitle: '新建分组', name: '分组名称', placeholder: '输入分组名称', color: '分组颜色',
    create: '创建', cancel: '取消', remove: '删除', deleteTitle: '删除分组',
    confirm: '确定删除该分组吗？', note: '分组内的会话将变为未分组状态',
  },
  en: {
    createTitle: 'New Group', name: 'Group Name', placeholder: 'Enter group name', color: 'Group Color',
    create: 'Create', cancel: 'Cancel', remove: 'Delete', deleteTitle: 'Delete Group',
    confirm: 'Are you sure you want to delete this group?', note: 'Sessions in this group will become ungrouped',
  },
};

export function GroupColorOptions({ color, select, label }: { color: string; select(color: string): void; label: string }) {
  const name = useId();
  const chinese = i18nService.getLanguage() === 'zh';
  return <div className="group-color-options" role="radiogroup" aria-label={label}>
    {colors.map(([value, zh, en]) =>
      <input key={value} type="radio" name={name} value={value} data-group-color={value}
        aria-label={chinese ? zh : en} title={chinese ? zh : en}
        checked={color.toLowerCase() === value} style={{ backgroundColor: value }}
        onChange={() => select(value)} />)}
  </div>;
}

function GroupDialog({ id, children, onDismiss }: { id: string; children: ReactNode; onDismiss(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="group-editor" id={id} aria-labelledby={id + '-title'} onClose={onDismiss}
    onPointerDown={event => { backdropPress.current = event.target === event.currentTarget; }}
    onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) onDismiss();
      backdropPress.current = false;
    }}>{children}</dialog>;
}

export function CreateGroupDialog({ colors: existing, onCreate, onDismiss }: {
  colors: readonly string[];
  onCreate(value: { name: string; color: string }): void;
  onDismiss(): void;
}) {
  const t = labels[i18nService.getLanguage()];
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(() => {
    const used = new Set(existing.map(value => value.toLowerCase()));
    return groupColors.find(value => !used.has(value)) ?? groupColors[0];
  });
  return <GroupDialog id="group-create-dialog" onDismiss={onDismiss}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!name.trim()) return;
      onCreate({ name: name.trim(), color });
      onDismiss();
    }}>
      <header><h2 id="group-create-dialog-title">{t.createTitle}</h2></header>
      <div className="group-create-fields">
        <label htmlFor="group-name">{t.name}</label>
        <input id="group-name" type="text" value={name} maxLength={60} placeholder={t.placeholder} autoFocus
          onChange={event => setName(event.target.value)} />
        <span>{t.color}</span>
        <GroupColorOptions color={color} select={setColor} label={t.color} />
      </div>
      <footer>
        <button type="button" onClick={onDismiss}>{t.cancel}</button>
        <button className="primary-action" type="submit" disabled={!name.trim()}>{t.create}</button>
      </footer>
    </form>
  </GroupDialog>;
}

export function DeleteGroupDialog({ name, onDelete, onDismiss }: { name?: string; onDelete(): void; onDismiss(): void }) {
  const t = labels[i18nService.getLanguage()];
  return <GroupDialog id="group-delete-dialog" onDismiss={onDismiss}>
    <form onSubmit={event => {
      event.preventDefault();
      onDelete();
      onDismiss();
    }}>
      <header>
        <span className="group-delete-warning"><ExclamationTriangleIcon aria-hidden="true" /></span>
        <h2 id="group-delete-dialog-title">{t.deleteTitle}</h2>
      </header>
      <div className="group-delete-fields">
        <p>{t.confirm}</p>
        {name && <p className="group-delete-name">&quot;{name}&quot;</p>}
        <p>{t.note}</p>
      </div>
      <footer>
        <button type="button" onClick={onDismiss}>{t.cancel}</button>
        <button type="submit" data-delete-group>{t.remove}</button>
      </footer>
    </form>
  </GroupDialog>;
}
