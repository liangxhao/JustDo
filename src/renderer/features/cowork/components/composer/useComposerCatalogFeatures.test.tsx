// @vitest-environment jsdom
import type { ListSlashCommandsResult } from '@shared/cowork/slashCommands';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import ComposerFeatureMenu, { useComposerInlineMenu } from './ComposerFeatureMenu';
import { useComposerCatalogFeatures } from './useComposerCatalogFeatures';

type CatalogOptions = Partial<Parameters<typeof useComposerCatalogFeatures>[0]>;

function CatalogMenu({
  inline = false,
  query = '',
  onDismiss = () => {},
  ...overrides
}: CatalogOptions & { inline?: boolean; query?: string; onDismiss?: () => void }) {
  const anchorRef = useRef<HTMLTextAreaElement>(null);
  const catalog = useComposerCatalogFeatures({
    contextKey: 'chat-1',
    enabled: true,
    disabled: false,
    agentId: 'assistant',
    sessionKey: 'agent:assistant:chat-1',
    canStartGoal: true,
    canExecute: true,
    hasBody: false,
    onSelect: () => {},
    onInlineSelect: () => {},
    onExecute: () => {},
    ...overrides,
  });
  const inlineMenu = useComposerInlineMenu({
    open: inline,
    query,
    items: catalog.inlineItems(query),
    anchorRef,
    onDismiss,
    onOpen: catalog.onInlineOpen,
    onClose: catalog.onInlineClose,
  });
  return (
    <>
      <textarea ref={anchorRef} aria-label="Message" onKeyDown={inlineMenu.onKeyDown} />
      {inlineMenu.menu}
      <ComposerFeatureMenu
        label="Features"
        items={catalog.items}
        onOpen={catalog.onOpen}
        onClose={catalog.onClose}
        preventTriggerPointerFocus={inline}
        rootSearch={{ searchLabel: 'Search features', filterItems: catalog.searchItems }}
      />
    </>
  );
}

const open = () => fireEvent.click(screen.getByRole('button', { name: 'Features' }));

beforeEach(() => i18nService.setLanguage('en', { persist: false }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('puts all permitted commands in the root and separates parameters from explicit execution', async () => {
  const list = vi.fn().mockResolvedValue({
    success: true,
    commands: [
      {
        name: 'inspect',
        key: 'inspect',
        description: 'Read the report',
        category: 'tools',
        aliases: ['report'],
        args: '[mode]',
        argOptions: ['brief', 'detailed'],
        tier: 'power',
      },
    ],
  });
  const onSelect = vi.fn();
  const onExecute = vi.fn();
  vi.stubGlobal('electron', { slashCommands: { list } });
  render(<CatalogMenu onSelect={onSelect} onExecute={onExecute} />);
  expect(list).not.toHaveBeenCalled();
  open();
  await screen.findByRole('menuitem', { name: '/inspect [mode]' });
  expect(screen.getByText('Commands')).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Commands' })).toBeNull();

  const search = screen.getByRole('textbox', { name: 'Search features' });
  fireEvent.change(search, { target: { value: '/report' } });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'brief' }));
  expect(onExecute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Add to draft' }));
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'command', prefix: '/inspect brief' }),
  );

  open();
  fireEvent.click(await screen.findByRole('menuitem', { name: '/inspect [mode]' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'detailed' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
  expect(onExecute).toHaveBeenCalledWith('/inspect detailed');
});

test('shows Goal once with separate activation and argument choices', async () => {
  vi.stubGlobal('electron', {
    slashCommands: {
      list: vi.fn().mockResolvedValue({
        success: true,
        commands: [
          {
            name: 'goal',
            key: 'goal',
            description: 'Manage a goal',
            args: '[action] [note]',
            argOptions: ['start', 'status'],
          },
          { name: 'brief', key: 'brief', category: 'session', tier: 'essential' },
        ],
      }),
    },
  });
  const onSelect = vi.fn();
  render(<CatalogMenu onSelect={onSelect} />);

  open();
  const brief = await screen.findByRole('menuitem', { name: '/brief' });
  const goal = await screen.findByRole('menuitem', { name: '/goal' });
  expect(screen.getAllByRole('menuitem')[0]).toBe(brief);
  expect(screen.getAllByText('/goal')).toHaveLength(1);
  fireEvent.keyDown(goal, { key: 'ArrowRight' });
  expect(screen.getAllByText('Goal actions')).toHaveLength(1);
  expect(screen.getByRole('menuitem', { name: 'status' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'start' })).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search arguments' }), { key: 'Escape' });

  open();
  fireEvent.click(await screen.findByRole('menuitem', { name: '/goal' }));
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'goal', prefix: '/goal start' }),
  );
});

