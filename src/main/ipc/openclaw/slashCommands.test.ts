import { beforeEach, expect, test, vi } from 'vitest';

import { SlashCommandIpc } from '../../../shared/cowork/slashCommands';
import { registerSlashCommandHandlers } from './slashCommands';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  },
}));

beforeEach(() => handlers.clear());

test('passes a registered project ID for homepage command discovery', async () => {
  const request = vi.fn().mockResolvedValue({ commands: [] });
  registerSlashCommandHandlers({
    getGatewayClient: () => ({ start: vi.fn(), stop: vi.fn(), request }),
  });

  await expect(
    handlers.get(SlashCommandIpc.List)!({}, { agentId: 'main', projectId: 'workspace:main' }),
  ).resolves.toEqual({ success: true, commands: [] });
  expect(request).toHaveBeenCalledExactlyOnceWith('commands.list', {
    agentId: 'main',
    projectId: 'workspace:main',
    includeArgs: true,
    scope: 'text',
  });
});

test('rejects invalid discovery input without forwarding it to Gateway', async () => {
  const request = vi.fn();
  registerSlashCommandHandlers({
    getGatewayClient: () => ({ start: vi.fn(), stop: vi.fn(), request }),
  });
  const listCommands = handlers.get(SlashCommandIpc.List)!;

  await expect(listCommands({}, { agentId: [] })).resolves.toMatchObject({ success: false });
  await expect(listCommands({}, { cwd: 'C:/projects/example' })).resolves.toMatchObject({ success: false });
  await expect(listCommands({}, { projectId: 'C:/projects/example' })).resolves.toMatchObject({ success: false });
  await expect(
    listCommands({}, { projectId: 'example', sessionKey: 'agent:main:session-1' }),
  ).resolves.toMatchObject({ success: false });
  expect(request).not.toHaveBeenCalled();
});
