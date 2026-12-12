// @vitest-environment jsdom
import { PluginKind } from '@shared/plugins/marketplace';
import { PluginOperationAction, PluginOperationStage } from '@shared/plugins/pluginOperation';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import PluginOperationFeedback from './PluginOperationFeedback';
import { pluginOperationFailurePresentation } from './pluginOperationPresentation';
import {
  getPluginOperationOwner,
  type PluginOperationFailureInput,
  PluginOperationFailureState,
} from './pluginOperationService';

const locale = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('@/services/i18n', async () => {
  const { pluginsTranslations: dictionaries } = await import('@/services/i18n/pluginsTranslations');
  return {
    i18nService: {
      getLanguage: () => locale.language,
      t: (key: string) => {
        const dictionary = dictionaries[locale.language] as Record<string, string>;
        const common: Record<string, string> = { close: 'Close', confirm: 'Confirm' };
        return dictionary[key] ?? common[key] ?? key;
      },
    },
  };
});

const writeText = vi.fn<(_value: string) => Promise<void>>();

beforeEach(() => {
  locale.language = 'zh';
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  Object.defineProperty(window, 'electron', { configurable: true, value: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function showFailure(
  failure: PluginOperationFailureInput,
  action: PluginOperationAction = PluginOperationAction.UPDATE,
) {
  const owner = getPluginOperationOwner();
  const operation = owner.start({ kind: PluginKind.EXTENSION, action, label: 'Sample extension' });
  operation.fail(failure);
  operation.finish();
  render(<PluginOperationFeedback />);
  const card = screen.getByText('Sample extension').closest<HTMLElement>('[role="group"]')!;
  return { card, requestId: operation.context.requestId };
}

function guidanceIn(card: HTMLElement): HTMLElement {
  const heading = within(card).getByRole('heading', { name: '接下来可以做什么' });
  return heading.nextElementSibling as HTMLElement;
}

function openReportDetails(card: HTMLElement) {
  const details = card.querySelector('details')!;
  if (!details.open) fireEvent.click(details.querySelector('summary')!);
}

function batchItem(label: string): HTMLElement {
  return screen.getByText(label, { exact: true }).parentElement!;
}

test('explains a saved update with its failed restart and points to the visible title-bar status', async () => {
  const reason = '运行环境启动失败。\n本地依赖 runtime-helper 不可用。';
  const { card, requestId } = showFailure({
    message: reason,
    installationCommitted: true,
    failedStage: PluginOperationStage.RESTARTING_GATEWAY,
  });

  expect(screen.getByRole('group', { name: /更新内容已保存.*重启运行环境并重新连接/ })).toBe(
    card,
  );
  const displayedReason = within(card).getByText(reason, { normalizer: value => value });
  expect(displayedReason.className).toContain('whitespace-pre-wrap');
  const guidance = guidanceIn(card).textContent!;
  expect(guidance).toContain('标题栏');
  expect(guidance).toContain('查看原因');
  expect(guidance).not.toMatch(/设置|通用|重新启动 AI 引擎/);
  expect(card.textContent).not.toContain('pluginOperation');

  openReportDetails(card);
  fireEvent.click(within(card).getByRole('button', { name: '复制错误详情' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const copied = writeText.mock.calls[0][0];
  expect(copied).toContain(reason);
  expect(copied).toContain('重启运行环境并重新连接');
  expect(copied.match(/查看原因/g)).toHaveLength(1);
  expect(copied).toContain(requestId);
});

test('explicitly reports missing stage and cause instead of inventing a repair, and offers evidence to copy', async () => {
  const { card, requestId } = showFailure({ message: '', installationCommitted: true });

  expect(screen.getByRole('group', { name: /更新内容已保存.*服务未返回出错步骤/ })).toBe(
    card,
  );
  expect(within(card).getByText(/服务没有返回具体错误原因/)).toBeTruthy();
  expect(within(card).queryByRole('heading', { name: '接下来可以做什么' })).toBeNull();
  expect(card.textContent).not.toContain('pluginOperation');

  openReportDetails(card);
  expect(within(card).getByText('未收到步骤信息')).toBeTruthy();
  fireEvent.click(within(card).getByRole('button', { name: '复制错误详情' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  expect(writeText.mock.calls[0][0]).toContain('服务未返回出错步骤');
  expect(writeText.mock.calls[0][0]).toContain(requestId);
});

test('reports the connection failure without asking the user to verify an interrupted operation', () => {
  const reason = '与 AI 引擎的连接在等待响应时中断。';
  const { card } = showFailure({
    message: reason,
    operationUnconfirmed: true,
    failedStage: PluginOperationStage.RESTARTING_GATEWAY,
  });

  expect(screen.getByRole('group', { name: '更新插件' })).toBe(card);
  expect(within(card).getByText(reason)).toBeTruthy();
  openReportDetails(card);
  const stage = within(card).getByText('最后已知步骤').parentElement!;
  expect(stage.textContent).toContain('重启运行环境并重新连接');
  expect(within(card).queryByRole('heading', { name: '接下来可以做什么' })).toBeNull();
  expect(within(card).queryByRole('button', { name: /重试|安装|重启/ })).toBeNull();
  expect(card.textContent).not.toMatch(/更新内容已保存|结果未知|状态待确认/);
});

test('names the saved update and unreadable plugin status in English', () => {
  locale.language = 'en';
  const presentation = pluginOperationFailurePresentation({
    action: PluginOperationAction.UPDATE,
    state: PluginOperationFailureState.COMMITTED,
    failedStage: PluginOperationStage.CONFIRMING,
  });

  expect(presentation.title).toBe('Update saved, but reading plugin status did not complete');
  expect(presentation.nextStep).toBeUndefined();
  expect(JSON.stringify(presentation)).not.toContain('pluginOperation');
});

test('preserves saved content while treating an unconfirmed activation as read-only', async () => {
  const reason = '安装内容已保存，启用请求已发送，但最终回执丢失。';
  const { card } = showFailure({
    message: reason,
    installationCommitted: true,
    operationUnconfirmed: true,
    failedStage: PluginOperationStage.ENABLING,
  });

  expect(screen.getByRole('group', { name: '更新内容已保存，但插件服务未报告后续操作已完成' })).toBe(
    card,
  );
  expect(within(card).getByText(reason)).toBeTruthy();
  openReportDetails(card);
  expect(within(card).getByText('最后已知步骤').parentElement!.textContent).toContain('启用插件');
  expect(within(card).queryByRole('heading', { name: '接下来可以做什么' })).toBeNull();
  expect(getPluginOperationOwner().failureSnapshot()[0]).toMatchObject({
    state: PluginOperationFailureState.COMMITTED,
    installationCommitted: true,
    operationUnconfirmed: true,
  });
  fireEvent.click(within(card).getByRole('button', { name: '复制错误详情' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  expect(writeText.mock.calls[0][0]).toContain('更新内容已保存，但插件服务未报告后续操作已完成');
  expect(writeText.mock.calls[0][0]).toContain('最后已知步骤: 启用插件');
  expect(writeText.mock.calls[0][0]).toContain(reason);
});

test('avoids generic guidance when disabling fails while applying configuration', () => {
  const presentation = pluginOperationFailurePresentation({
    action: PluginOperationAction.DISABLE,
    state: PluginOperationFailureState.FAILED,
    failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
  });

  expect(presentation.title).toBe('关闭未完成');
  expect(presentation.nextStep).toBeUndefined();
});

test.each([
  [PluginOperationAction.ENABLE, PluginOperationStage.APPLYING_CONFIGURATION, '启用设置已保存'],
  [PluginOperationAction.DISABLE, PluginOperationStage.RESTARTING_GATEWAY, '关闭设置已保存'],
] as const)('keeps a saved %s setting visible when %s fails', (action, failedStage, title) => {
  const reason = '插件运行配置未能应用到当前引擎。';
  const { card } = showFailure({
    message: reason,
    state: PluginOperationFailureState.REFRESH_FAILED,
    failedStage,
    mutationCompleted: true,
  }, action);
  expect(screen.getByRole('group', { name: title })).toBe(card);
  expect(within(card).getByText(reason)).toBeTruthy();
});

test.each([
  PluginOperationAction.ENABLE,
  PluginOperationAction.REMOVE,
  PluginOperationAction.SAVE,
])('omits package repair guidance when validating a %s request', action => {
  expect(pluginOperationFailurePresentation({
    action,
    state: PluginOperationFailureState.FAILED,
    failedStage: PluginOperationStage.VALIDATING,
  }).nextStep).toBeUndefined();
});

test('keeps mixed batch facts and advice with each item instead of claiming one overall saved outcome or failed stage', async () => {
  const { card } = showFailure({
    message: '部分项目未完成。',
    state: PluginOperationFailureState.COMMITTED,
    failedStage: PluginOperationStage.RESTARTING_GATEWAY,
    items: [
      { label: 'Installed package', type: 'success', message: '该项目已安装。' },
      {
        label: 'Invalid package',
        type: 'error',
        message: '安装包缺少清单文件。',
        failedStage: PluginOperationStage.VALIDATING,
      },
      {
        label: 'Saved package',
        type: 'error',
        message: '服务地址尚未配置，插件无法启用。',
        installationCommitted: true,
        failedStage: PluginOperationStage.ENABLING,
      },
      {
        label: 'Unconfirmed package',
        type: 'error',
        message: '最终回执尚未收到。',
        operationUnconfirmed: true,
        failedStage: PluginOperationStage.RESTARTING_GATEWAY,
      },
    ],
  });

  expect(screen.getByRole('group', { name: '插件操作未全部完成' })).toBe(card);
  openReportDetails(card);
  expect(within(card).getByText('未完成步骤').parentElement!.textContent).toContain(
    '详见下方各项',
  );
  expect(within(card).queryByRole('heading', { name: '接下来可以做什么' })).toBeNull();
  const invalid = batchItem('Invalid package');
  expect(within(invalid).getByText(/联系插件提供方检查安装包/)).toBeTruthy();
  expect(invalid.textContent).not.toContain('已保存');
  const saved = batchItem('Saved package');
  expect(within(saved).getByText('安装内容已保存。')).toBeTruthy();
  expect(within(saved).getByText('服务地址尚未配置，插件无法启用。')).toBeTruthy();
  const unconfirmed = batchItem('Unconfirmed package');
  expect(unconfirmed.textContent).toContain('最后已知步骤');
  expect(within(unconfirmed).getByText('最终回执尚未收到。')).toBeTruthy();
  expect(unconfirmed.textContent).not.toMatch(/打开插件列表|重新启动|重试/);
  expect(card.textContent).not.toContain('pluginOperation');

  fireEvent.click(within(card).getByRole('button', { name: '复制错误详情' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const copied = writeText.mock.calls[0][0];
  expect(copied).toContain('安装包缺少清单文件。');
  expect(copied).toContain('联系插件提供方检查安装包');
  expect(copied).toContain('服务地址尚未配置，插件无法启用。');
  expect(copied).not.toMatch(/核对|打开插件列表/);
});
