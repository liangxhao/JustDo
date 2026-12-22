import type { MessageBoxOptions } from 'electron';
import { expect, test, vi } from 'vitest';

import { offerRepairAfterStartupFailure } from './repairNativeDialog';

vi.mock('electron', () => ({
  app: { getSystemLocale: () => 'en-US', whenReady: async () => {} },
  dialog: {
    showMessageBox: async (options: MessageBoxOptions) => ({ response: options.defaultId }),
  },
}));
vi.mock('./repairEnvironment', () => ({
  getRepairEnvironment: () => ({ runtimeRoot: 'runtime' }),
  relaunchRepairApplication: vi.fn(),
}));

test('pressing Enter in the startup failure dialog closes it without entering repair mode', async () => {
  const enterRepair = vi.fn(() => true);

  expect(await offerRepairAfterStartupFailure('Startup detail', enterRepair)).toBe(false);
  expect(enterRepair).not.toHaveBeenCalled();
});
