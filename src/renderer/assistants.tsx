import { useState } from 'react';
import type { Assistant, AssistantChange } from '../assistants.js';
import type { ModelInfo } from '../protocol.js';
import { i18nService } from './i18n';

const copy = {
  zh: {
    title: '助手', default: '默认助手', select: '使用', active: '使用中', create: '新建助手', edit: '编辑', duplicate: '复制',
    name: '助手名称', instructions: '角色指令', save: '保存助手', cancel: '取消', archive: '归档', restore: '恢复',
    archived: '已归档', note: '助手档案保存在本机，角色指令会发送给选用它的模型。切换助手会打开独立会话列表，工作目录保持不变。',
    unavailable: '保存一份本机模型配置后即可管理助手。', failed: '操作失败，请检查名称是否重复，或稍后再试。',
    confirm: '归档后，使用此助手的模型会切回默认助手。恢复并重新选择后可查看原对话。继续归档？',
    builtIn: '使用模型设置中的自定义指令，不附加角色指令。', dirty: '请先保存当前配置，再管理助手。', suffix: ' 副本',
  },
  en: {
    title: 'Assistant', default: 'Default assistant', select: 'Use', active: 'In use', create: 'New assistant', edit: 'Edit', duplicate: 'Duplicate',
    name: 'Assistant name', instructions: 'Role instructions', save: 'Save assistant', cancel: 'Cancel', archive: 'Archive', restore: 'Restore',
    archived: 'Archived', note: 'Profiles are saved locally. Role instructions go to the selected model. Each assistant has a separate chat list in the same workspace.',
    unavailable: 'Save a local model configuration to manage assistants.', failed: 'Could not apply changes. Check the name for duplicates or try again.',
    confirm: 'Archive this assistant? Models using it will switch to the default. Restore and select it again to see its conversations.',
    builtIn: 'Use the model’s custom instructions without an additional role.', dirty: 'Save your model changes before managing assistants.', suffix: ' copy',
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

export function AssistantSettings({ model, locked, dirty, editing, lock, apply }: {
  model: ModelInfo; locked: boolean; dirty: boolean; editing(value: boolean): void;
  lock(value: boolean): void; apply(input: AssistantChange): Promise<void>;
}) {
  const t = copy[i18nService.getLanguage()];
  const [draft, setDraft] = useState<Partial<Assistant>>();
  const [failed, fail] = useState(false);
  const id = model.activeId;
  if (!id || !model.model) return <p>{t.unavailable}</p>;
  if (dirty) return <p>{t.dirty}</p>;
  const edit = (row?: Partial<Assistant>) => { setDraft(row); fail(false); editing(!!row); };
  async function submit(change: AssistantChange) {
    if (locked) return;
    lock(true);
    fail(false);
    try { await apply(change); }
    catch { fail(true); }
    finally { lock(false); }
  }
  const select = (target: string) => target === (model.assistantId ?? '') ? <small>{t.active}</small> :
    <button onClick={() => void submit({ type: 'assistant', action: 'select', id: id!, target })}>{t.select}</button>;
  const archived = model.assistants.filter(row => row.archived);
  return <fieldset disabled={locked}>
    <p>{t.note}</p>
    {draft ? <form className="profile-form" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void submit({ type: 'assistant', action: 'save', id, target: draft.id,
        name: String(values.get('name')), instructions: String(values.get('instructions')) });
    }}>
      <fieldset className="settings-card">
        <label>{t.name}<input id="assistant-name" name="name" required maxLength={50} defaultValue={draft.name} /></label>
        <label>{t.instructions}<textarea id="assistant-role" name="instructions" required maxLength={4000}
          rows={8} defaultValue={draft.instructions} /></label>
        <footer><button type="button" onClick={() => edit()}>{t.cancel}</button>
          <button id="save-assistant" className="primary-action">{t.save}</button></footer>
      </fieldset>
    </form> : <>
      <section className="settings-card">
        <div className="settings-row"><div><strong>{t.default}</strong><p>{t.builtIn}</p></div>{select('')}</div>
        {model.assistants.filter(row => !row.archived).map(row =>
          <div className="settings-row" key={row.id} data-assistant={row.id}>
            <div><strong>{row.name}</strong><p>{row.instructions.slice(0, 90)}</p></div>
            <div className="assistant-actions">{select(row.id)}
              <button onClick={() => edit(row)}>{t.edit}</button>
              <button onClick={() => edit({ name: row.name.slice(0, 44) + t.suffix, instructions: row.instructions })}>{t.duplicate}</button>
              <button data-archive onClick={() => {
                if (window.confirm(t.confirm)) void submit({ type: 'assistant', action: 'archive', id, target: row.id });
              }}>{t.archive}</button>
            </div>
          </div>)}
      </section>
      <button id="new-assistant" className="primary-action" onClick={() => edit({})}>{t.create}</button>
      {!!archived.length && <section className="settings-card"><h3>{t.archived}</h3>
        {archived.map(row => <div className="settings-row" key={row.id}><strong>{row.name}</strong>
          <button data-restore onClick={() => void submit({ type: 'assistant', action: 'restore', id, target: row.id })}>{t.restore}</button>
        </div>)}
      </section>}
    </>}
    {failed && <p role="alert">{t.failed}</p>}
  </fieldset>;
}
