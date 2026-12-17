import { SparklesIcon, TrashIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import type { DiscoveredSkill, ExtensionChange } from '@shared/protocol.js';
import { StaticMarkdown } from '@/features/cowork/components/chat/markdown';
import { PluginCard, PluginDetail } from '@/features/plugins/shared/plugin-hub';
import { i18nService } from '@/services/i18n';

const copy = {
  zh: { updateFile: '从文件更新', updateFolder: '从文件夹更新', remove: '移除技能' },
  en: { updateFile: 'Update from file', updateFolder: 'Update from folder', remove: 'Remove skill' },
};

type SkillChange =
  | (Extract<ExtensionChange, { type: 'import' }> & { kind: 'skill' })
  | { type: 'remove'; id: string };

export function SkillCard({ skill, registered, onOpen }: {
  skill: DiscoveredSkill; registered: boolean; onOpen(): void;
}) {
  return <PluginCard id={skill.managedId ?? (skill.bundled ? 'bundled-skill-' : 'local-skill-') + skill.name}
    source={skill.bundled ? 'desktop' : 'local'} title={skill.name} description={skill.description}
    icon={<SparklesIcon aria-hidden="true" />} tone="amber" registered={skill.modelInvocable !== false && registered}
    onOpen={onOpen} />;
}

export function SkillDetail({ skill, disabled, saving, feedback, onChange, onClose }: {
  skill: DiscoveredSkill; disabled: boolean; saving: boolean; feedback?: ReactNode;
  onChange(input: SkillChange): void; onClose(): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const id = skill.managedId;
  return <PluginDetail title={skill.name} icon={<SparklesIcon aria-hidden="true" />} tone="amber"
    onClose={onClose} folderId={id} busy={saving}
    actions={id && [false, true].map(directory => <button key={String(directory)} type="button"
      className="plugin-hub-action update-extension" disabled={disabled}
      onClick={() => onChange({ type: 'import', kind: 'skill', directory, id })}>
      {directory ? t.updateFolder : t.updateFile}
    </button>)}
    management={id && <button type="button" className="plugin-hub-icon-button remove-extension"
      disabled={disabled} title={t.remove} aria-label={t.remove}
      onClick={() => {
        if (window.confirm(t.remove + ' ' + skill.name + '?')) onChange({ type: 'remove', id });
      }}><TrashIcon aria-hidden="true" /></button>}>
    <StaticMarkdown className="plugin-hub-detail-description" text={skill.description} />
    {feedback}
  </PluginDetail>;
}
