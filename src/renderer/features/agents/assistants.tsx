import { ArchiveBoxIcon, DocumentDuplicateIcon, MagnifyingGlassIcon, PlusIcon, SparklesIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Assistant, AssistantChange } from '@shared/agents/assistants.js';
import type { ModelInfo } from '@shared/protocol.js';
import { i18nService, useLanguage } from '@/services/i18n';
import './assistant-settings.css';

const copy = {
  zh: {
    title: '助手', manager: '助手档案', default: '默认助手', select: '使用此助手', active: '使用中', create: '新建助手', duplicate: '复制助手',
    name: '名称', namePlaceholder: '例如：研究助手', instructions: '角色指令', save: '保存', cancel: '取消', archive: '归档助手', restore: '恢复助手',
    search: '搜索名称或角色指令', status: '助手状态', all: '全部', available: '可用', archived: '已归档', noMatches: '没有匹配的助手',
    summary: (total: number, available: number) => `${total} 位助手 · ${available} 位可用`,
    note: '为不同工作配置专长。切换助手会在当前工作目录中打开对应的会话列表。',
    mainLabel: '主助手 · 默认对话助手', profile: '基础配置', newProfile: '为新助手配置名称和角色指令', unsaved: '有未保存的修改',
    discard: '放弃尚未保存的修改？', discardAction: '放弃修改',
    unavailable: '保存一份本机模型配置后即可管理助手。', failed: '操作失败，请检查名称是否重复，或稍后再试。',
    confirm: (name: string) => `归档「${name}」后，使用它的模型会切回默认助手。恢复并重新选择后可查看原对话。`,
    archiveDraft: '当前未保存的修改将被放弃。',
    builtIn: '默认助手使用当前模型的自定义指令。', dirty: '请先保存当前配置，再管理助手。', suffix: ' 副本',
  },
  en: {
    title: 'Assistant', manager: 'Assistant profiles', default: 'Default assistant', select: 'Use assistant', active: 'In use',
    create: 'New assistant', duplicate: 'Duplicate assistant',
    name: 'Name', namePlaceholder: 'For example, Research assistant', instructions: 'Role instructions', save: 'Save', cancel: 'Cancel',
    archive: 'Archive assistant', restore: 'Restore assistant', search: 'Search names or role instructions', status: 'Assistant status',
    all: 'All', available: 'Available', archived: 'Archived', noMatches: 'No matching assistants',
    summary: (total: number, available: number) => `${total} assistants · ${available} available`,
    note: 'Configure assistants for different tasks. Each assistant has its own conversations in the current workspace.',
    mainLabel: 'Main assistant · Default for conversations', profile: 'Profile settings', newProfile: 'Set a name and role for this assistant',
    unsaved: 'Unsaved changes', discard: 'Discard unsaved changes?', discardAction: 'Discard changes',
    unavailable: 'Save a local model configuration to manage assistants.', failed: 'Could not apply changes. Check the name for duplicates or try again.',
    confirm: (name: string) => `Models using ${name} will switch to the default. Restore and select it again to see its conversations.`,
    archiveDraft: 'Unsaved changes will be discarded.',
    builtIn: 'The default assistant uses the current model’s custom instructions.', dirty: 'Save your model changes before managing assistants.', suffix: ' copy',
  },
};

