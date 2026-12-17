import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const output = await build({
  entryPoints: [resolve(import.meta.dirname, '../../src/shared/browser/browser-recording-guest.ts')],
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { parseRecordingGuestEvent, RecordingAction, recordingUrl } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

const identity = { epoch: 3, documentId: 'a'.repeat(32), sequence: 1 };

test('recording guest retains useful evidence and bounds untrusted fields', () => {
  const event = parseRecordingGuestEvent({
    ...identity, action: RecordingAction.Input, value: 'Printer paper',
    url: 'https://inventory.test/search?department=office&auth=optional&token=do-not-record#hidden',
    target: {
      tag: 'input', role: 'searchbox', name: 'Catalog query', selector: '#query', html: '<input id="query">',
      state: { disabled: false, value: 'raw-field-value' },
      locators: [{ kind: 'css', verified: true, matches: 1, value: 'a'.repeat(2001) }],
      attributes: { id: 'query', value: 'raw-field-value', onclick: 'ignored' },
    },
  });
  assert.equal(event.value, 'Printer paper');
  assert.equal(event.url, 'https://inventory.test/search?department=office&auth=optional');
  assert.equal(event.target.selector, '#query');
  assert.deepEqual(event.target.locators, []);
  assert.deepEqual(event.target.state, { disabled: false });
  assert.deepEqual(event.target.attributes, { id: 'query' });
  assert.equal(parseRecordingGuestEvent({ ...identity, action: 'untrusted-action' }), null);
  assert.equal(parseRecordingGuestEvent({ ...identity, epoch: 0, action: RecordingAction.Click }), null);
});

test('recording guest strips sensitive input, selector and nested credential locations', () => {
  const secret = 'secret-fixture-only';
  const event = parseRecordingGuestEvent({
    ...identity, action: RecordingAction.Input, sensitive: true, value: secret,
    target: { tag: 'input', role: 'textbox', name: secret, selector: secret, html: secret },
    interaction: { observed: { messages: [secret] } },
  });
  assert.deepEqual(event.target, { tag: 'input', role: '', name: '', selector: '' });
  assert.equal(event.value, undefined);
  assert.equal(event.interaction, undefined);
  assert.ok(!recordingUrl('https://inventory.test/token/' + secret + '?otp=' + secret).includes(secret));
});