test('shows native skills in their root section and applies only the selected one', async () => {
  const list = vi.fn().mockResolvedValue({
    success: true,
    commands: [
      {
        name: 'visualize',
        key: 'skill:visualize',
        description: 'Build a chart',
        source: 'skill',
        skillDisplayName: 'Chart Builder',
      },
    ],
  });
  vi.stubGlobal('electron', {
    slashCommands: { list },
  });
  const onSelect = vi.fn();
  const view = render(<CatalogMenu onSelect={onSelect} />);
  open();
  await screen.findByRole('menuitem', { name: '/visualize' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Search features' }), {
    target: { value: 'Chart Builder' },
  });
  expect(screen.getByText('Build a chart')).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: '/visualize' }));
  expect(list).toHaveBeenCalledWith({ agentId: 'assistant', sessionKey: 'agent:assistant:chat-1' });
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'skill', label: '/visualize', prefix: '/visualize' }),
  );

  view.rerender(<CatalogMenu onSelect={onSelect} skillsBlocked />);
  open();
  const unavailable = await screen.findByRole<HTMLButtonElement>('menuitem', { name: '/visualize' });
  expect(unavailable.disabled).toBe(true);
  expect(
    screen.getByText('You can select a skill for an ordinary message after this action.'),
  ).toBeTruthy();
});

test('keeps /tools as a command with its native options', async () => {
  const list = vi.fn().mockResolvedValue({ success: true, commands: [{
    name: 'tools', key: 'tools', args: '[mode]', argOptions: ['compact', 'verbose'],
  }] });
  vi.stubGlobal('electron', { slashCommands: { list } });
  const onSelect = vi.fn();
  const onExecute = vi.fn();
  render(<CatalogMenu sessionKey={undefined} onSelect={onSelect} onExecute={onExecute} />);

  open();
  expect(screen.queryByText('Tools', { exact: true })).toBeNull();
  fireEvent.click(await screen.findByRole('menuitem', { name: '/tools [mode]' }));
  expect(screen.getByRole('menuitem', { name: 'compact' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'verbose' }));
  expect(onSelect).not.toHaveBeenCalled();
  expect(onExecute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Add to draft' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefix: '/tools verbose' }));
});

test('runs /compact directly from + for an empty draft', async () => {
  const list = vi.fn().mockResolvedValue({ success: true, commands: [{
    name: 'compact', key: 'compact', description: 'Compact the session context.', executeLocal: true,
  }] });
  vi.stubGlobal('electron', { slashCommands: { list } });
  const onSelect = vi.fn();
  const onExecute = vi.fn();
  const view = render(<CatalogMenu onSelect={onSelect} onExecute={onExecute} />);

  open();
  fireEvent.click(await screen.findByRole('menuitem', { name: '/compact' }));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(onExecute).toHaveBeenCalledExactlyOnceWith('/compact');
  expect(onSelect).not.toHaveBeenCalled();

  view.rerender(<CatalogMenu hasBody canExecute={false} onSelect={onSelect} onExecute={onExecute} />);
  open();
  expect(await screen.findByRole('menuitem', { name: '/compact' })).toHaveProperty('disabled', true);
});

test('localizes command copy and argument hints while preserving original names and search terms', async () => {
  i18nService.setLanguage('zh', { persist: false });
  const list = vi.fn().mockResolvedValue({ success: true, commands: [
    { name: 'compact', key: 'compact', description: 'Compact the session context.', source: 'native' },
    { name: 'learn', key: 'learn', args: '[request]', description: 'Save lessons from recent work.', source: 'native' },
    { name: 'loop', key: 'loop', args: '[spec]', description: 'Run recurring prompts.', source: 'native' },
    { name: 'context', key: 'context', description: 'Explain how context is built and used.', source: 'native' },
    { name: 'audit', key: 'audit', description: 'Check the quarterly ledger.', source: 'plugin' },
    { name: 'visualize', key: 'skill:visualize', skillDisplayName: 'Visualize', description: 'Create charts.', source: 'skill' },
    { name: 'extract', key: 'skill:extract', skillDisplayName: '文档提取', description: '从文档中提取要点。', source: 'skill' },
  ] });
  vi.stubGlobal('electron', { slashCommands: { list } });
  const onSelect = vi.fn();
  const onInlineSelect = vi.fn();
  const view = render(<CatalogMenu onSelect={onSelect} />);

  open();
  const learn = await screen.findByRole('menuitem', { name: '/learn [请求]' });
  expect(screen.getByText('压缩当前对话的上下文')).toBeTruthy();
  expect(screen.getByText('将工作或资料中的经验整理成技能或记忆')).toBeTruthy();
  expect(screen.getByText('运行和管理当前对话中的循环提示')).toBeTruthy();
  expect(screen.getByText('查看上下文如何构建和使用')).toBeTruthy();
  expect(screen.getByRole('menuitem', { name: '/visualize' })).toBeTruthy();
  expect(screen.getByText('从文档中提取要点。')).toBeTruthy();
  expect(screen.getByText('Create charts.')).toBeTruthy();
  expect(screen.queryByText('Compact the session context.')).toBeNull();
  fireEvent.click(learn);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefix: '/learn' }));

  open();
  const search = screen.getByRole('textbox', { name: 'Search features' });
  fireEvent.change(search, { target: { value: '设定' } });
  expect(await screen.findByRole('menuitem', { name: '/loop [设定]' })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'quarterly ledger' } });
  expect(await screen.findByRole('menuitem', { name: '/audit' })).toBeTruthy();
  expect(screen.queryByText('Check the quarterly ledger.')).toBeNull();
  fireEvent.keyDown(search, { key: 'Escape' });

  view.rerender(<CatalogMenu inline query="压缩" onInlineSelect={onInlineSelect} />);
  fireEvent.click(await screen.findByRole('option', { name: '/compact' }));
  expect(onInlineSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prefix: '/compact' }));
});

