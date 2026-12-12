import { useEffect, useState } from 'react';
import { ArrowPathIcon, FolderOpenIcon } from '@heroicons/react/24/outline';

import { validTreeName, type WorktreeAction, type WorktreeState } from '../worktrees.js';
import { i18nService } from './i18n';
import './worktrees.css';

const labels = {
  zh: {
    folder: '当前工作目录', refresh: '刷新', loading: '正在读取本地仓库…',
    noFolder: '请先在右侧工作区选择 Git 仓库根目录。', noGit: '未找到 Git。请安装 Git 并在系统路径中启用后重启应用。',
    noRepository: '当前目录没有 Git 仓库。请在工作区选择包含 .git 的仓库根目录。',
    unavailable: '无法读取工作树。请确认 Git 可用，目录存在且可访问。',
    location: '新工作树根目录', select: '更改目录', reset: '恢复默认',
    hint: '请选择仓库外的目录。更改此项不会移动已有工作树。',
    title: '本地工作树', current: '使用中', detached: '分离的 HEAD', missing: '不可用', open: '切换…',
    create: '创建隔离工作树', name: '工作树名称', allow: '创建并切换…',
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
    location: 'New worktree location', select: 'Change folder', reset: 'Use default',
    hint: 'Choose a folder outside the repository. Existing worktrees stay in place.',
    title: 'Local worktrees', current: 'In use', detached: 'Detached HEAD', missing: 'Unavailable', open: 'Switch…',
    create: 'Create an isolated worktree', name: 'Worktree name', allow: 'Create and switch…',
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
  const t = labels[i18nService.getLanguage()];
  const [state, setState] = useState<WorktreeState>();
  const [name, setName] = useState('');
  const [revision, refresh] = useState(0);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void api.inspect().then(data => { if (active) setState(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [api, revision]);

  async function change(operation: () => Promise<void>) {
    if (busy || working) return;
    setWorking(true);
    lock(true);
    setFailed(false);
    try { await operation(); }
    catch {
      setFailed(true);
      refresh(n => n + 1);
    } finally {
      setWorking(false);
      lock(false);
    }
  }

  const choose = (custom: boolean) => void change(async () => setState(await api.root(custom)));
  const workspace = state?.workspace;
  const current = state?.rows.find(row => row.path === workspace);
  const valid = validTreeName(name);
  return <section className="worktree-settings">
    <div className="settings-card">
      <div className="settings-row">
        <div><strong>{t.folder}</strong>
          {workspace && <p id="worktree-current" dir="ltr">{workspace}</p>}
          {state?.problem && <p role="status">{t[state.problem]}</p>}
          {!state && !failed && <p role="status">{t.loading}</p>}
        </div>
        <button type="button" id="refresh-worktrees" disabled={working} onClick={() => {
          setFailed(false);
          refresh(n => n + 1);
        }}><ArrowPathIcon />{t.refresh}</button>
      </div>
      {state && <div className="settings-row">
        <div><strong>{t.location}</strong><p id="worktree-root" dir="ltr">{state.root}</p><p>{t.hint}</p></div>
        <div className="tree-actions">
          <button type="button" id="choose-worktree-root" disabled={busy} onClick={() => choose(true)}>
            <FolderOpenIcon />{t.select}
          </button>
          {state.custom && <button type="button" id="reset-worktree-root" disabled={busy} onClick={() => choose(false)}>{t.reset}</button>}
        </div>
      </div>}
    </div>
    {failed && <p id="worktree-failed" role="alert">{t.failed}</p>}
    {busy && !working && <p role="status">{t.locked}</p>}
    {state && current && workspace && <>
      <h2>{t.title}</h2>
      <p>{t.isolation}</p>
      <section className="settings-card">
        {state.rows.map(row => <div className="settings-row" key={row.path} data-worktree={row.path}>
          <div><strong><bdi>{row.branch || t.detached}</bdi></strong>
            {row.commit && <code title={row.commit}>{row.commit.slice(0, 10)}</code>}
            <p dir="ltr">{row.path}</p>
          </div>
          {row.path === workspace ? <small>{t.current}</small> : row.unavailable || !row.commit ? <small>{t.missing}</small> :
            <button type="button" className="tree-switch" disabled={busy} onClick={() => void change(() =>
              apply({ type: 'switch', workspace, path: row.path, commit: row.commit }))}>{t.open}</button>}
        </div>)}
      </section>
      <h2>{t.create}</h2>
      <div className="settings-card">
        <div className="settings-row">
          <div>
            <strong>{current.commit ? t.name : t.unborn}</strong>
            {current.commit && <p>{t.intro}</p>}
          </div>
        </div>
        {current.commit && <div className="settings-row">
          <div className="tree-name">
            <input id="worktree-name" aria-label={t.name} autoComplete="off" maxLength={48} disabled={busy}
              placeholder="feature-1" value={name} onChange={e => setName(e.target.value)} />
            {name && <p dir="ltr">{valid ? 'worktree/' + name + ' · ' + current.commit.slice(0, 10) : t.invalid}</p>}
          </div>
          <button type="button" id="create-worktree" className="primary-action" disabled={busy || !valid}
            onClick={() => void change(() => apply({ type: 'create', workspace, commit: current.commit, root: state.root, name }))}>
            {t.allow}
          </button>
        </div>}
      </div>
    </>}
  </section>;
}
