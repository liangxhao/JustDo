export type OpenClawSkillSource =
  | 'openclaw-workshop'
  | 'openclaw-workspace'
  | 'agents-skills-project'
  | 'agents-skills-personal'
  | 'openclaw-managed'
  | 'openclaw-bundled'
  | 'openclaw-custodian'
  | 'openclaw-extra'
  | 'unknown';

// Personal skill paths can be resolved targets of links outside the home skill directory.
const REMOVABLE_SKILL_SOURCES = [
  'openclaw-workspace',
  'agents-skills-project',
  'openclaw-managed',
] as const satisfies readonly OpenClawSkillSource[];

const removableSkillSources = new Set<unknown>(REMOVABLE_SKILL_SOURCES);

export const isRemovableSkillSource = (
  source: unknown,
): source is (typeof REMOVABLE_SKILL_SOURCES)[number] => removableSkillSources.has(source);
