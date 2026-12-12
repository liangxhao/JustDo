import { ArrowPathIcon, BookmarkIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import { browserTabLimit, type BrowserVisit, type HistoryAction } from '../browser.js';
import {
  defaultShortcuts, keyBinding, sendShortcuts, shortcutActions, type ShortcutAction, type Shortcuts, validShortcuts,
} from '../shortcuts.js';
import { ExtensionManager } from './extensions';
import { i18nService } from './i18n';
import { savePreferences, usePreferences } from './preferences-store';
import './tool-settings.css';

const labels = {
  zh: {
    newChat: '新对话', search: '搜索对话', settings: '打开设置', home: '浏览器新标签页',
    review: '审阅', terminal: '终端', files: '文件', chat: '侧边聊天',
    send: '发送消息', wrap: (key: string) => '主对话中使用 ' + key + ' 换行。',
    keys: '应用内快捷键', tips: '点击快捷键后按下新组合，按 Esc 取消录入。更改自动保存。',
    reset: '恢复默认', resetAll: '全部恢复默认', none: '未设置', clear: '清除', record: '请按快捷键',
    invalid: '请选择可用组合。按住 Ctrl，可搭配 Alt 或 Shift，再按字母、数字、逗号或反引号。保留系统编辑键。',
    conflict: (name: string) => '此快捷键已用于“' + name + '”。请先清除该绑定，或使用其他组合。',
    saveFailed: '保存失败，原设置未更改。请重试。',
    history: '最近访问', stored: '最近的 8 个网址保存在本机，所有会话共享。固定的网页优先保留。',
    limit: '浏览器标签页上限', limitNote: '仅限制新开的网页。调低上限时保留已有页面，其他工具不占名额。',
    filter: '搜索标题或网址', empty: '暂无访问记录', noMatches: '没有匹配的访问记录', loading: '正在加载…',
    pin: '固定', unpin: '取消固定', remove: '移除', failed: '无法读取或更新访问记录。请重试。',
    builtins: '内置工具', manage: '管理插件', tools: '查看和调整浏览器操作、交互问答及绘图工具。',
    external: '外部扩展', trust: '仅安装可信来源的插件。插件代码有本机访问权限。MCP 工具每次调用均需确认。',
  },
  en: {
    newChat: 'New chat', search: 'Search chats', settings: 'Open settings', home: 'New browser tab',
    review: 'Review', terminal: 'Terminal', files: 'Files', chat: 'Side chat',
    send: 'Send message', wrap: (key: string) => 'Use ' + key + ' for a new line in the main chat.',
    keys: 'In-app shortcuts', tips: 'Click a shortcut and press a new combination. Esc cancels. Changes save automatically.',
    reset: 'Restore default', resetAll: 'Restore all defaults', none: 'Not set', clear: 'Clear', record: 'Press keys',
    invalid: 'Hold Ctrl, optionally with Alt or Shift, and press a letter, digit, comma or backtick. Standard editing keys are reserved.',
    conflict: (name: string) => 'Already used for “' + name + '”. Clear that shortcut or choose another combination.',
    saveFailed: 'Could not save your changes. Try again.',
    history: 'Recently visited', stored: 'The last 8 sites are saved on this device and shared across chats. Pinned sites take priority.',
    limit: 'Browser tab limit', limitNote: 'Lowering the limit keeps open pages. Other tools do not count toward this limit.',
    filter: 'Search titles or URLs', empty: 'No recent visits', noMatches: 'No matching visits', loading: 'Loading…',
    pin: 'Pin', unpin: 'Unpin', remove: 'Remove', failed: 'Could not read or update browser history. Try again.',
    builtins: 'Built-in tools', manage: 'Manage plugins', tools: 'Manage browser actions, interactive questions and diagram tools.',
    external: 'External extensions', trust: 'Only install trusted plugins. Their code can access your device. Every MCP tool call needs approval.',
  },
};

export function ShortcutSettings() {
  const t = labels[i18nService.getLanguage()];
  const { shortcuts } = usePreferences();
  const [recording, record] = useState<ShortcutAction>();
  const [error, setError] = useState<{ action?: ShortcutAction; message: string }>();
  const [saving, setSaving] = useState(false);
  const resolved = { ...defaultShortcuts, ...shortcuts };
  async function save(next: Shortcuts, action?: ShortcutAction) {
    if (saving) return;
    if (!validShortcuts(next)) {
      const value = action && (next[action] ?? defaultShortcuts[action]);
      const conflict = shortcutActions.find(key => key !== action && value && resolved[key] === value);
      setError({ action, message: conflict ? t.conflict(t[conflict]) : t.invalid });
      return;
    }
    record(undefined);
    setError(undefined);
    setSaving(true);
    try {
      await savePreferences({ shortcuts: next });
    } catch {
      setError({ action, message: t.saveFailed });
    } finally {
      setSaving(false);
    }
  }
  function bind(action: ShortcutAction, key: string) {
    const next = { ...shortcuts };
    if (key === defaultShortcuts[action]) delete next[action];
    else next[action] = key;
    void save(next, action);
  }
  const send = shortcuts.send ?? 'Enter';
  return <section className="settings-card tool-settings" id="shortcut-settings">
    <div className="settings-row">
      <div><strong>{t.keys}</strong><p>{t.tips}</p>
        {error && !error.action && <p role="alert">{error.message}</p>}</div>
      <button type="button" id="shortcuts-reset" disabled={saving || !Object.keys(shortcuts).length}
        onClick={() => void save({})}>{t.resetAll}</button>
    </div>
    <div className="settings-row">
      <div><strong>{t.send}</strong><p>{t.wrap(send === 'Enter' ? 'Shift+Enter' : 'Enter')}</p></div>
      <select id="send-shortcut" aria-label={t.send} value={send} disabled={saving}
        onChange={event => {
          const value = sendShortcuts.find(key => key === event.target.value);
          const next = { ...shortcuts };
          if (value === 'Enter') delete next.send;
          else if (value) next.send = value;
          void save(next);
        }}>
        {sendShortcuts.map(key => <option key={key}>{key}</option>)}
      </select>
    </div>
    {shortcutActions.map(action => {
      const active = recording === action;
      const binding = resolved[action];
      return <div className="settings-row" key={action}>
        <div><strong>{t[action]}</strong>
          {error?.action === action && <p role="alert">{error.message}</p>}</div>
        <div className="tool-settings-buttons">
          <button type="button" id={'shortcut-' + action} aria-pressed={active} disabled={saving}
            onBlur={() => record(undefined)}
            onClick={event => {
              event.currentTarget.focus();
              record(active ? undefined : action);
              setError(undefined);
            }} onKeyDown={event => {
              if (!active || event.key === 'Tab') return;
              const binding = keyBinding(event);
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') {
                record(undefined);
                setError(undefined);
              } else if (!event.repeat && !event.nativeEvent.isComposing &&
                !['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) {
                if (binding) bind(action, binding);
                else setError({ action, message: t.invalid });
              }
            }}><kbd>{active ? t.record : binding || t.none}</kbd></button>
          <button type="button" title={t.clear} aria-label={t.clear + ' · ' + t[action]} disabled={!binding || saving}
            onClick={() => bind(action, '')}><XMarkIcon /></button>
          <button type="button" title={t.reset} aria-label={t.reset + ' · ' + t[action]}
            disabled={binding === defaultShortcuts[action] || saving}
            onClick={() => bind(action, defaultShortcuts[action])}><ArrowPathIcon /></button>
        </div>
      </div>;
    })}
  </section>;
}

export function BrowserSettings() {
  const t = labels[i18nService.getLanguage()];
  const { browserTabLimit: limit } = usePreferences();
  const [recent, setRecent] = useState<BrowserVisit[]>();
  const [query, search] = useState('');
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const api = window.harness.browser;
    const unsubscribe = api.subscribe(state => setRecent(state.recent));
    void api.state().then(state => setRecent(current => current ?? state.recent), () => setFailed(true));
    return unsubscribe;
  }, []);
  async function change(url: string, action: HistoryAction) {
    setSaving(true);
    setFailed(false);
    try {
      await window.harness.browser.history(url, action);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  const needle = query.trim().toLowerCase();
  const list = recent?.filter(item => (item.title + ' ' + item.url).toLowerCase().includes(needle));
  return <section id="history-settings" className="settings-card tool-settings">
    <div className="settings-row">
      <div><strong>{t.limit}</strong><p>{t.limitNote}</p></div>
      <select id="browser-tab-limit" aria-label={t.limit} value={limit} disabled={saving}
        onChange={event => {
          setSaving(true);
          setFailed(false);
          void savePreferences({ browserTabLimit: Number(event.target.value) })
            .catch(() => setFailed(true)).finally(() => setSaving(false));
        }}>
        {Array.from({ length: browserTabLimit.max - browserTabLimit.min + 1 }, (_, i) =>
          <option key={i}>{i + browserTabLimit.min}</option>)}
      </select>
    </div>
    <div className="settings-row">
      <div><strong>{t.history}</strong><p>{t.stored}</p></div>
      <input id="history-search" aria-label={t.filter} placeholder={t.filter} type="search" value={query}
        onChange={event => search(event.target.value)} />
    </div>
    {failed && <div className="settings-row" role="alert">{t.failed}</div>}
    {!list?.length && !failed && <div className="settings-row" role="status">
      {!recent ? t.loading : recent.length ? t.noMatches : t.empty}
    </div>}
    {list?.map(item => {
      const pin = item.pinned ? t.unpin : t.pin;
      return <div className="settings-row" key={item.url} data-history-url={item.url}>
        <div><strong><bdi>{item.title}</bdi></strong><p dir="ltr">{item.url}</p></div>
        <div className="tool-settings-buttons">
          <button type="button" className="history-pin" aria-label={pin + ' · ' + item.title} title={pin}
            aria-pressed={item.pinned} disabled={saving} onClick={() => void change(item.url, item.pinned ? 'unpin' : 'pin')}>
            <BookmarkIcon />
          </button>
          <button type="button" className="history-remove" aria-label={t.remove + ' · ' + item.title} title={t.remove}
            disabled={saving} onClick={() => void change(item.url, 'delete')}><TrashIcon /></button>
        </div>
      </div>;
    })}
  </section>;
}

export function IntegrationSettings({ state, busy, onPlugins }: { state: Snapshot; busy: boolean; onPlugins(): void }) {
  const t = labels[i18nService.getLanguage()];
  return <>
    <section className="settings-card tool-settings">
      <div className="settings-row">
        <div><strong>{t.builtins}</strong><p>{t.tools}</p></div>
        <button type="button" id="settings-open-plugins" onClick={onPlugins}>{t.manage}</button>
      </div>
    </section>
    <section className="settings-card tool-settings">
      <div className="settings-row"><div><strong>{t.external}</strong><p>{t.trust}</p></div></div>
      <ExtensionManager state={state} locked={busy || !!state.runId} />
    </section>
  </>;
}
