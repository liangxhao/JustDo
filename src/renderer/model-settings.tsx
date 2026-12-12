import { useRef, useState } from 'react';

import type { ProbeResult } from '../model-probe.js';
import type { ModelChange, ModelInfo } from '../protocol.js';
import { i18nService } from './i18n';

const labels = {
  zh: {
    list: '获取模型列表', test: '测试连接', testing: '正在连接…', ok: '已收到模型流式回复', found: '已获取模型，点击模型名称选择',
    invalid: '请检查地址、密钥和模型名称。', network: '连接失败或超时，请检查服务地址和网络。', auth: '鉴权失败，请检查密钥。',
    unsupported: '服务未返回兼容的结果。请核对接口和模型，模型名称也可手动填写。', limit: '服务请求受限，请稍后再试。',
    probe: '测试会发送一条“Reply OK.”请求，可能产生用量，不写入会话。', show: '显示输入', hide: '隐藏输入',
    ask: '允许助手通过交互问答请求补充信息', current: '正在编辑', setup: '请先配置模型', edit: '编辑模型',
    context: '上下文窗口（Token）', automatic: '使用服务适配器默认值', timeout: '请求超时（秒）',
    instructions: '自定义指令', instructionsNote: '应用于此模型的新请求，随模型配置保存在本机。请勿填写密钥等敏感信息。',
    access: '工作目录工具', read: '仅查看与搜索', files: '允许审批文件修改', command: '允许审批文件修改和命令执行',
    accessNote: '选择目录后，内置工具可以读取文件。写入与命令始终逐次审批。此限制不作用于手动终端或独立插件。',
    discard: '放弃当前未保存的配置更改？', reset: '恢复运行默认值',
    api: '服务地址', model: '模型名称', key: 'API 密钥', optional: '本机服务可留空',
    hint: '使用兼容 OpenAI Chat Completions 的服务，地址包含版本路径，例如 /v1。',
    save: '保存并连接', saved: '已加密保存，留空保持不变', environment: '当前使用启动环境指定的模型。',
    failed: '无法保存，请检查地址、模型名称和密钥。', draw: '启用 Draw.io 离线绘图',
    browser: '允许助手请求操作可见网页，每次都需确认',
    busy: '回复结束后才能更改连接。', clear: '清除已保存的密钥',
    note: '更换模型、地址或密钥后，将切换到对应的独立会话列表。',
    profiles: '本机配置', add: '新增配置', active: '当前', activate: '切换到此配置', remove: '删除配置',
    removeHint: '删除配置和保存的密钥？已有对话仍保留在本机。', fallback: '删除后将切换至',
    confirm: '确认删除', back: '取消', vision: '发送图片需要模型服务支持图片输入。',
    unavailable: '无法读取这份配置的密钥。请重新输入密钥，或切换到其他配置。',
  },
  en: {
    list: 'Fetch models', test: 'Test connection', testing: 'Connecting…', ok: 'Received a streamed model response',
    found: 'Models available in the model ID field', invalid: 'Check URL, key and model ID.', network: 'Network error or timeout. Check the endpoint.',
    auth: 'Authentication failed. Check the key.', unsupported: 'Incompatible result. Check the endpoint and model. You can also type a model ID.',
    limit: 'Request limited. Try later.', probe: 'Testing sends “Reply OK.” and may incur usage. It is not added to your chat.',
    show: 'Show input', hide: 'Hide input', ask: 'Allow the assistant to ask interactive questions',
    current: 'Editing', setup: 'Set up a model first', edit: 'Edit model',
    context: 'Context window (tokens)', automatic: 'Adapter default', timeout: 'Request timeout (seconds)',
    instructions: 'Custom instructions', instructionsNote: 'Applied to new requests and saved locally with the profile. Do not include secrets.',
    access: 'Workspace tools', read: 'Read and search only', files: 'Allow reviewed file edits', command: 'Allow reviewed edits and commands',
    accessNote: 'Built-in tools can read the selected directory. Edits and commands always require approval. This does not restrict your terminal or independent plugins.',
    discard: 'Discard unsaved configuration changes?', reset: 'Restore runtime defaults',
    api: 'Base URL', model: 'Model ID', key: 'API key', optional: 'Optional on loopback',
    hint: 'Enter an OpenAI Chat Completions compatible base URL, including the version path such as /v1.',
    save: 'Save and connect', saved: 'Encrypted on this device. Leave blank to keep.', environment: 'Model configured by launch environment.',
    failed: 'Cannot save. Check the URL, model ID and credentials.', draw: 'Enable Draw.io offline diagrams',
    browser: 'Allow requests to control the visible page with approval for each action',
    busy: 'Wait for the current reply before changing the connection.', clear: 'Remove saved key',
    note: 'Each model, URL and credential combination has a separate chat list.',
    profiles: 'Saved on this device', add: 'New configuration', active: 'Current', activate: 'Switch to this model',
    remove: 'Delete', removeHint: 'Delete this configuration and saved key? Existing chats will remain on this device.',
    fallback: 'Deleting switches to', confirm: 'Delete configuration', back: 'Cancel', vision: 'Images require a model that supports image input.',
    unavailable: 'The saved key is unavailable. Enter it again or switch to another configuration.',
  },
};