test('can ignore inline search and fills an explicitly selected native skill alias', async () => {
  const list = vi.fn().mockResolvedValue({
    success: true,
    commands: [
      {
        name: 'visualize',
        aliases: ['figure'],
        key: 'skill:visualize',
        description: 'Build a chart',
        source: 'skill',
        skillDisplayName: 'Visualize',
      },
    ],
  });
  vi.stubGlobal('electron', {
    slashCommands: { list },
  });
  const onDismiss = vi.fn();
  const onInlineSelect = vi.fn();
  const onExecute = vi.fn();
  render(
    <CatalogMenu
      inline
      query="fig"
      onDismiss={onDismiss}
      onInlineSelect={onInlineSelect}
      onExecute={onExecute}
      hasBody
    />,
  );
  await screen.findByRole('option', { name: '/visualize' });
  const input = screen.getByRole('textbox', { name: 'Message' });
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
  expect(onInlineSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
  expect(onInlineSelect).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'skill', label: '/visualize', prefix: '/visualize' }),
  );
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onExecute).not.toHaveBeenCalled();
});

test('shares pending command discovery when the inline picker gives way to +', async () => {
  let complete: (result: ListSlashCommandsResult) => void = () => {};
  const list = vi.fn().mockReturnValue(
    new Promise(resolve => {
      complete = resolve;
    }),
  );
  vi.stubGlobal('electron', {
    slashCommands: { list },
  });
  const view = render(<CatalogMenu inline />);
  const trigger = screen.getByRole('button', { name: 'Features' });
  expect(
    fireEvent(
      trigger,
      new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }),
    ),
  ).toBe(false);
  open();
  view.rerender(<CatalogMenu />);
  await act(async () =>
    complete({
      success: true,
      commands: [{ name: 'examine', key: 'examine', description: 'Examine the report' }],
    }),
  );
  expect(screen.getByRole('menuitem', { name: '/examine' })).toBeTruthy();
  expect(list).toHaveBeenCalledOnce();
});

test('distinguishes pending and unavailable inline command search', async () => {
  let complete: (result: ListSlashCommandsResult) => void = () => {};
  const list = vi.fn().mockReturnValue(
    new Promise(resolve => {
      complete = resolve;
    }),
  );
  vi.stubGlobal('electron', { slashCommands: { list } });
  render(<CatalogMenu inline query="no-such-entry" />);
  expect(screen.getByRole('status').textContent).toBe('Loading catalog…');
  await act(async () => complete({ success: false }));
  expect(screen.getByRole('status').textContent).toBe('Command catalog unavailable.');
});
