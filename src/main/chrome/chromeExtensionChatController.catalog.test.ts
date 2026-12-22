import { expect, it, vi } from 'vitest';

import { CoworkSessionSource } from '../../shared/cowork/sessionSource';
import { ChromeExtensionChatController } from './chromeExtensionChatController';

const nativeCommands = [
  {
    key: 'goal',
    name: 'goal',
    textAliases: ['/goal'],
    args: [{ name: 'action', choices: ['start', 'clear', 'pause'] }],
  },
  {
    key: 'tools',
    name: 'tools',
    textAliases: ['/tools'],
    args: [{ name: 'mode', choices: ['compact', 'verbose'] }],
  },
  {
    key: 'skill:report',
    name: 'report',
    textAliases: ['/build_report', '/report'],
    source: 'skill',
    skillDisplayName: 'Report builder',
    acceptsArgs: true,
  },
  ...['compact', 'new', 'reset', 'stop', 'fork', 'followup'].map(name => ({ name })),
];

function fixture() {
  const thread = {
    id: 'chrome-thread',
    agentId: 'writer',
    cwd: '/task-folder',
    source: CoworkSessionSource.ChromeExtension as CoworkSessionSource | undefined,
    nativeSessionKey: 'agent:writer:bound-thread',
  };
  const getSession = vi.fn((id: string) => id === thread.id ? { ...thread } : undefined);
  const createSession = vi.fn();
  const request = vi.fn(async () => ({ commands: nativeCommands }));
  const client = { request };
  let generation = 1;
  const runtime = {
    getGatewayClient: () => client,
    getGatewayClientGeneration: () => generation,
  };
  const controller = new ChromeExtensionChatController({
    getStore: () => ({ getSession, createSession }) as never,
    getRuntime: () => runtime as never,
    getRouter: vi.fn(),
    ensureEngineRunning: vi.fn(),
  });
  return { controller, thread, request, getSession, createSession, reconnect: () => { generation += 1; } };
}

const assertPeerCurrent = () => {};

it('uses the default assistant for a new draft and projects Chrome-compatible rows', async () => {
  const { controller, request, getSession, createSession } = fixture();

  const commands = await controller.getComposerCatalog(undefined, assertPeerCurrent);

  expect(request).toHaveBeenCalledExactlyOnceWith('commands.list', {
    agentId: 'main', includeArgs: true, scope: 'text',
  });
  expect(getSession).not.toHaveBeenCalled();
  expect(createSession).not.toHaveBeenCalled();
  expect(commands.map(command => command.name)).toEqual(['goal', 'tools', 'build_report']);
  expect(commands[0]).toMatchObject({ acceptsArgs: true, args: undefined, argOptions: undefined });
  expect(commands[1]).toMatchObject({ argOptions: ['compact', 'verbose'] });
  expect(commands[2]).toMatchObject({
    aliases: ['report'], source: 'skill', skillDisplayName: 'Report builder', acceptsArgs: true,
  });
});

it('uses the product-bound native key and rejects other conversation sources', async () => {
  const { controller, thread, request, getSession } = fixture();

  const commands = await controller.getComposerCatalog(thread.id, assertPeerCurrent);
  expect(request).toHaveBeenCalledExactlyOnceWith('commands.list', {
    agentId: 'writer', sessionKey: 'agent:writer:bound-thread', includeArgs: true, scope: 'text',
  });
  expect(commands.find(command => command.name === 'compact')).toMatchObject({
    args: undefined, argOptions: undefined, acceptsArgs: false,
  });
  request.mockClear();
  getSession.mockReturnValue({ ...thread, source: undefined });

  await expect(controller.getComposerCatalog(thread.id, assertPeerCurrent)).rejects.toThrow('Conversation not found.');
  expect(request).not.toHaveBeenCalled();
});

it('discards responses after the workspace or Gateway connection changes', async () => {
  const { controller, thread, request, reconnect } = fixture();
  request.mockImplementationOnce(async () => {
    thread.cwd = '/different-folder';
    return { commands: nativeCommands };
  });
  await expect(controller.getComposerCatalog(thread.id, assertPeerCurrent))
    .rejects.toThrow('Chrome conversation changed during the catalog read.');

  request.mockImplementationOnce(async () => {
    reconnect();
    return { commands: nativeCommands };
  });
  await expect(controller.getComposerCatalog(undefined, assertPeerCurrent))
    .rejects.toThrow('Gateway changed during the catalog read.');
});
