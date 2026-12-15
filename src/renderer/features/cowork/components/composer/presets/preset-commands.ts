import { ArrowPathIcon, ClipboardDocumentListIcon, FlagIcon } from '@heroicons/react/24/outline';

import type { Language } from '@shared/app/preferences';
import type { PresetSessionView } from '@shared/cowork/presets';

export type ComposerCommand = {
  name: 'compact' | 'goal' | 'plan';
  group: 'add' | 'commands';
  line: '/compact' | '/goal' | '/plan' | '/plan off';
  label: string;
  description: string;
  icon: typeof ArrowPathIcon;
};

const copy = {
  zh: {
    compact: '压缩上下文', compactDetail: '释放模型上下文空间',
    goal: '目标', goalDetail: '设置或管理长期任务的目标',
    plan: '进入计划模式', planDetail: '先拟定计划再开始执行',
    planOff: '退出计划模式', planOffDetail: '返回正常执行模式',
  },
  en: {
    compact: 'Compact context', compactDetail: 'Free up space in the model context',
    goal: 'Goal', goalDetail: 'Set or manage the goal for a long-running task',
    plan: 'Enter plan mode', planDetail: 'Draft a plan before starting work',
    planOff: 'Leave plan mode', planOffDetail: 'Return to normal execution',
  },
};

export function planModeEnabled(plan?: PresetSessionView['plan']) {
  return plan?.pending ?? plan?.active ?? false;
}

export function presetCommands(preset: PresetSessionView | undefined, language: Language): ComposerCommand[] {
  if (!preset) return [];
  const t = copy[language];
  const commands: ComposerCommand[] = [{
    name: 'compact', group: 'commands', line: '/compact',
    label: t.compact, description: t.compactDetail, icon: ArrowPathIcon,
  }];
  if (preset.plan) {
    const plan = planModeEnabled(preset.plan);
    commands.push({
      name: 'goal', group: 'add', line: '/goal',
      label: t.goal, description: t.goalDetail, icon: FlagIcon,
    }, {
      name: 'plan', group: 'add', line: plan ? '/plan off' : '/plan',
      label: plan ? t.planOff : t.plan, description: plan ? t.planOffDetail : t.planDetail, icon: ClipboardDocumentListIcon,
    });
  }
  return commands;
}
