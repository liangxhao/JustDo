import type { Language } from '@shared/app/preferences';
import type { WorktreeProblem } from '@shared/cowork/worktrees.js';

export const worktreeMessages: Record<Language, Record<WorktreeProblem, string>> = {
  zh: {
    noFolder: '请先选择一个工作目录。',
    noRepository: '当前目录不是 Git 仓库根目录。请选择一个 Git 项目目录。',
    noCommit: '当前 Git 分支还没有提交。完成首次本地提交后，可打开工作目录菜单重新检查。',
    noGit: '系统未找到 Git。安装 Git 并将其加入 PATH 后，重启应用即可使用工作树。',
    unavailable: '暂时无法读取 Git 工作树。请检查仓库目录和权限。',
    changed: '工作树或选定的提交已变更。请重新选择或清除工作树选择。',
    storage: '工作树存放位置不可用。请在「设置 → 工作树」中选择一个可写的仓库外目录。',
    checkout: '无法创建工作树。请检查工作树存放位置、磁盘空间和仓库权限。',
    runtimeUnavailable: '当前会话尚未就绪。请稍后再发送。',
  },
  en: {
    noFolder: 'Select a working directory first.',
    noRepository: 'The current folder is not a Git repository root. Select a Git project folder.',
    noCommit: 'The current Git branch has no commits yet. Make the first local commit, then open the working directory menu to check again.',
    noGit: 'Git was not found. Install Git, add it to PATH, and restart the app to use worktrees.',
    unavailable: 'Could not read the Git worktrees. Check the repository folder and its permissions.',
    changed: 'The worktree or selected commit changed. Select a worktree again or clear the worktree selection.',
    storage: 'The worktree storage location is unavailable. Choose a writable folder outside the repository in Settings → Worktrees.',
    checkout: 'Could not create a worktree. Check the storage location, disk space, and repository permissions.',
    runtimeUnavailable: 'The current conversation is still getting ready. Try sending again shortly.',
  },
};
