import { expect, test } from 'vitest';

import {
  readSessionExportMcpAppBranding,
  resolveSessionExportMcpAppIcons,
} from '../../../shared/cowork/sessionExportMcpAppBranding';
import { isSessionExportMcpAppIcon } from './mcpAppBranding';

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`)}`;

test('uses only passive catalog art for the exact admitted App resource', () => {
  const server = svg('<circle cx="16" cy="16" r="12" fill="#f08705"/>');
  const light = svg('<rect width="32" height="32" rx="6" fill="#f08705"/>');
  const dark = svg('<rect width="32" height="32" rx="6" fill="#ffe7cc"/>');
  const identity = { serverName: 'planner', toolName: 'show', uiResourceUri: 'ui://planner/report' };
  const branding = readSessionExportMcpAppBranding({
    sessionKey: 'agent:main:source', nativeSessionId: 'physical',
    servers: [{
      serverName: identity.serverName, icons: [{ src: server }], label: 'Live display metadata',
      entrypoints: [{
        toolName: identity.toolName, resourceUri: identity.uiResourceUri,
        icons: [
          { src: 'file:///private/icon.svg' },
          { src: 'https://remote.example/icon.png' },
          { src: svg('<script>alert(1)</script>') },
          { src: svg('<use href="https://remote.example/icon.svg#m"/>') },
          { src: 'data:image/png;base64,SGVsbG8=' },
          { src: light, theme: 'light', sizes: ['32x32'] },
          { src: dark, theme: 'dark' },
        ],
      }],
    }],
  }, isSessionExportMcpAppIcon);

  expect(resolveSessionExportMcpAppIcons(branding, identity)).toEqual({ light, dark });
  expect(resolveSessionExportMcpAppIcons(branding, { ...identity, uiResourceUri: 'ui://planner/other' }))
    .toEqual({ light: server, dark: server });
  expect(resolveSessionExportMcpAppIcons(branding, { ...identity, serverName: 'unrelated' })).toBeUndefined();
  expect(branding?.servers[0].entrypoints[0].icons).toEqual([{ src: light, theme: 'light' }, { src: dark, theme: 'dark' }]);
});
