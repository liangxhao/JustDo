import { useEffect, useState } from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';

import { validTreeName, type WorktreeAction, type WorktreeState } from '@shared/cowork/worktrees.js';
import { GitBranchIcon } from '@/shared/components/icons/git-branch-icon';
import { useLanguage } from '@/services/i18n';
import './worktrees.css';

const labels = {
  zh: {
    folder: '当前工作目录', refresh: '刷新', loading: '正在读取本地仓库…',
    noFolder: '请先在右侧工作区选择 Git 仓库根目录。', noGit: '未找到 Git。请安装 Git 并在系统路径中启用后重启应用。',
    noRepository: '当前目录没有 Git 仓库。请在工作区选择包含 .git 的仓库根目录。',
    unavailable: '无法读取工作树。请确认 Git 可用，目录存在且可访问。',
    policy: '创建与存储', location: '存储目录', select: '选择目录', reset: '使用默认目录',
    hint: '请选择仓库外的目录，用于存放新建的工作树。',
    title: '本地工作树', current: '使用中', detached: '分离的 HEAD', missing: '不可用', open: '切换…',
    checkout: '检出目录', commit: '当前提交',
    name: '工作树名称', allow: '创建并切换…',
    intro: '以当前 HEAD 新建本地分支。未提交的更改保留在原目录。Git 可能执行仓库设置的过滤器，仅在可信项目中使用。',
    isolation: '切换工作树会关闭终端和侧聊。工作目录工具转到新目录，对话记录按目录隔离。',
    invalid: '请输入 1 至 48 个字母、汉字或数字，可在中间使用连字符和下划线。',
    unborn: '请先在本地仓库完成首次提交。', failed: '操作未完成。请刷新列表并核对目录、分支及权限。已创建的文件和分支会保留。',
    locked: '请先结束当前任务或完成其他设置的编辑。',
  },
  en: {
    folder: 'Working folder', refresh: 'Refresh', loading: 'Reading local repository…',
    noFolder: 'Select the root of a Git repository in the workspace first.', noGit: 'Install Git, add it to PATH and restart the app.',
    noRepository: 'Choose a repository root containing .git in the workspace.',
    unavailable: 'Could not read worktrees. Check Git and the folder permissions.',
    policy: 'Creation and storage', location: 'Storage directory', select: 'Choose folder', reset: 'Use default folder',
    hint: 'Choose a folder outside the repository for new worktrees.',
    title: 'Local worktrees', current: 'In use', detached: 'Detached HEAD', missing: 'Unavailable', open: 'Switch…',
    checkout: 'Checkout folder', commit: 'Current commit',
    name: 'Worktree name', allow: 'Create and switch…',
    intro: 'Create a local branch from HEAD. Uncommitted changes stay behind. Git may run configured filters. Use trusted projects only.',
    isolation: 'Switching closes the terminal and side chat. File tools will use the selected folder with its own chat history.',
    invalid: 'Use 1–48 letters or digits, with optional hyphens or underscores after the first character.',
    unborn: 'Create the first commit in the local repository first.',
    failed: 'The action did not complete. Refresh and check the folders, branches and permissions. Created files and branches are preserved.',
    locked: 'Finish the current task or resolve unsaved settings first.',
  },
};

