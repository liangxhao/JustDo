import { describe, expect, test } from 'vitest';

import {
  projectSessionExportAttachmentCompanions,
  readSessionExportAttachmentCompanions,
} from './attachmentCompanions';

const sessionKey = 'agent:main:report';
const managedSource = '/api/chat/media/outgoing/agent%3Amain%3Areport/11111111-1111-4111-8111-111111111111/full';
const path = 'reports/report.pdf';
const producer = {
  role: 'assistant', content: `Report complete.\nMEDIA:${path}`,
  __openclaw: { id: 'producer', seq: 10, runId: 'run' },
};
const attachment = {
  type: 'attachment', attachment: {
    kind: 'document', label: 'report.pdf', url: managedSource, mimeType: 'application/pdf', artifactId: 'native-artifact',
  },
};
const supplement = {
  role: 'assistant', provider: 'openclaw', model: 'gateway-injected', idempotencyKey: 'run:assistant-media:1',
  __openclaw: { id: 'supplement', seq: 11 }, content: [attachment],
};

async function project(pages: readonly (readonly unknown[])[], key: string | undefined = sessionKey) {
  async function* messages() {
    for (const page of pages) yield* page;
  }
  const rows: unknown[] = [];
  for await (const row of projectSessionExportAttachmentCompanions(messages(), key)) rows.push(row);
  return rows;
}

describe('native document supplements in HTML export', () => {
  test('keeps the visible producer and physical slot when its authenticated copy is on the next page', async () => {
    const later = { role: 'user', content: 'Thanks' };
    const rows = await project([[producer], [supplement, later]]);

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject(producer);
    expect(readSessionExportAttachmentCompanions(rows[0])).toEqual([{
      originalPath: path, managedSource, title: 'report.pdf', mimeType: 'application/pdf',
    }]);
    expect(rows[1]).toBeUndefined();
    expect(rows[2]).toBe(later);
    expect(readSessionExportAttachmentCompanions(producer)).toEqual([]);
  });

  test('keeps competing same-name files until a native turn boundary', async () => {
    const other = { ...producer, content: 'MEDIA:archive/report.pdf', __openclaw: { id: 'other', seq: 8 } };
    const user = { role: 'user', content: 'Generate a new report' };
    expect(await project([[other, producer, supplement]])).toEqual([other, producer, supplement]);
    const rows = await project([[other, user, producer, supplement]]);

    expect(rows.slice(0, 2)).toEqual([other, user]);
    expect(readSessionExportAttachmentCompanions(rows[2])).toHaveLength(1);
    expect(rows[3]).toBeUndefined();
  });

  test('preserves independent body, attachments, other sessions and literal directives', async () => {
    const withText = { ...supplement, content: [{ type: 'text', text: 'A new reply' }, attachment] };
    const withAdditionalAttachment = { ...supplement, attachments: [{ url: 'appendix.pdf' }] };
    const nonAdjacent = { ...supplement, __openclaw: { id: 'supplement', seq: 13 } };
    const fenced = { ...producer, content: `- \`\`\`text\n  MEDIA:${path}\n  \`\`\`` };
    const hidden = { ...producer, content: `<think>\nMEDIA:${path}\n</think>\nReport complete.` };

    for (const independent of [withText, withAdditionalAttachment, nonAdjacent]) {
      expect(await project([[producer, independent]])).toEqual([producer, independent]);
    }
    expect(await project([[producer, supplement]], 'agent:other:report')).toEqual([producer, supplement]);
    expect(await project([[fenced, supplement]])).toEqual([fenced, supplement]);
    expect(await project([[hidden, supplement]])).toEqual([hidden, supplement]);
  });
});
