import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

import { DRAWIO_FILE_OPEN_METHOD } from './contracts';
import { registerDiagramEditing } from './editing';
import { registerDiagramRecovery } from './restore';

export default {
  id: 'drawio',
  name: 'draw.io',
  register(api: OpenClawPluginApi) {
    registerDiagramRecovery(api);
    registerDiagramEditing(api);
    api.registerGatewayMethod(DRAWIO_FILE_OPEN_METHOD, async request => {
      const { openDiagramFile } = await import('./file-open');
      await openDiagramFile(api, request);
    }, { scope: 'operator.admin' });
  },
};