export function WorktreeSettings({ busy, lock, apply }: {
  busy: boolean; lock(value: boolean): void; apply(request: WorktreeAction): Promise<void>;
}) {
  const api = window.harness.worktrees;
  const t = labels[useLanguage()];
  const [state, setState] = useState<WorktreeState>();
  const [name, setName] = useState('');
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

  async function change(operation: () => Promise<void>) {
    if (busy || working || loading) return;
    setWorking(true);
    lock(true);
    setFailed(false);
    try { await operation(); }
    catch {
      setFailed(true);
      rescan();
    } finally {
      setWorking(false);
      lock(false);
    }
  }

  const choose = (custom: boolean) => void change(async () => setState(await api.root(custom)));
  const workspace = state?.workspace;
  const current = state?.rows.find(row => row.path === workspace);
  const valid = validTreeName(name);
  const disabled = busy || working || loading;
  return <section className="worktree-settings">
    <section className="worktree-panel worktree-policy" aria-labelledby="worktree-policy-title">
      <header className="worktree-heading"><h2 id="worktree-policy-title">{t.policy}</h2></header>
      {state && <div className="worktree-policy-body">
        <div className="worktree-field">
          <strong>{t.location}</strong>
          <p>{t.hint}</p>
          <div className="worktree-controls">
            <code id="worktree-root" className="worktree-root-value" dir="ltr">{state.root}</code>
            <div className="tree-actions">
              <button type="button" id="choose-worktree-root" disabled={disabled} onClick={() => choose(true)}>{t.select}</button>
              <button type="button" id="reset-worktree-root" disabled={disabled || !state.custom} onClick={() => choose(false)}>{t.reset}</button>
            </div>
          </div>
        </div>
        {current && workspace && (current.commit ? <form className="worktree-create" onSubmit={event => {
          event.preventDefault();
          if (valid && !disabled) void change(() => apply({ type: 'create', workspace, commit: current.commit, root: state.root, name }));
        }}>
          <label htmlFor="worktree-name">{t.name}</label>
          <p>{t.intro}</p>
          <div className="worktree-controls">
            <input id="worktree-name" type="text" autoComplete="off" maxLength={48} disabled={disabled}
              aria-invalid={!!name && !valid} aria-describedby={name ? 'worktree-preview' : undefined}
              placeholder="feature-1" value={name} onChange={e => setName(e.target.value)} />
            <button type="submit" id="create-worktree" className="primary-action" disabled={disabled || !valid}>{t.allow}</button>
          </div>
          {name && <p className="worktree-preview" id="worktree-preview" dir={valid ? 'ltr' : undefined}>
            {valid ? 'worktree/' + name + ' · ' + current.commit.slice(0, 10) : t.invalid}
          </p>}
        </form> : <p className="worktree-message" role="status">{t.unborn}</p>)}
      </div>}
    </section>
    <section className="worktree-panel worktree-inventory" aria-labelledby="worktree-inventory-title">
      <header className="worktree-heading">
        <div><h2 id="worktree-inventory-title">{t.title}</h2>{current && <p>{t.isolation}</p>}</div>
        <button type="button" id="refresh-worktrees" disabled={loading || working} aria-busy={loading} onClick={() => {
          setFailed(false);
          rescan();
        }}><ArrowPathIcon aria-hidden="true" />{t.refresh}</button>
      </header>
      <div className="worktree-inventory-body">
        {failed && <p className="worktree-message" data-tone="danger" id="worktree-failed" role="alert">{t.failed}</p>}
        {busy && !working && <p className="worktree-message" role="status">{t.locked}</p>}
        {loading ? <p className="worktree-message" role="status">{t.loading}</p> : state?.problem ?
          <div className="worktree-empty">
            <GitBranchIcon />
            <p>{t[state.problem]}</p>
            {workspace && <p><span>{t.folder}</span> <code id="worktree-current" dir="ltr">{workspace}</code></p>}
          </div> : state && workspace && <ul className="worktree-records">
            {state.rows.map(row => {
              const active = row.path === workspace;
              const unavailable = row.unavailable || !row.commit;
              const title = row.path.split(/[\\/]/).filter(Boolean).at(-1) || row.path;
              return <li className="worktree-record" key={row.path} data-worktree={row.path}>
                <div className="worktree-record-heading">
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
                  {!active && !unavailable && <button type="button" className="tree-switch" disabled={disabled} onClick={() => void change(() =>
                    apply({ type: 'switch', workspace, path: row.path, commit: row.commit }))}>{t.open}</button>}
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
