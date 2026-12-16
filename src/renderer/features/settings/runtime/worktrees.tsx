import { useEffect, useState } from 'react';
import { ArrowPathIcon, FolderIcon } from '@heroicons/react/24/outline';

import type { WorktreeState } from '@shared/cowork/worktrees.js';
import { GitBranchIcon } from '@/shared/components/icons/git-branch-icon';
import { worktreeMessages } from '@/features/cowork/worktree-messages';
import { useLanguage } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import './worktrees.css';

const labels = {
  zh: {
    showCheckbox: '在新对话中显示「Worktree」选项', checkboxHint: '在输入框上方右侧显示复选框。',
    folder: '当前工作目录', refresh: '刷新', loading: '正在读取本地仓库…',
    location: '存储目录', select: '选择目录', reset: '使用默认目录',
    hint: '新建工作树存放在这里。请选择仓库外的目录。',
    title: '本地工作树', current: '使用中', detached: '分离的 HEAD', missing: '不可用',
    usage: '从新对话的工作目录菜单选择已有工作树。',
    checkout: '检出目录', commit: '当前提交',
    failed: '无法更新工作树设置。请检查目录及权限后重试。',
    locked: '请先结束当前任务或完成其他设置的编辑。',
  },
  en: {
    showCheckbox: 'Show the Worktree option in new chats', checkboxHint: 'Show a checkbox on the right above the composer.',
    folder: 'Working folder', refresh: 'Refresh', loading: 'Reading local repository…',
    location: 'Storage directory', select: 'Choose folder', reset: 'Use default folder',
    hint: 'New worktrees are stored here. Choose a folder outside the repository.',
    title: 'Local worktrees', current: 'In use', detached: 'Detached HEAD', missing: 'Unavailable',
    usage: 'Choose an existing worktree from the working directory menu in a new chat.',
    checkout: 'Checkout folder', commit: 'Current commit',
    failed: 'Could not update worktree settings. Check the folder and permissions and try again.',
    locked: 'Finish the current task or resolve unsaved settings first.',
  },
};

export function WorktreeSettings({ busy, lock }: {
  busy: boolean; lock(value: boolean): void;
}) {
  const api = window.harness.worktrees;
  const language = useLanguage();
  const t = labels[language];
  const { showWorktreeCheckbox } = usePreferences();
  const [state, setState] = useState<WorktreeState>();
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void api.inspect().then(data => { if (active) setState(data); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, revision]);

  function rescan() {
    setLoading(true);
    refresh(n => n + 1);
  }

  async function choose(custom: boolean) {
    if (busy || working || loading) return;
    setWorking(true);
    lock(true);
    setFailed(false);
    try { setState(await api.root(custom)); }
    catch {
      setFailed(true);
      rescan();
    } finally {
      setWorking(false);
      lock(false);
    }
  }

  async function changeVisibility(checked: boolean) {
    setWorking(true);
    lock(true);
    setFailed(false);
    try { await savePreferences({ showWorktreeCheckbox: checked }); }
    catch { setFailed(true); }
    finally {
      setWorking(false);
      lock(false);
    }
  }

  const workspace = state?.workspace;
  const disabled = busy || working || loading;
  return <section className="worktree-settings">
    <label className="worktree-panel worktree-visibility" htmlFor="show-worktree-checkbox">
      <span className="worktree-visibility-copy">
        <strong id="worktree-visibility-title">{t.showCheckbox}</strong>
        <small id="worktree-visibility-description">{t.checkboxHint}</small>
      </span>
      <input id="show-worktree-checkbox" type="checkbox" checked={showWorktreeCheckbox} disabled={busy || working}
        aria-labelledby="worktree-visibility-title" aria-describedby="worktree-visibility-description"
        onChange={event => void changeVisibility(event.currentTarget.checked)} />
    </label>
    <section className="worktree-panel worktree-policy" aria-labelledby="worktree-policy-title">
      <header className="worktree-heading">
        <span className="worktree-heading-icon"><FolderIcon aria-hidden="true" /></span>
        <div><h2 id="worktree-policy-title">{t.location}</h2><p>{t.hint}</p></div>
      </header>
      {state && <div className="worktree-controls">
        <code id="worktree-root" className="worktree-root-value" dir="ltr">{state.root}</code>
        <div className="tree-actions">
          <button type="button" id="choose-worktree-root" disabled={disabled} onClick={() => void choose(true)}>{t.select}</button>
          <button type="button" id="reset-worktree-root" disabled={disabled || !state.custom} onClick={() => void choose(false)}>{t.reset}</button>
        </div>
      </div>}
    </section>
    <section className="worktree-panel worktree-inventory" aria-labelledby="worktree-inventory-title">
      <header className="worktree-heading">
        <span className="worktree-heading-icon"><GitBranchIcon /></span>
        <div><h2 id="worktree-inventory-title">{t.title}</h2><p>{t.usage}</p></div>
        <button type="button" id="refresh-worktrees" disabled={loading || working} aria-busy={loading} onClick={() => {
          setFailed(false);
          rescan();
        }}><ArrowPathIcon aria-hidden="true" />{t.refresh}</button>
      </header>
      <div className="worktree-inventory-body">
        {failed && <p className="worktree-message" data-tone="danger" id="worktree-failed" role="alert">{t.failed}</p>}
        {busy && !working && <p className="worktree-message" role="status">{t.locked}</p>}
        {loading && <p className="worktree-message" role="status">{t.loading}</p>}
        {!loading && state?.problem && <div className="worktree-empty">
          <span className="worktree-empty-icon"><GitBranchIcon /></span>
          <p className="worktree-empty-title">{worktreeMessages[language][state.problem]}</p>
          {workspace && <p className="worktree-current"><span>{t.folder}</span> <code id="worktree-current" dir="ltr">{workspace}</code></p>}
        </div>}
        {!loading && !!state?.rows.length && <ul className="worktree-records">
            {state.rows.map(row => {
              const active = row.path === workspace;
              const unavailable = row.unavailable || !row.commit;
              const title = row.path.split(/[\\/]/).filter(Boolean).at(-1) || row.path;
              return <li className="worktree-record" key={row.path} data-worktree={row.path}>
                <div className="worktree-record-info">
                  <span className="worktree-record-icon"><GitBranchIcon /></span>
                  <div className="worktree-record-summary">
                    <div className="worktree-record-title">
                      <h3><bdi>{title}</bdi></h3>
                      {(active || unavailable) && <span className="worktree-status" data-tone={active ? 'current' : 'unavailable'}>
                        {active ? t.current : t.missing}
                      </span>}
                    </div>
                    <code className="worktree-branch" dir="auto">{row.branch || t.detached}</code>
                  </div>
                </div>
                <dl className="worktree-record-details">
                  <div><dt>{t.checkout}</dt><dd dir="ltr">{row.path}</dd></div>
                  {row.commit && <div><dt>{t.commit}</dt><dd dir="ltr">{row.commit}</dd></div>}
                </dl>
              </li>;
            })}
          </ul>}
      </div>
    </section>
  </section>;
}
