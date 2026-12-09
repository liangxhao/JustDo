/** Matches OpenClaw's configuration policy keys while retaining declared runtime IDs. */
export const normalizeOpenClawPluginPolicyId = (id: string): string => id.trim().toLowerCase();

export const OpenClawExtensionId = {
  ASK_USER_QUESTION: 'ask-user-question',
  AUTOMATION_PERMISSION: 'automation-permission',
  BROWSER: 'browser',
  CUA_COMPUTER: 'cua-computer',
  RUNTIME_SERVICES: 'runtime-services',
  WORKBOARD: 'workboard',
  MEMORY_CORE: 'memory-core',
  SKILL_WORKSHOP: 'skill-workshop',
  CODE_MODE_QUICKJS: 'code-mode-quickjs',
  OPENAI: 'openai',
  PLAN_MODE: 'plan-mode',
  SMART_CANVAS: 'smart-canvas',
  TYPESAFE: 'typesafe',
  EMBEDDED_BROWSER: 'embedded-browser',
  ACPX: 'acpx',
  STT_LOCAL_CLI: 'stt-local-cli',
  WINDOWS_NATIVE_SANDBOX: 'mxc',
} as const;

export const OpenClawToolName = {
  ASK_USER_QUESTION: 'ask_user_question',
  PRESENT_PLAN: 'present_plan',
  BROWSER: 'browser',
  COMPUTER: 'computer',
} as const;

export const isNativeToolDispatcherName = (name: string | undefined): boolean =>
  name === 'dispatch_action' || name === 'tool_call';

export const NativeWidgetToolIdentity = {
  directName: 'show_widget',
  catalogId: 'openclaw:core:show_widget',
  catalogSource: 'openclaw',
} as const;
