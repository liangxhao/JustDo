import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Context } from '@deepseek-ai/cordis';
import { CordisInspectRegistryService } from '@deepseek-ai/dsh-cordis-host-runner';
import LocalFileSystem from '@deepseek-ai/dsh-fs-local';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import { projectToolSchema } from '@deepseek-ai/dsh-tools';
import harness from '@deepseek-ai/dsh-tools/package.json' with { type: 'json' };
import type { JsonValue } from '@deepseek-ai/dsh-util-values';
import WorkingDirectory from '@deepseek-ai/dsh-working-directory';

import { installSkillTools, readBundledSkill, type BundledSkill } from '../plugins/local-skills.js';

const creatorSupports = 'desktop-creator-support';
const creatorReferenceTool = 'read_dsh_doc_file';

export async function mountCreatorInspection(ctx: Context) {
  // The preset owns registrations. Reuse the host's services so a preset
  // switch cannot shadow the work-directory filesystem or its policies.
  if (!ctx.get('skills')) await ctx.plugin(SkillRegistry).await();
  if (!ctx.get('workingDirectory')) {
    if (!ctx.get('fs')) await ctx.plugin(LocalFileSystem).await();
    await ctx.plugin(WorkingDirectory).await();
  }
  let skill: BundledSkill | undefined;
  ctx.loader.builtins[creatorSupports] = {
    name: creatorSupports,
    inject: ['tools', 'systemPrompt', 'skills', 'workingDirectory'],
    async apply(scope: Context) {
      scope.systemPrompt.section({
        name: 'desktop:creator',
        order: scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
        text: 'Help the user build and configure Harness plugins, skills, MCP integrations, and presets. ' +
          'Load the dsh-doc skill before authoring and use cordis_inspect to verify the installed runtime APIs. ' +
          'Create reviewable files in the selected working directory. Use the desktop Plugins page for user-reviewed installation and configuration.',
      });
      skill ??= bundledCreatorSkill();
      await installSkillTools(scope, [], undefined, [skill], creatorReferenceTool);
    },
  };
  return ctx.plugin({
    name: 'desktop-creator-inspection',
    inject: ['tools'],
    apply(scope: Context) {
      const inspect = new CordisInspectRegistryService(scope, 10_000);
      const noInput = { type: 'object', properties: {}, additionalProperties: false };
      const queryResult = { type: 'object' };
      scope.effect(() => inspect.register({
        manifest: {
          id: 'Runtime', description: 'Inspect the installed Harness runtime.',
          methods: [{ name: 'getVersion', description: 'Read the installed Harness version.', inputSchema: noInput, outputSchema: queryResult }],
        },
        async query() { return { version: harness.version }; },
      }));
      scope.effect(() => inspect.register({
        manifest: {
          id: 'Tool', description: 'Inspect the tools available to the current agent.',
          methods: [{ name: 'listTools', description: 'Read tool schemas in the current agent scope.', inputSchema: noInput, outputSchema: queryResult }],
        },
        async query(_method, _input, { agent }) {
          const tools = scope.tools.getAll(agent).map(tool => {
            const schema = projectToolSchema(tool, true);
            return { ...schema, parameters: schema.parameters as Record<string, JsonValue> };
          });
          return { tools };
        },
      }));
    },
  }).await();
}

function bundledCreatorSkill(): BundledSkill {
  const packageDir = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-agent-preset/package.json')));
  const skill = readBundledSkill(join(packageDir, 'skills', 'dsh-doc'));
  const desktop = [
    'DeepDesk integration: use ' + creatorReferenceTool + ' with the name dsh-doc and the exact listed path for bundled references and templates.',
    'Draft plugin files in the selected work directory using the available workspace tools.',
    'The user installs reviewed offline bundles or connects MCP services through the desktop Plugins page.',
  ];
  return { ...skill, content: desktop.join('\n') + '\n\n' + skill.content };
}
