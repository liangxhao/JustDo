import { realpath } from 'node:fs/promises';
import { win32 } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools';

import { APP_USER_MODEL_ID } from '../../shared/productMetadata.js';

export const computerUseTool = 'cua';

type ApprovedApplication = { name: string; windows?: Map<string, string> };

const comparePath = (path: string) => win32.normalize(path).toUpperCase();

function protectedApp() {
  return new HarnessError('Computer use cannot select the desktop assistant window.', 'COMPUTER_TARGET_EXCLUDED');
}

export async function mountComputerUse(ctx: Context, desktopExecutable: string | undefined) {
  if (!desktopExecutable) throw new Error('Desktop executable is required for computer use');
  const desktopPath = comparePath(desktopExecutable);
  const canonicalDesktopPath = comparePath(await realpath(desktopExecutable));
  const [{ default: ComputerUse }, WindowsComputerUse] = await Promise.all([
    import('@deepseek-ai/dsh-computer-use'),
    import('@deepseek-ai/dsh-cua-windows'),
  ]);
  await ctx.plugin(ComputerUse);
  await ctx.plugin(WindowsComputerUse, {
    agentPreset: false,
    blockSystemInput: true,
    recentActivityWindowMs: 'off',
  });
  try {
    await ctx.plugin(await import('@deepseek-ai/dsh-cua-animations'));
  } catch {
    console.warn('[ComputerUse] Could not load the Windows animation component');
  }
  const approvedApps = new WeakMap<Agent, Map<string, ApprovedApplication>>();
  return async (
    agent: Agent, { arguments: input, signal }: ToolDispatchExecution,
    next: () => Promise<ToolExecutionResult>, approve: (path: string, content: string, signal: AbortSignal) => Promise<boolean>,
  ) => {
    const args = input as { method?: unknown; params?: { appHandle?: unknown; selector?: unknown; windowId?: unknown } } | null;
    const method = typeof args?.method === 'string' ? args.method : computerUseTool;
    const selector = method === 'getApp' && typeof args?.params?.selector === 'string' ? args.params.selector : undefined;
    if (selector === APP_USER_MODEL_ID) throw protectedApp();
    const absoluteSelector = selector && win32.isAbsolute(selector) ? selector : undefined;
    if (absoluteSelector) {
      const selectedPath = comparePath(absoluteSelector);
      if (selectedPath === desktopPath || selectedPath === canonicalDesktopPath) throw protectedApp();
    }
    const applications = approvedApps.get(agent);
    const { appHandle, windowId } = args?.params ?? {};
    const application = typeof appHandle === 'string' ? applications?.get(appHandle) : undefined;
    const windowTitle = typeof windowId === 'string' ? application?.windows?.get(windowId) : undefined;
    const target = [method, application?.name, windowTitle].filter(Boolean).join(' · ');
    const allowed = await approve(target, JSON.stringify(args, null, 2), signal);
    signal.throwIfAborted();
    if (!allowed) throw new HarnessError('Computer operation declined. Do not retry without a new user request.', 'COMPUTER_APPROVAL_DECLINED');
    if (absoluteSelector) {
      const path = await realpath(absoluteSelector).catch(() => undefined);
      signal.throwIfAborted();
      if (path && comparePath(path) === canonicalDesktopPath) throw protectedApp();
    }
    const result = await next();
    if (!result.isError) {
      const { value } = result;
      const object = value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
      if (method === 'getApp' && typeof object?.appHandle === 'string' && typeof object.name === 'string') {
        const current = approvedApps.get(agent) ?? new Map<string, ApprovedApplication>();
        current.set(object.appHandle, { name: object.name });
        approvedApps.set(agent, current);
      } else if (application && (method === 'listWindows' || method === 'getState')) {
        const windows = method === 'listWindows' ? value : object?.windows;
        if (Array.isArray(windows)) {
          application.windows = new Map();
          for (const window of windows) {
            if (window && typeof window === 'object' && !Array.isArray(window) &&
                typeof window.windowId === 'string' && typeof window.title === 'string') {
              application.windows.set(window.windowId, window.title);
            }
          }
        }
      }
    }
    return result;
  };
}
