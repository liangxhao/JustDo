import { shouldSuggestSlashCommand } from '../../../shared/cowork/slashCommands';
import type { SlashCommandPolicy } from './slashCommandService';

export const justDoSlashCommandPolicy: SlashCommandPolicy = {
  include: command => shouldSuggestSlashCommand(command.name),
};
