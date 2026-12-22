import {
  ArrowDownTrayIcon,
  CommandLineIcon,
  PlayIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { SlashCommandSource } from '@shared/cowork/slashCommands';
import { useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

import type { ComposerFeatureItem } from './ComposerFeatureMenu';
import {
  ComposerCatalogKind,
  type ComposerCatalogSelection,
} from './draft/composerCatalogSelection';
import {
  getSlashCommandCompletions,
  mergeAppSlashCommands,
  SLASH_COMMANDS,
  type SlashCommandDef,
} from './slashCommands';

interface ComposerCatalogOptions {
  contextKey: string;
  enabled: boolean;
  disabled: boolean;
  agentId?: string;
  sessionKey?: string;
  selection?: ComposerCatalogSelection;
  canStartGoal: boolean;
  canExecute: boolean;
  skillsBlocked?: boolean;
  hasBody: boolean;
  onSelect: (selection: ComposerCatalogSelection) => void;
  onInlineSelect: (selection: ComposerCatalogSelection) => void;
  onExecute: (prompt: string) => void;
}

type CatalogState = { contextKey: string } & (
  { status: 'loading' | 'error' } | { status: 'ready'; items: readonly SlashCommandDef[] }
);

function useCommandCatalog(contextKey: string, read: () => Promise<readonly SlashCommandDef[]>) {
  const [state, setState] = useState<CatalogState>();
  const request = useRef({ contextKey, sequence: 0, consumers: new Set<'features' | 'inline'>() });

  const onOpen = (consumer: 'features' | 'inline') => {
    const pending = request.current;
    if (pending.contextKey !== contextKey) {
      pending.contextKey = contextKey;
      pending.consumers.clear();
    }
    if (pending.consumers.has(consumer)) return;
    pending.consumers.add(consumer);
    if (pending.consumers.size > 1) return;
    const sequence = ++pending.sequence;
    setState({ contextKey, status: 'loading' });
    void read().then(
      items => {
        if (pending.sequence === sequence) setState({ contextKey, status: 'ready', items });
      },
      () => {
        if (pending.sequence === sequence) setState({ contextKey, status: 'error' });
      },
    );
  };

  return {
    state: state?.contextKey === contextKey ? state : undefined,
    onOpen,
    onClose: (consumer: 'features' | 'inline') => {
      const pending = request.current;
      if (
        pending.contextKey !== contextKey ||
        !pending.consumers.delete(consumer) ||
        pending.consumers.size
      )
        return;
      pending.sequence += 1;
      setState(undefined);
    },
  };
}

const iconClass = 'h-4 w-4';
const commandIcon = <CommandLineIcon className={iconClass} />;
const skillIcon = <SparklesIcon className={iconClass} />;

const goalSelection: ComposerCatalogSelection = {
  kind: ComposerCatalogKind.Goal,
  label: '/goal',
  prefix: '/goal start',
  acceptsBody: true,
  requiresBody: true,
};
const goalCreationActions = ['start', 'set', 'create'];

const commandDescriptionKeys = new Map([
  ['compact', 'composerCommandCompact'],
  ['context', 'composerCommandContext'],
  ['goal', 'composerGoalDescription'],
  ['learn', 'composerCommandLearn'],
  ['loop', 'composerCommandLoop'],
  ['skill', 'composerCommandSkillByName'],
  ['tools', 'composerToolListCommand'],
]);
const argumentLabelKeys = new Map([
  ['mode', 'composerCommandArgumentMode'],
  ['name', 'composerCommandArgumentName'],
  ['input', 'composerCommandArgumentInput'],
  ['request', 'composerCommandArgumentRequest'],
  ['spec', 'composerCommandArgumentSpec'],
]);

function catalogDescription(command: SlashCommandDef): string | undefined {
  if (!command.source || command.source === SlashCommandSource.Native) {
    const key = commandDescriptionKeys.get(command.name);
    if (key) return i18nService.t(key);
  }
  // The Gateway supplies one authored description. Keep the entry when a
  // Chinese description is unavailable, and retain the original for search.
  const description = command.description?.trim();
  return description && (i18nService.getLanguage() === 'en' || /\p{Script=Han}/u.test(description))
    ? description
    : undefined;
}

function commandArgumentsLabel(args: string): string {
  return args.replace(/(<|\[)([a-z][a-z-]*)(>|\])/gu, (match, start: string, name: string, end: string) => {
    const key = argumentLabelKeys.get(name);
    return key ? `${start}${i18nService.t(key)}${end}` : match;
  });
}

const searchText = (query: string) => query.trim().toLowerCase().replace(/^[/$]/u, '');

/** Native discovery follows visible catalog surfaces for the current composer. */
export function useComposerCatalogFeatures(options: ComposerCatalogOptions) {
  const {
    agentId,
    sessionKey,
    contextKey,
    enabled,
    disabled,
    selection,
    canStartGoal,
    canExecute,
    skillsBlocked,
    hasBody,
    onSelect,
    onInlineSelect,
    onExecute,
  } = options;
  const scope = { agentId, sessionKey };
  const commands = useCommandCatalog(contextKey, async () => {
    const result = await window.electron.slashCommands.list(scope);
    if (!result.success) throw new Error('Unable to read composer commands');
    return mergeAppSlashCommands(result.commands ?? []);
  });

  const nativeCommands = commands.state?.status === 'ready' ? commands.state.items : [];
  const nativeCommandEntries = nativeCommands.filter(
    command => command.source !== SlashCommandSource.Skill,
  );
  const commandEntries = nativeCommandEntries.length ? nativeCommandEntries : SLASH_COMMANDS;
  const skillEntries = nativeCommands.filter(
    command => command.source === SlashCommandSource.Skill,
  );
  const commandLoading = commands.state?.status === 'loading';
  const commandFailed = commands.state?.status === 'error';
  const catalogLoading = i18nService.t('composerCatalogLoading');
  const noMatches = i18nService.t('composerCatalogNoMatches');
  const noAction = () => {};

  const select = (
    id: string,
    choice: ComposerCatalogSelection,
    label = choice.label,
    description?: string,
    icon = commandIcon,
    inline = false,
  ): ComposerFeatureItem => {
    const needsEmptyBody = !inline && hasBody && !choice.acceptsBody;
    const needsOrdinaryTurn = choice.kind === ComposerCatalogKind.Skill && !!skillsBlocked;
    return {
      id,
      label,
      description: needsOrdinaryTurn
        ? i18nService.t('composerSkillRequiresOrdinaryTurn')
        : needsEmptyBody
          ? i18nService.t('composerCommandNeedsEmptyDraft')
          : description,
      icon,
      disabled: disabled || needsOrdinaryTurn || needsEmptyBody,
      selected: selection?.kind === choice.kind && selection.prefix === choice.prefix,
      onSelect: () => (inline ? onInlineSelect : onSelect)(choice),
    };
  };

  const commandAction = (
    id: string,
    choice: ComposerCatalogSelection,
    label: string,
    description: string | undefined,
    canRunImmediately: boolean,
    inline: boolean,
  ): ComposerFeatureItem => {
    if (inline || !canRunImmediately || choice.requiresBody) {
      return select(id, choice, label, description, commandIcon, inline);
    }
    return {
      id,
      label,
      description,
      icon: commandIcon,
      disabled,
      onSelect: noAction,
      children: [
        select(
          'fill',
          choice,
          i18nService.t('composerCommandFill'),
          undefined,
          <ArrowDownTrayIcon className={iconClass} />,
        ),
        {
          id: 'run',
          label: i18nService.t('composerCommandRun'),
          description: canExecute ? undefined : i18nService.t('composerCommandRunNeedsEmptyDraft'),
          icon: <PlayIcon className={iconClass} />,
          disabled: !canExecute,
          onSelect: () => onExecute(choice.prefix),
        },
      ],
    };
  };

  const parseArguments = (command: SlashCommandDef) =>
    command.args?.match(/<[^>]+>|\[[^\]]+\]/gu) ?? [];
  const commandChoice = (command: SlashCommandDef): ComposerCatalogSelection => ({
    kind: ComposerCatalogKind.Command,
    label: `/${command.name}`,
    prefix: `/${command.name}`,
    acceptsBody: command.acceptsArgs ?? Boolean(command.args || command.argOptions?.length),
    requiresBody: parseArguments(command).some(argument => argument.startsWith('<')),
  });

  const withArgument = (command: SlashCommandDef, argument: string): ComposerCatalogSelection => {
    const prefix = `/${command.name} ${argument}`;
    const remaining = parseArguments(command).slice(1);
    const goalObjective = command.name === 'goal' && argument === 'edit';
    return {
      kind: ComposerCatalogKind.Command,
      label: prefix,
      prefix,
      acceptsBody:
        command.name === 'goal' ? !['status', 'clear'].includes(argument) : remaining.length > 0,
      requiresBody: goalObjective || remaining.some(parameter => parameter.startsWith('<')),
    };
  };

  const parameterPage = (
    command: SlashCommandDef,
    label: string,
    inline = false,
  ): ComposerFeatureItem => {
    const choice = commandChoice(command);
    const argumentsForCommand = (command.argOptions ?? [])
      .filter(value => command.name !== 'goal' || !goalCreationActions.includes(value))
      .map(value =>
        commandAction(
          `argument:${encodeURIComponent(value)}`,
          withArgument(command, value),
          value,
          undefined,
          true,
          inline,
        ),
      );
    const fill = select(
      'fill',
      choice,
      i18nService.t('composerCommandFillWithoutArguments'),
      undefined,
      commandIcon,
      inline,
    );
    return {
      id: `command-arguments:${command.key}`,
      label,
      description: command.name === 'goal' ? undefined : catalogDescription(command),
      icon: commandIcon,
      disabled,
      onSelect: noAction,
      children: command.name === 'goal' ? argumentsForCommand : [...argumentsForCommand, fill],
      page: {
        searchLabel: i18nService.t('composerSearchArguments'),
        emptyLabel: noMatches,
        filterItems: query =>
          query.trim()
            ? argumentsForCommand.filter(item =>
                item.label.toLowerCase().startsWith(searchText(query)),
              )
            : command.name === 'goal'
              ? argumentsForCommand
              : [...argumentsForCommand, fill],
      },
    };
  };

  const commandRow = (command: SlashCommandDef, inline: boolean): ComposerFeatureItem => {
    const choice = commandChoice(command);
    const label = command.args ? `${choice.label} ${commandArgumentsLabel(command.args)}` : choice.label;
    if (command.name === 'goal') {
      return {
        ...select(
          'goal',
          goalSelection,
          goalSelection.label,
          catalogDescription(command),
          commandIcon,
          inline,
        ),
        disabled: disabled || !canStartGoal,
        secondary: command.argOptions?.length
          ? parameterPage(command, i18nService.t('composerGoalActions'), inline)
          : undefined,
      };
    }
    if (command.name === 'compact' && !inline) {
      return {
        id: `command:${command.key}`,
        label: choice.label,
        description: canExecute
          ? catalogDescription(command)
          : i18nService.t('composerCommandRunNeedsEmptyDraft'),
        icon: commandIcon,
        disabled: disabled || !canExecute,
        onSelect: () => onExecute(choice.prefix),
      };
    }
    if (command.argOptions?.length) return parameterPage(command, label, inline);
    return commandAction(
      `command:${command.key}`,
      choice,
      label,
      catalogDescription(command),
      Boolean(command.executeLocal && !choice.acceptsBody),
      inline,
    );
  };

  const skillRow = (skill: SlashCommandDef, inline: boolean) => {
    const prefix = `/${skill.name}`;
    return select(
      `skill:${skill.name}`,
      { kind: ComposerCatalogKind.Skill, label: prefix, prefix, acceptsBody: true },
      prefix,
      skill.description,
      skillIcon,
      inline,
    );
  };

  const commandItems = (query: string, inline = false) => {
    const matches = getSlashCommandCompletions(searchText(query), {
      showAll: true,
      commands: commandEntries,
      additionalSearchText: command => {
        const description = catalogDescription(command) ?? '';
        if (command.name === 'goal') {
          return `${description} ${i18nService.t('composerGoalMode')} ${i18nService.t('composerGoalActions')}`;
        }
        return command.args ? `${description} ${commandArgumentsLabel(command.args)}` : description;
      },
    });
    return matches.map(command => commandRow(command, inline));
  };
  const skillItems = (query: string, inline = false) => {
    const match = searchText(query);
    return skillEntries
      .filter(skill =>
        [skill.skillDisplayName, skill.name, skill.description, ...(skill.aliases ?? [])].some(
          value => value?.toLowerCase().includes(match),
        ),
      )
      .map(skill => skillRow(skill, inline));
  };
  const commandsSection = i18nService.t('composerCommands');
  const skillsSection = i18nService.t('composerSkills');
  const statusRow = (section: string, label: string, id: string): ComposerFeatureItem => ({
    id,
    section,
    label,
    icon: null,
    disabled: true,
    statusOnly: true,
    onSelect: noAction,
  });
  const within = (section: string, items: readonly ComposerFeatureItem[]) =>
    items.map(item => ({ ...item, section }));
  const displaySection = (
    section: string,
    id: string,
    status: string | undefined,
    rows: readonly ComposerFeatureItem[],
  ) => [...within(section, rows), ...(status ? [statusRow(section, status, `${id}-status`)] : [])];

  const commandStatus = commandLoading
    ? catalogLoading
    : commandFailed
      ? i18nService.t('composerCommandCatalogUnavailable')
      : commands.state?.status === 'ready' && !nativeCommandEntries.length
        ? i18nService.t('composerCommandCatalogEmpty')
        : undefined;
  const skillStatus = commandFailed
    ? i18nService.t('composerSkillCatalogUnavailable')
    : !commands.state || commandLoading
      ? catalogLoading
      : !skillEntries.length
        ? i18nService.t('composerNoSkills')
        : undefined;
  return {
    items: enabled
      ? [
          ...displaySection(commandsSection, 'commands', commandStatus, commandItems('')),
          ...displaySection(skillsSection, 'skills', skillStatus, skillItems('')),
        ]
      : [],
    searchItems: (query: string) =>
      enabled
        ? [
            ...within(commandsSection, commandItems(query)),
            ...within(skillsSection, skillItems(query)),
          ]
        : [],
    inlineItems: (query: string): ComposerFeatureItem[] => {
      if (!enabled) return [];
      const matches = [
        ...within(commandsSection, commandItems(query, true)),
        ...within(skillsSection, skillItems(query, true)),
      ];
      if (matches.length) return matches;
      const status = commandFailed
        ? i18nService.t('composerCommandSearchUnavailable')
        : !commands.state || commandLoading
          ? catalogLoading
          : undefined;
      return status ? [statusRow(commandsSection, status, 'inline-commands-status')] : [];
    },
    onOpen: () => {
      if (!enabled) return;
      commands.onOpen('features');
    },
    onClose: () => commands.onClose('features'),
    onInlineOpen: () => {
      if (enabled) commands.onOpen('inline');
    },
    onInlineClose: () => commands.onClose('inline'),
  };
}
