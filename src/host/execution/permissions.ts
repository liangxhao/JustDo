import type { Context } from '@deepseek-ai/cordis';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import PermissionPresets from '@deepseek-ai/dsh-permission-presets';
import type { Session } from '@deepseek-ai/dsh-session';
import Typert from '@deepseek-ai/dsh-typert-registry';
import UserApproval from '@deepseek-ai/dsh-user-approval';

import { isPermissionMode, PermissionMode } from '../../shared/protocol.js';

const plugin = '@deepseek-ai/dsh-permission-presets';
const modes = {
  [PermissionMode.ReadOnly]: { sandbox: PermissionMode.ReadOnly, approval: 'ask' },
  [PermissionMode.Workspace]: { sandbox: PermissionMode.Workspace, approval: 'ask' },
  [PermissionMode.Full]: { sandbox: PermissionMode.Full, approval: 'never' },
} as const;

export async function mountPermissions(ctx: Context, defaultPreset: PermissionMode) {
  if (!ctx.get('typert')) await ctx.plugin(Typert);
  await ctx.plugin(UserApproval, { policy: 'ask' });
  ctx.loader.builtins[plugin] = PermissionPresets;
  const options: EntryOptions = { id: 'permission-presets', name: 'cordis:' + plugin, config: { presets: modes, defaultPreset } };
  const id = await ctx.loader.create(options);
  const entry = ctx.loader.resolve(id);
  await entry?.fiber?.await();
  if (!entry || !ctx.get('permissionPresets')) throw new Error('Native permission presets did not start');
  return {
    current(session: Session): PermissionMode {
      const mode = ctx.permissionPresets.current(session);
      return isPermissionMode(mode) ? mode : PermissionMode.ReadOnly;
    },
    set: (session: Session, mode: PermissionMode) => ctx.permissionPresets.set(session, mode),
    defaultPreset(): PermissionMode {
      const mode = ctx.permissionPresets.defaultPreset;
      return isPermissionMode(mode) ? mode : PermissionMode.Workspace;
    },
    async setDefault(mode: PermissionMode) {
      await entry.update({ config: { presets: modes, defaultPreset: mode } });
      return ctx.permissionPresets.defaultPreset === mode;
    },
  };
}
