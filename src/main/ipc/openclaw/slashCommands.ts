import { ipcMain } from 'electron';

import {
  type ListSlashCommandsOptions,
  type ListSlashCommandsResult,
  SlashCommandIpc,
} from '../../../shared/cowork/slashCommands';
import { isRecord } from '../../engine/gateway/helpers';
import {
  SlashCommandService,
  type SlashCommandServiceOptions,
} from '../../openclaw/slashCommands/slashCommandService';

const DISCOVERY_OPTIONS = ['agentId', 'sessionKey', 'projectId'] as const;
const INVALID_DISCOVERY_OPTIONS = 'Invalid composer catalog options';

const readDiscoveryOptions = (input: unknown): ListSlashCommandsOptions | null => {
  if (input == null) return {};
  if (!isRecord(input) || Object.keys(input).some(key => !DISCOVERY_OPTIONS.some(field => field === key))) {
    return null;
  }
  const options: ListSlashCommandsOptions = {};
  for (const field of DISCOVERY_OPTIONS) {
    const value = input[field];
    if (value == null) continue;
    if (typeof value !== 'string' || /[\r\n\0]/u.test(value)) return null;
    const normalized = value.trim();
    if (normalized) options[field] = normalized;
  }
  if (options.projectId && (options.sessionKey || /[/\\]/u.test(options.projectId))) return null;
  return options;
};

export const registerSlashCommandHandlers = (options: SlashCommandServiceOptions): void => {
  const service = new SlashCommandService(options);

  ipcMain.handle(
    SlashCommandIpc.List,
    async (
      _event,
      input?: unknown,
    ): Promise<ListSlashCommandsResult> => {
      const listOptions = readDiscoveryOptions(input);
      if (!listOptions) return { success: false, error: INVALID_DISCOVERY_OPTIONS };
      try {
        return { success: true, commands: await service.list(listOptions) };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to list slash commands';
        console.error(`[SlashCommands] Failed to list slash commands: ${JSON.stringify(message)}`);
        return {
          success: false,
          error: message,
          gatewayOffline: message.includes('not connected'),
        };
      }
    },
  );
};
