import { expect, test } from 'vitest';

import { CoworkSessionExportFormat } from '../../../shared/cowork/sessionExport';
import { buildSessionExportFileName } from './fileName';

test('sanitizes the conversation title and uses the selected extension', () => {
  expect(buildSessionExportFileName(' Roadmap: Q3 / Q4? ')).toBe('Roadmap Q3 Q4.json');
  expect(buildSessionExportFileName('CON.Notes', CoworkSessionExportFormat.Html)).toBe('conversation.html');
});