export function ModelSettings({ page, model, onSave, onSaving, busy, dirty, edit, onModel }: {
  page: string; model: ModelInfo; onSave(value: ModelChange): Promise<void>; onSaving(value: boolean): void;
  busy: boolean; dirty: boolean; edit(value: boolean): void; onModel(page: 'model' | 'runtime'): void;
}) {
  const t = labels[i18nService.getLanguage()];
  const form = useRef<HTMLFormElement>(null);
  const [testing, setTesting] = useState(false);
  const [probe, result] = useState<ProbeResult>();
  const [models, setModels] = useState<string[]>([]);
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(model.activeId);
  const [removing, setRemoving] = useState(false);
  const profile = model.profiles.find(item => item.id === selected);
  const fallback = selected === model.activeId ? model.profiles.find(item => item.id !== selected) : undefined;
  const repair = !model.model && !!profile && profile.id === model.activeId;
  const [baseURL, setURL] = useState(profile?.baseURL ?? model.baseURL);
  const [clear, setClear] = useState(false);
  const keep = profile?.hasKey && profile.baseURL === baseURL.trim();
  function select(id?: string) {
    if (dirty && !window.confirm(t.discard)) return;
    edit(false);
    setReveal(false);
    setModels([]);
    result(undefined);
    setSelected(id);
    setURL(model.profiles.find(item => item.id === id)?.baseURL ?? '');
    setClear(false);
    setFailed(false);
    setRemoving(false);
  }
  async function apply(change: ModelChange) {
    if (saving || busy || model.fromEnv) return;
    setSaving(true);
    onSaving(true);
    setFailed(false);
    try {
      await onSave(change);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
      onSaving(false);
    }
  }
  const locked = model.fromEnv || saving || testing || busy || removing;
  const options = profile?.execution;
  function connection(data: FormData) {
    return { id: profile?.id, baseURL: baseURL.trim(), model: String(data.get('model') ?? '').trim(),
      apiKey: String(data.get('key') ?? '').trim() || (keep && !clear ? undefined : '') };
  }
  async function inspect(action: 'list' | 'test') {
    if (locked || !form.current) return;
    const input = connection(new FormData(form.current));
    result(undefined);
    setTesting(true);
    try {
      const response = await window.harness.modelProbe({ ...input, action });
      if (action === 'list') setModels('models' in response ? response.models : []);
      result(response);
    } catch {
      result({ error: 'network' });
    } finally {
      setTesting(false);
    }
  }
  return <form ref={form} className="profile-form" hidden={!['model', 'runtime', 'security'].includes(page)}
    onChange={event => {
      if ((event.target as HTMLElement).id === 'model-profiles') return;
      edit(true);
      result(undefined);
      if ((event.target as HTMLElement).id !== 'model-name') setModels([]);
    }} noValidate onSubmit={event => {
      event.preventDefault();
      if (locked) return;
      const data = new FormData(event.currentTarget);
      if (!event.currentTarget.checkValidity()) {
        const invalid = event.currentTarget.querySelector<HTMLInputElement>(':invalid:not(fieldset)');
        onModel(invalid?.closest('[data-page=model]') ? 'model' : 'runtime');
        requestAnimationFrame(() => invalid?.reportValidity());
        return;
      }
      void apply({ ...connection(data), askEnabled: data.has('ask'), drawEnabled: data.has('draw'),
        browserEnabled: data.has('browser'), execution: {
          contextWindow: Number(data.get('context') || 0) || undefined,
          timeoutSeconds: Number(data.get('timeout') || 0) || undefined,
          instructions: String(data.get('instructions') ?? ''),
          workspaceAccess: data.has('access') ? data.get('access') as 'read' | 'edit' | 'command' : undefined,
        } });
    }}>
    <div hidden={page !== 'model'} data-page="model">
      <p className="settings-subtitle">{model.fromEnv ? t.environment : t.hint}</p>
      <div className="settings-card">
      {model.profiles.length > 0 && <fieldset className="model-profiles" disabled={saving || busy || testing}>
        <label htmlFor="model-profiles">{t.profiles}</label>
        <select id="model-profiles" value={selected ?? ''} onChange={e => select(e.target.value || undefined)}>
          {model.profiles.map((item, index) => <option key={item.id} value={item.id}>
            {index + 1}. {item.model} · {item.baseURL}{item.id === model.activeId && ' (' + t.active + ')'}
          </option>)}
          {!selected && <option value="">{t.add}</option>}
        </select>
        {removing && selected ? <>
          <p>{t.removeHint} {fallback && t.fallback + ' ' + fallback.model + ' · ' + fallback.baseURL}</p>
          <div className="setting-row">
            <button type="button" onClick={() => setRemoving(false)}>{t.back}</button>
            <button type="button" id="confirm-remove-model" onClick={() => void apply({ type: 'remove', id: selected })}>{t.confirm}</button>
          </div>
        </> : <div className="setting-row">
          <button type="button" id="new-model" disabled={!selected} onClick={() => select()}>{t.add}</button>
          {selected && selected !== model.activeId &&
            <button type="button" id="activate-model" disabled={dirty} className="primary-action"
              onClick={() => void apply({ type: 'activate', id: selected })}>{t.activate}</button>}
          {selected && <button type="button" id="remove-model" onClick={() => setRemoving(true)}>{t.remove}</button>}
        </div>}
      </fieldset>}
      <fieldset key={selected ?? ''} disabled={locked}>
        <label>{t.api}<input id="model-url" type="url" autoComplete="off" required value={baseURL}
          onChange={event => { setURL(event.target.value); setClear(false); setReveal(false); }} /></label>
        <label>{t.model}<input id="model-name" list="available-models" name="model" autoComplete="off" required
          defaultValue={model.fromEnv ? model.model : profile?.model ?? ''} /></label>
        <label>{t.key}<input id="model-key" key={baseURL.trim()} type={reveal ? 'text' : 'password'} autoComplete="new-password" name="key"
          disabled={!!keep && clear} required={repair && keep && !clear}
          placeholder={keep && !repair ? t.saved : t.optional} /></label>
        {repair && <p role="alert">{t.unavailable}</p>}
        {keep && <label className="setting-row"><input type="checkbox" checked={clear}
          onChange={e => setClear(e.target.checked)} />{t.clear}</label>}
        <datalist id="available-models">{models.map(name => <option key={name} value={name} />)}</datalist>
        <div className="setting-row">
          <button type="button" onClick={() => setReveal(!reveal)}>{reveal ? t.hide : t.show}</button>
          <button type="button" id="fetch-models" onClick={() => void inspect('list')}>{t.list}</button>
          <button type="button" id="test-model" onClick={() => void inspect('test')}>{t.test}</button>
        </div>
        {testing && <p role="status">{t.testing}</p>}
        {probe && ('error' in probe ? <p role="alert">{t[probe.error]}</p> :
          <p role="status" id="probe-result">{probe.models.length ? t.found + ' · ' + probe.models.length : t.ok}</p>)}
        {!model.fromEnv && <p>{t.probe}</p>}
      </fieldset>
      </div>
      <p>{t.note} {t.vision}</p>
    </div>
    {page !== 'model' && <div className="settings-row editing-profile">
      <strong>{baseURL ? t.current + ' · ' + (profile?.model ?? (model.fromEnv ? model.model : t.add)) : t.setup}</strong>
      <button type="button" onClick={() => onModel('model')}>{t.edit}</button>
    </div>}
    <fieldset className="settings-card" key={'runtime-' + selected} hidden={page !== 'runtime'} disabled={locked}>
      <label>{t.context}<input id="context-window" type="number" name="context" min="1024" max="10000000"
        defaultValue={options?.contextWindow} placeholder={t.automatic} /></label>
      <label>{t.timeout}<input id="request-timeout" type="number" name="timeout" min="5" max="3600"
        defaultValue={options?.timeoutSeconds} placeholder={t.automatic} /></label>
      <label>{t.instructions}<textarea id="instructions" rows={5} name="instructions" maxLength={4000}
        defaultValue={options?.instructions} /></label>
      <p>{t.instructionsNote}</p>
      <button type="button" onClick={event => {
        for (const field of event.currentTarget.parentElement!.querySelectorAll('input,textarea')) {
          (field as HTMLInputElement).value = '';
        }
        edit(true);
      }}>{t.reset}</button>
    </fieldset>
    <fieldset className="settings-card" key={'security-' + selected} hidden={page !== 'security'} disabled={locked}>
      <label>{t.access}<select id="workspace-access" name="access" defaultValue={options?.workspaceAccess ?? 'command'}>
        <option value="read">{t.read}</option><option value="edit">{t.files}</option><option value="command">{t.command}</option>
      </select></label>
      <p>{t.accessNote}</p>
      <label className="setting-row"><input id="ask-enabled" name="ask" type="checkbox"
        defaultChecked={profile?.askEnabled ?? model.askEnabled} />{t.ask}</label>
        <label className="setting-row"><input id="draw-enabled" name="draw" type="checkbox"
          defaultChecked={profile?.drawEnabled ?? model.drawEnabled} />{t.draw}</label>
        <label className="setting-row"><input id="browser-enabled" name="browser" type="checkbox"
          defaultChecked={model.fromEnv ? model.browserEnabled : profile?.browserEnabled ?? true} />{t.browser}</label>
      </fieldset>

    {busy && <p>{t.busy}</p>}
    {failed && <p role="alert">{t.failed}</p>}
    {!model.fromEnv && !removing && <footer>
      <button id="save-model" type="submit" className="primary-action" disabled={locked}>{t.save}</button>
    </footer>}
  </form>;
}