export function AssistantPicker({ model, disabled, choose }: {
  model: ModelInfo; disabled: boolean; choose(id: string): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const roles = model.assistants.filter(row => !row.archived);
  if (!roles.length) return null;
  return <select id="assistant-picker" aria-label={t.title} disabled={disabled} value={model.assistantId ?? ''}
    onChange={event => choose(event.target.value)}>
    <option value="">{t.default}</option>
    {roles.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
  </select>;
}

const filters = ['all', 'available', 'archived'] as const;
type Draft = Pick<Assistant, 'name' | 'instructions'> & { id?: string };
type Confirmation = { kind: 'archive'; target: string; name: string } | { kind: 'discard'; accept(): void };

function Avatar({ name }: { name: string }) {
  const characters = Array.from(name.trim());
  const color = characters.reduce((sum, character) => sum + character.codePointAt(0)!, 0) % 4;
  return <span className="assistant-avatar" data-color={color} aria-hidden="true">
    <span>{characters[0]?.toLocaleUpperCase() || '✦'}</span>
  </span>;
}

function AssistantConfirmation({ kind, name, locked, unsaved, accept, dismiss }: {
  kind: Confirmation['kind']; name?: string; locked: boolean; unsaved: boolean; accept(): void; dismiss(): void;
}) {
  const t = copy[useLanguage()];
  const archive = kind === 'archive';
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  return <dialog className="model-settings assistant-confirmation" id={`assistant-${kind}-dialog`} ref={dialog}
    aria-labelledby="assistant-confirm-title" aria-describedby={archive ? 'assistant-confirm-message' : undefined} onClose={dismiss}>
    <h2 id="assistant-confirm-title">{archive ? t.archive : t.discard}</h2>
    {archive && name && <p id="assistant-confirm-message">{t.confirm(name)}{unsaved && ' ' + t.archiveDraft}</p>}
    <footer>
      <button type="button" onClick={() => dialog.current?.close()}>{t.cancel}</button>
      <button type="button" className={archive ? 'assistant-archive-confirm' : 'primary-action'} disabled={archive && locked} onClick={() => {
        dialog.current?.close();
        accept();
      }}>
        {archive ? t.archive : t.discardAction}
      </button>
    </footer>
  </dialog>;
}

export function AssistantSettings({ model, locked, dirty, editing, lock, apply }: {
  model: ModelInfo; locked: boolean; dirty: boolean; editing(value: boolean): void;
  lock(value: boolean): void; apply(input: AssistantChange): Promise<void>;
}) {
  const t = copy[useLanguage()];
  const [target, select] = useState(model.assistantId ?? '');
  const [draft, setDraft] = useState<Draft>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<typeof filters[number]>('all');
  const [confirmation, confirm] = useState<Confirmation>();
  const [failed, fail] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const id = model.activeId;
  if (!id || !model.model || dirty) return <div className="assistant-manager">
    <p className="assistant-notice" role="status">{!id || !model.model ? t.unavailable : t.dirty}</p>
  </div>;
  const current = model.assistantId ?? '';
  const roles = model.assistants;
  const selected = roles.find(row => row.id === target);
  const isNew = !!draft && !draft.id;
  const isDefault = !selected && !isNew;
  const archived = !!selected?.archived && !isNew;
  const profile = draft ?? selected;
  const displayName = profile?.name.trim() || (isNew ? t.create : selected?.name ?? t.default);
  const canSave = !!draft?.name.trim() && !!draft.instructions.trim();
  const inUse = !isNew && (selected?.id ?? '') === current;
  const term = query.trim().toLocaleLowerCase();
  const shown = [{ id: '', name: t.default, instructions: t.mainLabel, archived: false }, ...roles].filter(row =>
    (filter === 'all' || row.archived === (filter === 'archived')) &&
    [row.name, row.instructions].some(text => text.toLocaleLowerCase().includes(term)));

  function edit(next?: Draft) {
    setDraft(next);
    fail(false);
    editing(!!next);
  }

  function begin(next: Draft) {
    edit(next);
    requestAnimationFrame(() => nameInput.current?.focus());
  }

  function navigate(proceed: () => void) {
    if (draft) confirm({ kind: 'discard', accept: proceed });
    else proceed();
  }

  function update(field: 'name' | 'instructions', value: string) {
    if (!profile || archived) return;
    const next = { id: profile.id, name: profile.name, instructions: profile.instructions, [field]: value };
    edit(selected && next.id === selected.id && next.name === selected.name && next.instructions === selected.instructions ? undefined : next);
  }

  async function submit(change: AssistantChange) {
    if (locked) return;
    lock(true);
    fail(false);
    try { await apply(change); }
    catch { fail(true); }
    finally { lock(false); }
  }

  return <section className="assistant-manager" aria-label={t.title}>
    <header className="assistant-manager-heading">
      <div className="assistant-manager-summary">
        <span className="assistant-manager-icon"><SparklesIcon aria-hidden="true" /></span>
        <div><h2>{t.manager}</h2><p>{t.summary(roles.length + 1, roles.filter(row => !row.archived).length + 1)}</p></div>
      </div>
      <button type="button" id="new-assistant" className="primary-action" disabled={locked}
        onClick={() => navigate(() => begin({ name: '', instructions: '' }))}><PlusIcon aria-hidden="true" />{t.create}</button>
    </header>
    <p className="assistant-intro">{t.note}</p>
    <div className="assistant-manager-layout">
      <nav className="assistant-roster-controls" aria-label={t.title}>
        <label className="assistant-search"><MagnifyingGlassIcon aria-hidden="true" />
          <input id="assistant-search" type="search" aria-label={t.search} placeholder={t.search} value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="assistant-filters" role="group" aria-label={t.status}>
          {filters.map(item => <button type="button" key={item} data-filter={item} aria-pressed={filter === item}
            onClick={() => setFilter(item)}>{t[item]}</button>)}
        </div>
        <div className="assistant-roster">
          {shown.map(row => <button type="button" className="assistant-entry" data-assistant={row.id} key={row.id}
            disabled={locked} aria-pressed={!isNew && row.id === (selected?.id ?? '')} onClick={() => {
              if (!isNew && row.id === target) return;
              navigate(() => { select(row.id); edit(); });
            }}>
            <Avatar name={row.name} />
            <span className="assistant-entry-body">
              <span className="assistant-entry-title"><bdi>{row.name}</bdi>
                <span className="assistant-status-dot" data-archived={row.archived} aria-hidden="true" />
              </span>
              <span className="assistant-entry-note">{row.archived ? t.archived : row.instructions.split('\n')[0]}</span>
            </span>
          </button>)}
          {!shown.length && <p className="assistant-empty" role="status">{t.noMatches}</p>}
        </div>
      </nav>
      <form className="assistant-profile-form" onSubmit={event => {
        event.preventDefault();
        if (draft && canSave) void submit({ type: 'assistant', action: 'save', id, target: draft.id,
          name: draft.name, instructions: draft.instructions });
      }}>
        <section className="assistant-profile-card" aria-labelledby="assistant-profile-name">
          <header className="assistant-profile-header">
            <Avatar name={displayName} />
            <div className="assistant-profile-title">
              <h3 id="assistant-profile-name">{displayName}</h3>
              <p>{isDefault ? t.mainLabel : isNew ? t.newProfile : archived ? t.archived : t.profile}</p>
            </div>
            <div className="assistant-profile-actions">
              {inUse && <span className="assistant-active-label">{t.active}</span>}
              {!inUse && !isNew && !archived && <button id="use-assistant" type="button" disabled={locked || !!draft}
                onClick={() => void submit({ type: 'assistant', action: 'select', id, target: selected?.id ?? '' })}>{t.select}</button>}
              {selected && !isNew && (archived ? <button type="button" data-restore disabled={locked}
                onClick={() => void submit({ type: 'assistant', action: 'restore', id, target: selected.id })}>{t.restore}</button> : <>
                <button className="assistant-icon-button" type="button" data-duplicate disabled={locked}
                  aria-label={t.duplicate} title={t.duplicate} onClick={() => navigate(() =>
                    begin({ name: selected.name.slice(0, 44) + t.suffix, instructions: selected.instructions }))}>
                  <DocumentDuplicateIcon aria-hidden="true" />
                </button>
                <button className="assistant-icon-button" type="button" data-archive disabled={locked}
                  aria-label={t.archive} title={t.archive}
                  onClick={() => confirm({ kind: 'archive', target: selected.id, name: selected.name })}>
                  <ArchiveBoxIcon aria-hidden="true" />
                </button>
              </>)}
            </div>
          </header>
          <div className="assistant-profile-fields">
            <label className="assistant-name-field" htmlFor="assistant-name">{t.name}
              <input id="assistant-name" ref={nameInput} type="text" maxLength={50} placeholder={t.namePlaceholder}
                readOnly={isDefault || archived} disabled={locked} value={profile?.name ?? t.default}
                onChange={event => update('name', event.target.value)} />
            </label>
          </div>
        </section>
        <section className="assistant-role-card" aria-labelledby="assistant-role-title">
          <header className="assistant-role-heading"><h3 id="assistant-role-title">{t.instructions}</h3>
            {isDefault && <p>{t.builtIn}</p>}
          </header>
          <textarea id="assistant-role" aria-labelledby="assistant-role-title" rows={10} maxLength={4000}
            readOnly={isDefault || archived} disabled={locked}
            value={isDefault ? model.execution?.instructions ?? '' : profile?.instructions ?? ''}
            onChange={event => update('instructions', event.target.value)} />
        </section>
        {failed && <p className="assistant-error" role="alert">{t.failed}</p>}
        {!isDefault && !archived && <footer className="assistant-profile-footer">
          {draft && <p role="status">{t.unsaved}</p>}
          <div className="assistant-footer-actions">
            {draft && <button type="button" id="cancel-assistant" disabled={locked} onClick={() => {
              edit();
              requestAnimationFrame(() => {
                if (isNew) document.getElementById('new-assistant')?.focus({ preventScroll: true });
                else nameInput.current?.focus({ preventScroll: true });
              });
            }}>{t.cancel}</button>}
            <button type="submit" id="save-assistant" className="primary-action" disabled={locked || !canSave}>{t.save}</button>
          </div>
        </footer>}
      </form>
    </div>
    {confirmation && <AssistantConfirmation kind={confirmation.kind} locked={locked} unsaved={!!draft}
      name={confirmation.kind === 'archive' ? confirmation.name : undefined}
      dismiss={() => confirm(undefined)} accept={() => {
        confirm(undefined);
        if (confirmation.kind === 'archive') void submit({ type: 'assistant', action: 'archive', id, target: confirmation.target });
        else confirmation.accept();
      }} />}
  </section>;
}
