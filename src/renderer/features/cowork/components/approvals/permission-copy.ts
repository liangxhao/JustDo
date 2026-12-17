import { PermissionMode } from '@shared/protocol.js';

export const permissionCopy = {
  zh: {
    title: '访问模式',
    [PermissionMode.ReadOnly]: { name: '仅可查看', description: '可以查看文件。修改和超出权限的操作受到限制。' },
    [PermissionMode.Workspace]: { name: '工作区内修改', description: '可以在工作区内修改文件。命令需要更宽权限时会请求批准。' },
    [PermissionMode.Full]: { name: '完全权限', description: '可以使用更宽的文件访问权限并直接执行命令。' },
    confirm: '确认启用完全权限？', enable: '启用完全权限', cancel: '取消', close: '关闭',
    sessionRisk: '启用完全权限后，此会话的助手可以直接修改文件和运行命令，包括工作区外的文件。仅在信任当前任务时使用。',
    defaultRisk: '启用完全权限后，之后创建的会话可以直接修改文件和运行命令，包括工作区外的文件。仅在信任后续任务时使用。',
    acknowledge: '我已了解风险，并愿意继续',
  },
  en: {
    title: 'Access mode',
    [PermissionMode.ReadOnly]: { name: 'Read Only', description: 'View files. File changes and actions outside this permission are restricted.' },
    [PermissionMode.Workspace]: { name: 'Workspace Write', description: 'Change files within the working folder. Ask before commands need wider access.' },
    [PermissionMode.Full]: { name: 'Full access', description: 'Use broader file access and run commands directly.' },
    confirm: 'Enable Full access?', enable: 'Enable Full access', cancel: 'Cancel', close: 'Close',
    sessionRisk: 'With Full access, the assistant in this session can modify files and run commands directly, including outside the working folder. Only use it when you trust this task.',
    defaultRisk: 'With Full access, future sessions can modify files and run commands directly, including outside the working folder. Only use it when you trust subsequent tasks.',
    acknowledge: 'I understand the risks and want to continue',
  },
};
